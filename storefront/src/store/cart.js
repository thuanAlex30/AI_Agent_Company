import { useSyncExternalStore } from 'react';

const GUEST_KEY = 'bizops-cart-v1';
const GUEST_COUPON = 'bizops-cart-coupon';
const GUEST_VERSION = 'bizops-cart-revision';
const LOCK = 'bizops-cart-write';
let KEY = GUEST_KEY;
let COUPON = GUEST_COUPON;
let VERSION = GUEST_VERSION;
let generation = 0;
let suspended = false;
export const MAX_QTY = 100;
export const MAX_LINES = 20;

function read(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function validSku(sku) {
  return typeof sku === 'string' && sku.length > 0 && sku.length <= 32 && sku.trim() === sku && Array.from(sku).every(c=>c.charCodeAt(0)>=32);
}
function parse(raw) {
  try {
    const rows = JSON.parse(raw);
    const merged = new Map();
    for (const i of rows) {
      if (!validSku(i?.sku) || !Number.isSafeInteger(i.qty) || i.qty < 1) continue;
      if (merged.has(i.sku) || merged.size < MAX_LINES)
        merged.set(i.sku, Math.min(MAX_QTY,(merged.get(i.sku)||0)+i.qty));
    }
    return Array.from(merged, ([sku,qty])=>({sku,qty}));
  } catch { return []; }
}
let cart = parse(read(KEY));
let coupon = read(COUPON);
let version = read(VERSION);
const notify = () => window.dispatchEvent(new Event('bizops-cart'));
function subscribe(fn) {
  window.addEventListener('bizops-cart', fn);
  return () => window.removeEventListener('bizops-cart', fn);
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (!e.key || [KEY, COUPON, VERSION].includes(e.key)) {
      syncStorage();
      notify();
    }
  });
}

function storageSnapshot(cartKey = KEY, couponKey = COUPON, revisionKey = VERSION) {
  return {
    items: parse(localStorage.getItem(cartKey)), code: localStorage.getItem(couponKey) || '',
    revision: localStorage.getItem(revisionKey) || '',
  };
}

let inMemoryOnly = false;
export function selectCartAccount(account, { resumeCheckout = false, pending = false } = {}) {
  const suffix = account == null ? '' : ':' + account;
  if (KEY === GUEST_KEY + suffix && suspended === pending) return;
  const transfer = resumeCheckout && !pending && !suspended && KEY === GUEST_KEY && account != null;
  const guestMemory = transfer && inMemoryOnly ? { items:cart, code:coupon, revision:version } : null;
  generation++;
  suspended = pending;
  KEY = GUEST_KEY + suffix;
  COUPON = GUEST_COUPON + suffix;
  VERSION = GUEST_VERSION + suffix;
  cart = pending ? [] : parse(read(KEY));
  coupon = pending ? '' : read(COUPON);
  version = pending ? '' : read(VERSION);
  inMemoryOnly = false;
  if (transfer) {
    void writeCart(() => {
      if (cart.length || coupon) return false;
      try {
        const saved = storageSnapshot(GUEST_KEY, GUEST_COUPON, GUEST_VERSION);
        const guest = saved.items.length ? saved : guestMemory;
        if (!guest?.items.length || !save(guest.items, guest.code, true)) return false;
        if (read(GUEST_VERSION) === guest.revision) {
          localStorage.removeItem(GUEST_KEY);
          localStorage.removeItem(GUEST_COUPON);
          localStorage.removeItem(GUEST_VERSION);
        }
        return true;
      } catch {
        return false;
      }
    });
  }
  notify();
}

function syncStorage() {
  if (inMemoryOnly || suspended) return;
  try {
    const { items, code, revision } = storageSnapshot();
    if (JSON.stringify(items) !== JSON.stringify(cart)) cart = items;
    coupon = code;
    version = revision;
  } catch { /* Keep the in-memory snapshot when storage is unavailable. */ }
}

function save(items, code, requireStorage = false) {
  const revision = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  try {
    localStorage.setItem(VERSION, revision);
    if (items !== cart || inMemoryOnly) localStorage.setItem(KEY, JSON.stringify(items));
    if (code !== coupon || inMemoryOnly) {
      if (code) localStorage.setItem(COUPON, code);
      else localStorage.removeItem(COUPON);
    }
    inMemoryOnly = false;
  } catch {
    if (requireStorage) return false;
    inMemoryOnly = true;
  }
  cart = items;
  coupon = code;
  version = revision;
  notify();
  return true;
}

async function writeCart(change, { requireLock = false } = {}) {
  const start = generation;
  const apply = () => {
    if (suspended || start !== generation) return false;
    syncStorage();
    return change();
  };
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) return requireLock ? false : apply();
  let entered = false;
  try {
    return await locks.request(LOCK, { ifAvailable: requireLock }, lock => {
      entered = true;
      return lock ? apply() : false;
    });
  } catch (error) {
    if (entered) throw error;
    return requireLock ? false : apply();
  }
}

export const getCart = () => cart;
export const getCoupon = () => coupon;
export const getCartVersion = () => version;
export const getCartGeneration = () => generation;
export const useCart = () => useSyncExternalStore(subscribe, getCart);
export const useCoupon = () => useSyncExternalStore(subscribe, getCoupon);
export const useCartGeneration = () => useSyncExternalStore(subscribe, getCartGeneration);
export const cartCount = () => cart.reduce((sum, i) => sum + i.qty, 0);
export const cartSkus = () => cart.map(i => i.sku);
export function setCoupon(code) {
  return writeCart(() => save(cart, code.trim().toUpperCase()));
}
export function addToCart(sku, qty = 1, index, max = MAX_QTY) {
  return writeCart(() => {
    if (!validSku(sku) || !Number.isInteger(qty) || qty < 1 || qty > Math.min(max, MAX_QTY)) return false;
    const previous = cart.find(i => i.sku === sku);
    if (previous) return previous.qty + qty <= max && changeQty(sku, previous.qty + qty);
    if (cart.length >= MAX_LINES) return false;
    const next = cart.slice();
    next.splice(index ?? cart.length, 0, {sku, qty});
    return save(next, coupon);
  });
}
function changeQty(sku, qty) {
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY || !cart.some(i => i.sku === sku)) return false;
  return save(qty ? cart.map(i => i.sku === sku ? {...i, qty} : i) : cart.filter(i => i.sku !== sku), coupon);
}
export function setQty(sku, qty, max = MAX_QTY) {
  return writeCart(() => qty <= max && changeQty(sku, qty));
}
export function stepQty(sku, delta, max = MAX_QTY) {
  return writeCart(() => {
    const row = cart.find(item => item.sku === sku);
    if (!row || (delta !== 1 && delta !== -1)) return false;
    const limit = Math.min(max, MAX_QTY);
    const qty = delta === 1 ? row.qty + 1 : Math.min(limit, row.qty - 1);
    if (qty < 1 || qty > limit) return false;
    return changeQty(sku, qty);
  });
}
export function removeRow(sku, toast) {
  return writeCart(() => {
    const start = generation;
    const index = cart.findIndex(i => i.sku === sku);
    if (index < 0) return;
    const {qty} = cart[index];
    changeQty(sku, 0);
    toast.info('Đã xóa món khỏi giỏ', {action: {label: 'Hoàn tác', async onClick() {
      if (start !== generation) return;
      const restored = await addToCart(sku, qty, index);
      if (!restored && start === generation) toast.error('Không thể khôi phục. Giỏ tối đa 20 món khác nhau, mỗi món tối đa 100.');
    }}});
  });
}
export function clearCart() { return writeCart(() => save([], '')); }

export function cartStorageMatches(items, code, revision) {
  if (items !== cart || code !== coupon || revision !== version || inMemoryOnly) return false;
  try {
    const saved = storageSnapshot();
    return saved.revision === revision && saved.code === code && JSON.stringify(saved.items) === JSON.stringify(items);
  } catch { return false; }
}

export function clearCartIfUnchanged(items, code, revision, active) {
  return writeCart(() => {
    if (!active() || !cartStorageMatches(items, code, revision)) return false;
    return save([], '', true);
  }, { requireLock: true });
}
