// utils/cafePhotoMap.js — Ghép ảnh thật với đúng SKU / nhóm hàng.
//
// Nguyên tắc:
// 1. Nếu BACKEND ĐÃ CÓ ẢNH HỢP LỆ (products.images), dùng ảnh đó, KHÔNG ghi đè.
// 2. Nếu DB thiếu ảnh (hiện tại phần lớn SKU demo có /img/*.jpg trỏ về SPA
//    fallback hoặc không có images), chỉ khi đó mới lấy ảnh từ bộ ảnh BizOps
//    Café theo nhóm hàng + hash SKU để mỗi SKU khác nhau nhận một ảnh khác nhau.
// 3. Không bao giờ "đoán" monogram là ảnh sản phẩm: monogram chỉ là nhãn chữ
//    khi không có cả ảnh backend lẫn ảnh trong bộ của quán.
//
// Không thay đổi database contract: chỉ bổ sung lớp hiển thị phía storefront.
import { CAFE_PHOTOS } from './cafePhotos.js';
import { cleanImageUrl } from './media.js';

// Từ khoá phân nhóm theo TÊN + SKU (đã bỏ dấu, chữ thường).
const GROUP_RULES = [
  { group: 'combo', re: /combo|set|goi|packet|combo|sang|trua|team|tiet|kiem/ },
  { group: 'banhMi', re: /banh.mi|sandwich|bao|mặn|man|thit|cha|trung|op|la/ },
  { group: 'pastry', re: /banh|ngot|croissant|cake|tart|cookie|muffin|donut|pain|su|kem|trang|mieng/ },
  { group: 'fruitDrink', re: /trai.cay|fruit|sinh.to|smoothie|nuoc|lemonade|cam|chanh|dao|xoai|dau|tac|thom|cola|soda|tea.traicay/ },
  { group: 'tea', re: /tra|tea|matcha|sen|dao|vai|chay|latte.tra|oolong|thai|sua.tra|tranh|thao.moc/ },
  { group: 'icedCoffee', re: /da|cold|ice|frappe|caphe.sua.da|sua.da|den.da|nong.da/ },
  { group: 'hotCoffee', re: /ca.?phe|coffee|espresso|latte|cappuccino|americano|mocha|caramel|sua|den|nong/ },
];

function norm(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Hash chuỗi 32-bit ổn định: cùng SKU -> cùng ảnh qua mọi lần render/mọi trang.
function hash32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function cafeGroup(p) {
  const cat = norm(p?.category);
  const text = norm(`${p?.name || ''} ${p?.sku || ''} ${p?.description || ''}`);
  if (p?.is_combo) return 'combo';
  // Danh mục từ backend là tín hiệu mạnh nhất.
  if (cat === 'combo') return 'combo';
  if (cat === 'banh') return /mi|sandwich|man/.test(text) ? 'banhMi' : 'pastry';
  if (cat === 'tra') return 'tea';
  if (cat === 'cafe') return /da|cold|ice|frappe/.test(text) ? 'icedCoffee' : 'hotCoffee';
  for (const r of GROUP_RULES) {
    if (r.re.test(text)) return r.group;
  }
  return 'hotCoffee';
}

/**
 * Trả về danh sách ảnh hiển thị cho một product (đã ưu tiên ảnh thật từ API).
 * @param {object} p
 * @param {number} max
 * @returns {string[]}
 */
export function resolveProductImages(p, max = 4) {
  if (!p) return [];
  // Ảnh từ backend trước đã: cleanImageUrl kiểm tra scheme/path hợp lệ.
  const raw = typeof p.images === 'string' ? [p.images] : (p.images || p.images_json);
  const list = Array.isArray(raw) ? raw : [];
  // Backendimages: neu la duong dan /img/* cua SPA (khong co file that) thi
  // khong uu tien len truong hop co anh bo quan; giu lam anh du phong cuoi.
  const backend = [];
  const spaLike = [];
  for (const e of list) {
    const u = cleanImageUrl(typeof e === 'string' ? e : (e?.url || e?.src || e?.path || e?.image || e?.href || ''));
    if (!u || backend.includes(u) || spaLike.includes(u)) continue;
    if (/^\/img\//.test(u)) spaLike.push(u); else backend.push(u);
  }
  if (backend.length) return backend.slice(0, max);

  // Fallback có chủ đích từ bộ ảnh quán, phân nhóm + hash theo SKU.
  const group = cafeGroup(p);
  const pool = CAFE_PHOTOS[group] || CAFE_PHOTOS.hotCoffee;
  const seed = hash32(`${p.sku || ''}|${p.name || ''}`);
  const out = [];
  const used = new Set();
  for (let i = 0; i < max; i++) {
    const u = pool[(seed + i) % pool.length];
    if (!used.has(u)) { used.add(u); out.push(u); }
  }
  // Gallery: ảnh bộ quán trước, ảnh DB (/img/*) sau nếu có file thật.
  return [...out, ...spaLike].slice(0, max);
}
