import {postOrder} from './api.js';

const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
async function digest(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
}
export const storageKey = account => 'bizops-checkout-v2:' + (account ?? 'guest');
const REJECTED_ORDER = new Set(['VALIDATION', 'QUOTE_CHANGED', 'SHIPPING_UNAVAILABLE', 'ATTEMPT_CLOSED']);
export function pendingOrder(account) {
  try { return Boolean(localStorage.getItem(storageKey(account))); } catch { return false; }
}

const receiptKey = (account, code) => `bizops-order-receipt:${account ?? 'guest'}:${code}`;
export function readOrderReceipt(account, code) {
  try { return sessionStorage.getItem(receiptKey(account, code)) || ''; } catch { return ''; }
}

const draftKey = account => `bizops-checkout-draft:${account ?? 'guest'}`;
const draftLifetime = 30 * 60 * 1000;
const draftLimits = { name: 120, phone: 20, email: 160, address: 546, note: 500, shipping_method: 32 };

export function readCheckoutDraft(account) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey(account)));
    if (!saved || !Number.isFinite(saved.expiresAt) || saved.expiresAt <= Date.now()) {
      clearCheckoutDraft(account);
      return null;
    }
    const fields = {};
    for (const [field, limit] of Object.entries(draftLimits)) {
      if (typeof saved.fields?.[field] === 'string') fields[field] = saved.fields[field].slice(0, limit);
    }
    if (['cash', 'bank', 'ewallet'].includes(saved.fields?.pay_method)) fields.pay_method = saved.fields.pay_method;
    if (['delivery', 'pickup'].includes(saved.fields?.delivery_type)) fields.delivery_type = saved.fields.delivery_type;
    return fields;
  } catch { return null; }
}

export function saveCheckoutDraft(account, fields) {
  try {
    sessionStorage.setItem(draftKey(account), JSON.stringify({ fields, expiresAt: Date.now() + draftLifetime }));
  } catch { /* The current form remains available when browser storage is disabled. */ }
}

export function clearCheckoutDraft(account) {
  try { sessionStorage.removeItem(draftKey(account)); } catch {}
}

// Serialize submissions across tabs. A lost response must be resolved before
// accepting a different payload. The shared attempt contains only its proof and hashes.
export async function checkout(account, payload, currentBasket) {
  const key = storageKey(account);
  const execute = async () => {
    const initial = currentBasket();
    const old = localStorage.getItem(key);
    if (old && payload) throw otherTab();
    const stored = old && JSON.parse(old);
    const recovery = !!old;
    if (!old && !payload) return {missing:true};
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
  if (!globalThis.navigator?.locks?.request) return withReservation(key, execute);
  return navigator.locks.request(key,{ifAvailable:true},lock=>{
    if (!lock) throw otherTab();
    return execute();
  });
}

function otherTab() {
  return Object.assign(new Error('Đơn đang được xử lý ở tab khác. Hãy kiểm tra trước khi đặt lại.'), {code:'OTHER_TAB'});
}

// A read/write transaction serializes reservations across tabs. The lease
// contains no customer data. A crashed owner's original proof remains the
// only path to server reconciliation, even after the lease expires.
const submitting = new Set();
async function withReservation(key, execute) {
  if (submitting.has(key)) throw otherTab();
  submitting.add(key);
  let db;
  const owner = hex(crypto.getRandomValues(new Uint8Array(16)));
  function reserve(release = false) {
    return new Promise((resolve,reject) => {
      const tx = db.transaction('leases','readwrite');
      const store = tx.objectStore('leases');
      const get = store.get(key);
      let granted = false;
      get.onsuccess = () => {
        const lease = get.result;
        if (release) {
          if (lease?.owner === owner) store.delete(key);
        } else if (!lease || lease.expires <= Date.now()) {
          store.put({owner,expires:Date.now()+120000}, key);
          granted = true;
        }
      };
      tx.oncomplete = () => resolve(granted);
      tx.onabort = () => reject(tx.error || otherTab());
    });
  }
  try {
    if (typeof window === 'undefined' && !globalThis.indexedDB) return await execute();
    try {
      db = await new Promise((resolve,reject) => {
        const open = indexedDB.open('bizops-checkout-coordination',1);
        open.onupgradeneeded = () => open.result.createObjectStore('leases');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
        open.onblocked = () => reject(otherTab());
      });
      if (!await reserve()) throw otherTab();
    } catch (error) {
      if (error.code === 'OTHER_TAB') throw error;
      throw new DOMException('Không thể bảo vệ phiên đặt đơn.', 'SecurityError');
    }
    try { return await execute(); }
    finally { await reserve(true).catch(() => {}); }
  } finally {
    db?.close();
    submitting.delete(key);
  }
}
