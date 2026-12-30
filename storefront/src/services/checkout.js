import {postOrder} from './api.js';
import {captureSession} from './customer.js';

const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
async function digest(text) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
}
export const storageKey = account => 'bizops-checkout-v2:' + (account ?? 'guest');
const REJECTED_ORDER = new Set(['VALIDATION', 'QUOTE_CHANGED', 'SHIPPING_UNAVAILABLE', 'ATTEMPT_CLOSED']);
const PROOF_HEX = /^[0-9a-f]{64}$/;
const storageError = () => Object.assign(new Error('Không thể lưu phiên đặt hàng.'), { code: 'CHECKOUT_STORAGE' });

function readAttempt(key) {
  try { return localStorage.getItem(key); } catch { throw storageError(); }
}

function parseAttempt(saved) {
  let attempt;
  try { attempt = JSON.parse(saved); } catch { /* Leave the unreadable record in place. */ }
  if (![attempt?.proof, attempt?.fingerprint, attempt?.basket].every(value => typeof value === 'string' && PROOF_HEX.test(value))) {
    throw Object.assign(new Error('Không đọc được phiên đặt hàng trước.'), { code: 'CHECKOUT_PROOF' });
  }
  return attempt;
}

export function checkoutState(account) {
  try {
    const saved = readAttempt(storageKey(account));
    if (saved === null) return 'ready';
    parseAttempt(saved);
    return 'pending';
  } catch (error) { return error.code === 'CHECKOUT_PROOF' ? 'unreadable' : 'unavailable'; }
}

export function pendingOrder(account) {
  return ['pending', 'unreadable'].includes(checkoutState(account));
}

const receiptPrefix = account => `bizops-order-receipt:${account ?? 'guest'}:`;
const receiptKey = (account, code) => receiptPrefix(account) + code;
const memoryReceipts = new Map();

export function readOrderReceipt(account, code) {
  const key = receiptKey(account, code);
  try {
    const token = sessionStorage.getItem(key);
    if (token) return token;
  } catch { /* A confirmed receipt can still be opened in this tab. */ }
  return memoryReceipts.get(key) || '';
}

export function clearOrderReceipts(account) {
  const prefix = receiptPrefix(account);
  for (const key of memoryReceipts.keys()) if (key.startsWith(prefix)) memoryReceipts.delete(key);
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch { /* Storage may be unavailable during session cleanup. */ }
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
  } catch { clearCheckoutDraft(account); return null; }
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
export async function checkout(account, payload, currentBasket, basketIsCurrent = () => true, accept) {
  const key = storageKey(account);
  const activeSession = captureSession();
  const payloadText = payload ? JSON.stringify(payload) : null;
  function requireSession() {
    if (!activeSession()) throw Object.assign(new Error('Phiên đã thay đổi.'), { code: 'SESSION_CHANGED' });
  }
  const execute = async () => {
    requireSession();
    const initial = currentBasket();
    const old = readAttempt(key);
    const recovery = old !== null;
    const stored = recovery ? parseAttempt(old) : null;
    if (recovery && payloadText) throw otherTab();
    if (!recovery && !payloadText) return {missing:true};
    const proof = old ? stored.proof : hex(crypto.getRandomValues(new Uint8Array(32)));
    const fingerprint = old ? stored.fingerprint : await digest(payloadText);
    const basket = old ? stored.basket : await digest(initial);
    const id = await digest(proof + fingerprint);
    requireSession();
    const saved = old || JSON.stringify({proof,fingerprint,basket});
    if (!old) {
      if (currentBasket() !== initial || !basketIsCurrent() || readAttempt(key) !== null) throw Object.assign(
        new Error('Giỏ hàng đã thay đổi. Hãy kiểm tra trước khi đặt.'),{code:'CART_CHANGED'});
      try { localStorage.setItem(key, saved); } catch { throw storageError(); }
      if (readAttempt(key) !== saved) throw storageError();
    }
    function forget() {
      try {
        if (readAttempt(key) === saved) localStorage.removeItem(key);
        return readAttempt(key) === null;
      } catch { return false; }
    }
    try {
      const body = recovery ? {proof,fingerprint,expected_account:account} : {...JSON.parse(payloadText),proof};
      const data = await postOrder(body,id,recovery);
      if (data?.closed !== undefined && typeof data.closed !== 'boolean') throw Error('Invalid order response');
      if (data?.closed === true) {
        if (!recovery) throw Error('Unexpected reconciliation response');
      } else if (typeof data?.code !== 'string' || !data.code || typeof data.lookup_token !== 'string' || !data.lookup_token) {
        throw Error('Invalid order response');
      }
      const snapshot = currentBasket();
      const unchanged = await digest(snapshot) === basket && currentBasket() === snapshot;
      requireSession();
      // A response can arrive after the checkout page has unmounted. Keep the
      // proof until the active page has applied the result and can show it.
      function acknowledge() {
        if (!activeSession()) return false;
        if (data.code) {
          const receipt = receiptKey(account, data.code);
          memoryReceipts.set(receipt, data.lookup_token);
          try {
            sessionStorage.setItem(receipt, data.lookup_token);
            if (sessionStorage.getItem(receipt) !== data.lookup_token) return false;
            memoryReceipts.delete(receipt);
          } catch { return false; }
        }
        return forget();
      }
      const result = {...data, unchanged, acknowledge};
      // Keep the attempt reserved until the UI has settled the cart and receipt.
      if (accept) return {...result, receiptSaved: await accept(result)};
      return result;
    } catch (e) {
      if (!recovery && REJECTED_ORDER.has(e.code)) forget();
      throw e;
    }
  };
  if (!globalThis.navigator?.locks?.request) return withReservation(key, execute);
  let entered = false;
  try {
    return await navigator.locks.request(key,{ifAvailable:true},lock=>{
      entered = true;
      if (!lock) throw otherTab();
      return execute();
    });
  } catch (error) {
    if (entered) throw error;
    return withReservation(key, execute);
  }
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
  const owner = hex(crypto.getRandomValues(new Uint8Array(16)));
  submitting.add(key);
  let db;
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
        let abandoned = false;
        const open = indexedDB.open('bizops-checkout-coordination',1);
        open.onupgradeneeded = () => open.result.createObjectStore('leases');
        open.onsuccess = () => abandoned ? open.result.close() : resolve(open.result);
        open.onerror = () => reject(open.error);
        open.onblocked = () => { abandoned = true; reject(storageError()); };
      });
      if (!await reserve()) throw otherTab();
    } catch (error) {
      if (error.code === 'OTHER_TAB') throw error;
      throw storageError();
    }
    try { return await execute(); }
    finally { await reserve(true).catch(() => {}); }
  } finally {
    db?.close();
    submitting.delete(key);
  }
}
