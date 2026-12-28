// services/api.js — B1 chuyen sang lop HTTP dung chung (services/http.js)
// - timeout 10s, retry toi da 2 lan CHO GET (backoff 500ms/1500ms), POST khong retry
// - cache in-memory TTL 60s cho GET (products/services/banners/promotions)
// - KHONG cache don hang / tra cuu (tra cuu di qua header X-Lookup-Token)
// - giu nguyên hop dong /api/public/* — khong doi ten ham cho phia goi
import {mut, sessionGeneration} from './customer.js';
import { request, clearCache } from './http.js';
import { wholeVND } from '../utils/format.js';

export { clearCache as clearPubCache };

export async function pub(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const out = await request(path, opts);
  // Mutation => du lieu catalog trong cache co the da cu (ton kho, gia, trang
  // thai don). Xoa cache sau khi mutation thanh cong.
  if (method !== 'GET') clearCache();
  return out;
}

function normalizeProduct(product) {
  const price = wholeVND(product?.price);
  if (typeof product?.sku !== 'string' || !product.sku.trim() || typeof product.name !== 'string'
    || !product.name.trim() || price == null || price < 0n) {
    throw new Error('Thông tin sản phẩm không hợp lệ.');
  }
  return { ...product, price: price <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(price) : String(price) };
}

export async function getProducts(q = '', opts) {
  const data = await pub('/api/public/products' + (q ? `?${q}` : ''), opts);
  const total = Number(data?.meta?.total);
  if (!Array.isArray(data?.items) || data.meta?.total == null || !String(data.meta.total).trim()
    || !Number.isSafeInteger(total) || total < 0) {
    throw new Error('Danh sách sản phẩm không hợp lệ.');
  }
  const items = data.items.map(normalizeProduct);
  if (new Set(items.map(product => product.sku)).size !== items.length) {
    throw new Error('Danh sách sản phẩm bị trùng mã.');
  }
  return { ...data, items, meta: { ...data.meta, total } };
}

export const getProduct = (slug, opts) =>
  pub(`/api/public/products/${encodeURIComponent(slug)}`, opts).then(normalizeProduct);

// Batch chi tiet (gio hang/checkout): gom N sku thanh 1 lan goi catalog + loc client -> tranh N+1 waterfall
export async function getProductsBySkus(skus = [], opts) {
  const uniq = [...new Set((skus || []).filter(Boolean))].slice(0, 20);
  if (!uniq.length) return new Map();
  const query = new URLSearchParams();
  for (const sku of uniq) query.append('sku',sku);
  const data = await getProducts(query.toString(), opts);
  return new Map(data.items.map(p=>[p.sku,p]));
}
export const getServices = () => pub('/api/public/services').then((d) => d.items || d);
export const getBanners = () => pub('/api/public/banners').then((d) => d.items || d);
export const getPromos = () => pub('/api/public/promotions').then((d) => d.items || d);
export async function postOrder(body, key, reconcile = false) {
  const result = await mut('/api/public/orders' + (reconcile ? '/reconcile' : ''), 'POST', body, {'Idempotency-Key':key});
  clearCache();
  return result;
}
// Retain the random key across a lost response or reload, without persisting
// contact details. A confirmed receipt ends the intent even for identical inputs.
const serviceAttempts = new Map();
export async function postServiceReq(body) {
  const payload = JSON.stringify(body);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  const slot = 'bizops-service:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  let key = serviceAttempts.get(slot);
  try { key ||= sessionStorage.getItem(slot); } catch { /* Memory fallback for restricted storage. */ }
  if (!key) key = crypto.randomUUID();
  serviceAttempts.set(slot, key);
  try { sessionStorage.setItem(slot, key); } catch { /* Retain in memory. */ }
  const receipt = await pub('/api/public/service-requests', {
    method: 'POST', headers: {'Idempotency-Key': key}, body: payload,
  });
  if (!receipt?.code || !receipt.ticket) throw new Error('Chưa nhận được mã yêu cầu.');
  // Navigation can unmount the form while the server commits. Only the mounted
  // confirmation may retire this key, after the receipt has been rendered.
  return {...receipt, acknowledge() {
    if (serviceAttempts.get(slot) === key) serviceAttempts.delete(slot);
    try {
      if (sessionStorage.getItem(slot) === key) sessionStorage.removeItem(slot);
    } catch { /* Recovery will return the same receipt. */ }
  }};
}

// --- Gia / giao hang / khuyen mai: server la nguon su that -------------------
// Gio hang chi gui SKU + so luong + ma giam gia + phuong thuc giao; moi con so
// (don gia, giam gia, phi ship, tong) deu do backend tinh tu PostgreSQL.
const quotes = new Map();
export function quoteCart(body) {
  const key = JSON.stringify([sessionGeneration(), body]);
  if (!quotes.has(key)) {
    quotes.set(key, mut('/api/public/orders/quote','POST',body)
      .finally(() => quotes.delete(key)));
  }
  return quotes.get(key);
}
export const getShippingMethods = () => pub('/api/public/shipping-methods').then((d) => d.items || []);
export const validateCoupon = (body) =>
  pub('/api/public/coupons/validate', { method: 'POST', body: JSON.stringify(body) });
// PRIVACY: thong tin lien he gui qua HEADER, khong qua query string.
// Query string bi luu vao browser history, access log cua nginx/CDN, referer
// va analytics => lo PII (SDT/email) cho ben thu ba. Header khong bi luu o
// nhung cho nay.
export const lookupOrder = (code, contact, signal) =>
  pub(`/api/public/orders/${encodeURIComponent(code.trim())}`, {
    signal, headers: { 'X-Contact': (contact || '').trim() },
  });
export const lookupByToken = (code, token, signal) =>
  pub(`/api/public/orders/${encodeURIComponent(code.trim())}`, { signal, headers: { 'X-Lookup-Token': (token || '').trim() } });
export const postChat = (body, signal) =>
  pub('/api/public/chat', { signal, method: 'POST', body: JSON.stringify(body) });
