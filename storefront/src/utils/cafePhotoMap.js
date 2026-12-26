// utils/cafePhotoMap.js — Resolver ảnh sản phẩm tập trung (Storefront 2.0).
//
// Thứ tự ưu tiên:
// 1. Ảnh thật trong DB (API trả `images`, gồm URL tuyệt đối/http(s) và
//    đường dẫn gốc được máy chủ phục vụ như /media/...). Các đường dẫn
//    legacy /img/* không có file được phục vụ ở đâu cả (không có trong
//    public/, backend không static-serve) nên bị loại khỏi nhóm này —
//    chúng chỉ là đường dẫn chết trong seed cũ, không phải ảnh thật.
// 2. Ảnh local map chính xác theo SKU/slug đã biết (data demo seed).
// 3. Ảnh minh họa theo NHÓM danh mục (pool local trong cafePhotos.js),
//    xoay vòng ổn định theo SKU+tên để các món khác nhau không trùng ảnh
//    đầu tiên, và mỗi món có tiễn gallery nhiều ảnh khác nhau.
// 4. Không còn nhóm phù hợp -> [] để UI hiện placeholder tối giản.
//
// Không sinh URL bằng cách đoán tên file; mọi URL đều là tài sản local có
// thật trong public/media/cafe/ hoặc URL do API cung cấp.
import { CAFE_PHOTOS } from './cafePhotos.js';
import { cleanImageUrl } from './media.js';

// SKU/slug demo đã biết trong seed-storefront (backend/seed-storefront.cjs).
const SKU_PHOTOS = {
  'CF-SUA-01': '/media/cafe/photo-1509042239860-f550ce710b93.jpg',
  'TRA-DAO-01': '/media/cafe/photo-1576092768241-dec231879fc3.jpg',
  'BANH-01': '/media/cafe/photo-1565958011703-44f9829ba187.jpg',
  'COMBO-SANG': '/media/cafe/photo-1512621776951-a57141f2eefd.jpg',
};
const SLUG_PHOTOS = {
  'ca-phe-sua': SKU_PHOTOS['CF-SUA-01'],
  'tra-dao': SKU_PHOTOS['TRA-DAO-01'],
  'banh-ngot': SKU_PHOTOS['BANH-01'],
  'combo-sang': SKU_PHOTOS['COMBO-SANG'],
};

function norm(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function hash32(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const GROUP_RULES = [
  { group: 'combo', re: /combo|set|goi|packet|sang|trua|team|tiet kiem/ },
  { group: 'banhMi', re: /banh mi|sandwich|banh man|thit|cha|trung op/ },
  { group: 'pastry', re: /banh|croissant|cake|tart|cookie|muffin|donut|pain|kem|mieng/ },
  { group: 'fruitDrink', re: /trai cay|fruit|sinh to|smoothie|lemonade|cam|chanh|dao|xoai|dau|tac|thom|cola|soda/ },
  { group: 'tea', re: /tra|tea|matcha|sen|vai|oolong|thao moc/ },
  { group: 'icedCoffee', re: /da|cold|ice|frappe|cold brew/ },
  { group: 'hotCoffee', re: /ca phe|coffee|espresso|latte|cappuccino|americano|mocha|caramel|nong/ },
];

export function cafeGroup(p) {
  if (!p) return 'hotCoffee';
  if (p.is_combo) return 'combo';
  const cat = norm(p.category);
  if (cat === 'combo') return 'combo';
  if (cat === 'banh') return /mi|sandwich|man/.test(norm(p.name)) ? 'banhMi' : 'pastry';
  if (cat === 'tra') return 'tea';
  if (cat === 'cafe') return /da|cold|ice|frappe/.test(norm(p.name)) ? 'icedCoffee' : 'hotCoffee';
  const text = norm(`${p.name || ''} ${p.sku || ''} ${p.description || ''}`);
  for (const r of GROUP_RULES) if (r.re.test(text)) return r.group;
  return 'hotCoffee';
}

function collect(e, out) {
  if (!e) return;
  if (typeof e === 'string') {
    const s = e.trim();
    if (s.startsWith('[') || s.startsWith('{')) {
      try { collect(JSON.parse(s), out); } catch { /* JSON hỏng -> bỏ qua */ }
      return;
    }
    const u = cleanImageUrl(s);
    if (u) out.push(u);
    return;
  }
  if (Array.isArray(e)) { e.forEach((x) => collect(x, out)); return; }
  if (typeof e === 'object') {
    const u = cleanImageUrl(e.url || e.src || e.path || e.image || e.href || '');
    if (u) out.push(u);
  }
}

function dbImageUrls(p) {
  if (!p) return [];
  const raw = p.images !== undefined && p.images !== null ? p.images : p.images_json;
  const found = [];
  collect(raw, found);
  const seen = new Set();
  const out = [];
  for (const u of found) {
    if (seen.has(u)) continue;
    // /img/*: seed legacy trỏ tới file không tồn tại/không được phục vụ.
    if (/^\/img\//.test(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

/**
 * Nguồn của một URL so với sản phẩm: 'db' (ảnh thật của SKU) |
 * 'sku' (map chính xác theo SKU) | 'category' (minh họa theo nhóm) | ''.
 * Dùng để phân biệt rõ ảnh minh họa với ảnh thật trên PDP.
 */
export function productImageSource(p, url) {
  if (!p || !url) return '';
  if (dbImageUrls(p).includes(url)) return 'db';
  if (SKU_PHOTOS[p.sku] === url || SLUG_PHOTOS[p.slug] === url) return 'sku';
  const pool = CAFE_PHOTOS[cafeGroup(p)] || [];
  if (pool.includes(url)) return 'category';
  return '';
}

/**
 * Danh sách ảnh hiển thị cho sản phẩm theo đúng thứ tự ưu tiên ở đầu file.
 * @param {object} p @param {number} max @returns {string[]}
 */
export function resolveProductImages(p, max = 4) {
  if (!p || max <= 0) return [];
  const db = dbImageUrls(p);
  if (db.length) return db.slice(0, max);

  const out = [];
  const push = (u) => { if (u && !out.includes(u)) out.push(u); };
  push(SKU_PHOTOS[p.sku] || SLUG_PHOTOS[p.slug]);

  const pool = CAFE_PHOTOS[cafeGroup(p)] || CAFE_PHOTOS.hotCoffee || [];
  if (pool.length) {
    const seed = hash32(`${p.sku || ''}|${p.name || ''}|${p.slug || ''}`);
    for (let i = 0; i < pool.length && out.length < max; i++) {
      push(pool[(seed + i) % pool.length]);
    }
  }
  return out.slice(0, max);
}
