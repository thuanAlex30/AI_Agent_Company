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
import {seedImage} from './cafePhotos.js';

const MEDIA_BASE = String(import.meta.env.VITE_MEDIA_BASE || '').replace(/\/+$/, '');

const OK_SCHEME = /^(https?:\/\/|data:image\/|blob:)/i;

export function cleanImageUrl(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s) return '';
  // Chan javascript: / data:text-html trong duong dan tu DB.
  if (/^(javascript|vbscript|file):/i.test(s)) return '';
  if (OK_SCHEME.test(s)) return s;
  // Duong dan tuong doi goc: /media/x.jpg
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  // Chuoi tran ("a.jpg") -> khong biet nam o dau => bo qua, khong doan.
  return '';
}

// Mot muc co the la string | {url|src|path|image} | JSON long | null.
// Gom DE QUY: chuoi JSON long chua nhieu muc van phai lay het, khong chi muc dau.
function collectUrls(e, out) {
  if (!e) return;
  if (typeof e === 'string') {
    const s = e.trim();
    if (s.startsWith('[') || s.startsWith('{')) {
      try { collectUrls(JSON.parse(s), out); } catch { /* JSON hong -> bo qua muc */ }
      return;
    }
    const u = cleanImageUrl(s);
    if (u) out.push(u);
    return;
  }
  if (Array.isArray(e)) { e.forEach((x) => collectUrls(x, out)); return; }
  if (typeof e === 'object') {
    const u = cleanImageUrl(e.url || e.src || e.path || e.image || e.href || '');
    if (u) out.push(u);
  }
}

/**
 * Danh sach URL anh THAT tu du lieu san pham (da khu trung lap, toi da `max`,
 * giu dung thu tu uu tien cua API). Khong tu sinh URL, khong doan duong dan:
 * san pham khong co anh trong DB thi tra [] de UI hien placeholder trung thuc.
 * @param {{images?:any, images_json?:any}} p
 * @param {number} max
 * @returns {string[]}
 */
export function imageUrls(p, max = 6) {
  const urls = [];
  collectUrls(p?.images, urls);
  collectUrls(p?.images_json, urls);
  return [...new Set(urls.map(path => {
    const url = seedImage(p?.sku, path);
    if (url.startsWith('/media/cafe/')) return url;
    return url.startsWith('/') ? MEDIA_BASE + url : url;
  }).filter(Boolean))].slice(0, max);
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
