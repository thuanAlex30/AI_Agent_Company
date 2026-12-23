// utils/media.js — Chuan hoa duong dan hinh anh san pham tu API.
//
// Nguon du lieu: backend tra `images` = JSON.parse(products.images_json) (catalog.js).
// Nhung gia tri trong DB khong dong nhat giua cac lan nhap lieu:
//   ['/media/cf-sua-01.jpg']
//   [{ url: '/media/cf-sua-01.jpg', alt: 'Ca phe sua' }]
//   '["/media/a.jpg","/media/b.jpg"]'      (bi luu long thanh chuoi JSON lan nua)
//   ['https://cdn.example.com/a.webp', 'a.jpg']
//   [null, { src: '...' }]
// => Moi noi tu doc `p.images[0]` se sai theo mot kieu khac nhau. Ham o day la
// NOI DUY NHAT quyet dinh "mot muc trong images co phai URL dung duoc khong".
//
// Nguyen tac: KHONG DOAN DUONG DAN. Chi chap nhan gia tri da ro rang la duong dan
// (bat dau bang `/`, `http(s)://`, `data:image/`, hoac `blob:`). Chuoi tran kieu
// `a.jpg` bi bo qua thay vi tu ghep thanh `/media/a.jpg` (ghep sai => 404 im lang).

// Goc CDN/backend neu trien khai tach domain. Rong = dung cung origin (dev proxy
// /api + /media ve backend). Cau hinh qua VITE_MEDIA_BASE, khong suy dien.
const MEDIA_BASE = String(import.meta.env.VITE_MEDIA_BASE || '').replace(/\/+$/, '');

const OK_SCHEME = /^(https?:\/\/|data:image\/|blob:)/i;

function cleanUrl(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s) return '';
  // Chan javascript: / data:text-html trong duong dan tu DB.
  if (/^(javascript|vbscript|file):/i.test(s)) return '';
  if (OK_SCHEME.test(s)) return s;
  // Duong dan tuong doi goc: /media/x.jpg
  if (s.startsWith('/')) return MEDIA_BASE ? MEDIA_BASE + s : s;
  // Chuoi tran ("a.jpg") -> khong biet nam o dau => bo qua, khong doan.
  return '';
}

// Mot muc co the la string | {url|src|path|image} | JSON long | null.
function entryUrl(e) {
  if (!e) return '';
  if (typeof e === 'string') {
    const s = e.trim();
    // Chuoi long JSON: '["/media/a.jpg"]'
    if (s.startsWith('[') || s.startsWith('{')) {
      try {
        const parsed = JSON.parse(s);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const x of list) {
          const u = entryUrl(x);
          if (u) return u;
        }
        return '';
      } catch { return ''; }
    }
    return cleanUrl(s);
  }
  if (typeof e === 'object') {
    return cleanUrl(e.url || e.src || e.path || e.image || e.href || '');
  }
  return '';
}

/**
 * Danh sach URL anh hop le (da khu trung lap, toi da `max`).
 * @param {{images?:any}} p
 * @param {number} max
 * @returns {string[]}
 */
export function imageUrls(p, max = 6) {
  let raw = p && p.images;
  if (typeof raw === 'string') raw = [raw];
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const e of raw) {
    const u = entryUrl(e);
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
    if (out.length >= max) break;
  }
  return out;
}

/** Anh dai dien dau tien (hoac '' neu khong co). */
export function primaryImage(p) {
  return imageUrls(p, 1)[0] || '';
}

/**
 * Nhan ngan cho placeholder khi san pham chua co anh: chu cai dau cua ten
 * (toi da 2 tu). Khong phai hinh minh hoa san pham, chi la nhan chu.
 */
export function monogram(name, sku) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return String(sku || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
}
