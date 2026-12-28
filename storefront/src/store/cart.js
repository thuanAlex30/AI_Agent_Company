import { useSyncExternalStore } from 'react';

const KEY = 'bizops-cart-v1';
const COUPON = 'bizops-cart-coupon';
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
const notify = () => window.dispatchEvent(new Event('bizops-cart'));
function subscribe(fn) {
  window.addEventListener('bizops-cart', fn);
  return () => window.removeEventListener('bizops-cart', fn);
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key === KEY || !e.key) cart = parse(read(KEY));
    if (e.key === COUPON || !e.key) coupon = read(COUPON);
    if (!e.key || [KEY, COUPON].includes(e.key)) notify();
  });
}
function persist(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* Keep the in-memory snapshot when storage is unavailable. */ }
  notify();
}
function save(items) {
  cart = items;
  persist(KEY, JSON.stringify(cart));
  return true;
}
export const getCart = () => cart;
export const getCoupon = () => coupon;
export const useCart = () => useSyncExternalStore(subscribe, getCart);
export const useCoupon = () => useSyncExternalStore(subscribe, getCoupon);
export const cartCount = () => cart.reduce((sum, i) => sum + i.qty, 0);
export const cartSkus = () => cart.map(i => i.sku);
export function setCoupon(code) {
  coupon = code.trim().toUpperCase();
  persist(COUPON, coupon);
}
export function addToCart(sku, qty = 1, index = cart.length) {
  if (!validSku(sku) || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) return false;
  const previous = cart.find(i => i.sku === sku);
  if (previous) return setQty(sku, previous.qty + qty);
  if (cart.length >= MAX_LINES) return false;
  const next = cart.slice();
  next.splice(index, 0, {sku, qty});
  return save(next);
}
export function setQty(sku, qty) {
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY || !cart.some(i => i.sku === sku)) return false;
  return save(qty ? cart.map(i => i.sku === sku ? {...i, qty} : i) : cart.filter(i => i.sku !== sku));
}
export function removeRow(sku, toast) {
  const index = cart.findIndex(i => i.sku === sku);
  if (index < 0) return;
  const {qty} = cart[index];
  setQty(sku, 0);
  toast.info('Đã xóa món khỏi giỏ', {action: {label: 'Hoàn tác', onClick() {
    if (!addToCart(sku, qty, index)) toast.error('Không thể khôi phục. Giỏ tối đa 20 món khác nhau, mỗi món tối đa 100.');
  }}});
}
export function clearCart() { save([]); setCoupon(''); }

export function cartStorageMatches(items, code) {
  if (items !== cart || code !== coupon) return false;
  try {
    // A change can already be in storage while its cross-tab event is queued.
    return JSON.stringify(parse(localStorage.getItem(KEY))) === JSON.stringify(items)
      && (localStorage.getItem(COUPON) || '') === code;
  } catch { return false; }
}

export function clearCartIfUnchanged(items, code) {
  if (!cartStorageMatches(items, code)) return false;
  clearCart();
  return true;
}
