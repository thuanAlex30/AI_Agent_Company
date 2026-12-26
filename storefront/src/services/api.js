// services/api.js — B1 chuyen sang lop HTTP dung chung (services/http.js)
// - timeout 10s, retry toi da 2 lan CHO GET (backoff 500ms/1500ms), POST khong retry
// - cache in-memory TTL 60s cho GET (products/services/banners/promotions)
// - KHONG cache don hang / tra cuu (tra cuu di qua header X-Lookup-Token)
// - giu nguyên hop dong /api/public/* — khong doi ten ham cho phia goi
import { request, clearCache } from './http.js';

export { clearCache as clearPubCache };

export async function pub(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const out = await request(path, opts);
  // Mutation => du lieu catalog trong cache co the da cu (ton kho, gia, trang
  // thai don). Xoa cache sau khi mutation thanh cong.
  if (method !== 'GET') clearCache();
  return out;
}

export const getProducts = (q = '') => pub('/api/public/products' + (q ? `?${q}` : ''));
export const getProduct = (slug) => pub(`/api/public/products/${encodeURIComponent(slug)}`);

// Batch chi tiet (gio hang/checkout): gom N sku thanh 1 lan goi catalog + loc client -> tranh N+1 waterfall
export async function getProductsBySkus(skus = []) {
  const uniq = [...new Set((skus || []).filter(Boolean))].slice(0, 20);
  if (!uniq.length) return new Map();
  const d = await getProducts('limit=50');
  const map = new Map();
  for (const p of (d.items || [])) map.set(p.sku, p);
  // SKU chua co trong page 1 -> fetch rieng tung cai con thieu.
  const missing = uniq.filter((s) => !map.has(s));
  // CHI 404 (san pham khong ton tai/ngung ban) moi duoc coi la "khong co";
  // loi mang / 5xx / rate-limit PHAI noi len cho caller, neu khong UI se
  // hieu nham "mat ket noi" thanh "san pham da bi xoa" (va co the dat hang
  // voi gia 0).
  await Promise.all(missing.map(async (s) => {
    try { const p = await getProduct(s); map.set(p.sku || s, p); }
    catch (e) {
      if (e && (e.code === 'NOT_FOUND' || e.status === 404)) return;
      throw e;
    }
  }));
  return map;
}
export const getServices = () => pub('/api/public/services').then((d) => d.items || d);
export const getBanners = () => pub('/api/public/banners').then((d) => d.items || d);
export const getPromos = () => pub('/api/public/promotions').then((d) => d.items || d);
export const postOrder = (body, key) =>
  pub('/api/public/orders', {
    method: 'POST',
    headers: key ? { 'Idempotency-Key': key } : {},
    body: JSON.stringify(body),
  });
export const postServiceReq = (body) =>
  pub('/api/public/service-requests', { method: 'POST', body: JSON.stringify(body) });

// --- Gia / giao hang / khuyen mai: server la nguon su that -------------------
// Gio hang chi gui SKU + so luong + ma giam gia + phuong thuc giao; moi con so
// (don gia, giam gia, phi ship, tong) deu do backend tinh tu PostgreSQL.
const quotes = new Map();
export function quoteCart(body) {
  const key = JSON.stringify(body);
  if (!quotes.has(key)) {
    quotes.set(key, request('/api/public/orders/quote', {method:'POST', body:key})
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
export const lookupOrder = (code, contact) =>
  pub(`/api/public/orders/${encodeURIComponent(code.trim())}`, {
    headers: { 'X-Contact': (contact || '').trim() },
  });
export const lookupByToken = (code, token) =>
  pub(`/api/public/orders/${encodeURIComponent(code.trim())}`, { headers: { 'X-Lookup-Token': (token || '').trim() } });
export const postChat = (body) =>
  pub('/api/public/chat', { method: 'POST', body: JSON.stringify(body) });
