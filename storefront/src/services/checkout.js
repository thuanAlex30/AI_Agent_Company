import {postOrder} from './api.js';

const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
async function digest(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
}
const storageKey = account => 'bizops-checkout-v2:' + (account ?? 'guest');
const REJECTED_ORDER = new Set(['VALIDATION', 'QUOTE_CHANGED', 'ATTEMPT_CLOSED']);
export function pendingOrder(account) {
  try { return Boolean(localStorage.getItem(storageKey(account))); } catch { return false; }
}

const receiptKey = (account, code) => `bizops-order-receipt:${account ?? 'guest'}:${code}`;
export function readOrderReceipt(account, code) {
  try { return sessionStorage.getItem(receiptKey(account, code)) || ''; } catch { return ''; }
}

// Serialize submissions across tabs. A lost response must be resolved before
// accepting a different payload. Never persist the form or the lookup token here.
export async function checkout(account, payload, currentBasket) {
  const key = storageKey(account);
  const execute = async () => {
    const initial = currentBasket();
    const old = localStorage.getItem(key);
    const stored = old && JSON.parse(old);
    const recovery = !!old;
    if (!old && !payload) return {closed:true, acknowledge() {}};
    const proof = old ? stored.proof : hex(crypto.getRandomValues(new Uint8Array(32)));
    const fingerprint = old ? stored.fingerprint : await digest(JSON.stringify(payload));
    const basket = old ? stored.basket : await digest(initial);
    const id = await digest(proof + fingerprint);
    const saved = old || JSON.stringify({proof,fingerprint,basket});
    if (!old) {
      if (currentBasket() !== initial || localStorage.getItem(key)) throw Object.assign(
        new Error('Giỏ hàng đã thay đổi. Hãy kiểm tra trước khi đặt.'),{code:'CART_CHANGED'});
      localStorage.setItem(key,saved);
    }
    function forget() {
      try { if (localStorage.getItem(key) === saved) localStorage.removeItem(key); } catch {}
    }
    try {
      const body = recovery ? {proof,fingerprint,expected_account:account} : {...payload,proof};
      const data = await postOrder(body,id,recovery);
      if (!data?.closed && (!data?.code || !data.lookup_token)) throw Error('Invalid order response');
      if (data.closed && !recovery) throw Error('Unexpected reconciliation response');
      const snapshot = currentBasket();
      const unchanged = await digest(snapshot) === basket && currentBasket() === snapshot;
      // A response can arrive after the checkout page has unmounted. Keep the
      // proof until the active page has applied the result and can show it.
      function acknowledge() {
        if (data.code) {
          try { sessionStorage.setItem(receiptKey(account, data.code), data.lookup_token); } catch {}
        }
        forget();
      }
      return {...data, unchanged, acknowledge};
    } catch (e) {
      if (!recovery && REJECTED_ORDER.has(e.code)) forget();
      throw e;
    }
  };
  if (!globalThis.navigator?.locks) return execute();
  return navigator.locks.request(key,{ifAvailable:true},lock=>{
    if (!lock) throw Object.assign(new Error('Đang xử lý ở tab khác.'),{code:'OTHER_TAB'});
    return execute();
  });
}
