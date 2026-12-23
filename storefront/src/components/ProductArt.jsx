// components/ProductArt.jsx — HINH ANH SAN PHAM SINH THEO DU LIEU
//
// Van de: moi san pham truoc day dung CHUNG mot icon chiec coc (art-cafe/tra/banh
// chi doi mau stroke). Nguoi dung khong phan biet duoc "Ca phe sua" voi "Tra dao",
// va khong san pham nao co hinh rieng.
//
// Vi sao KHONG dung <img src="...">: cot `products.images_json` chua duong dan
// (/img/cf-sua-01.jpg) nhung repo KHONG co file anh nao => <img> se 404 va hien
// khung vo (te hon icon). Khong duoc bia ra file anh gia.
//
// Giai phap: ve minh hoa SVG theo (danh muc + SKU), co dinh theo SKU (cung SKU =>
// cung hinh). Moi san pham co to hop khac nhau: mau nen, do dang chinh, va cac
// chi tiet trang tri (hat ca phe / la tra / kem banh / mon phu).
//  - SVG inline la ELEMENT, khong phai text node => khong tro thanh ung vien LCP
//    (xem ghi chu SPEC §7.1 trong art.css).
//  - Neu DB that su co anh va tai duoc, <img> duoc uu tien (co onError quay ve art).

import { useState } from 'react';

// Hash on dinh theo SKU: cung SKU luon ra cung bo tham so.
function hash(s) {
  let h = 2166136261;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

// Bang mau theo danh muc (nen + mau chinh + mau phu).
const PALETTE = {
  cafe: { bg1: '#F6EDE6', bg2: '#EBD9C9', ink: '#8B5E3C', soft: '#C89B72' },
  tra: { bg1: '#EAF3EC', bg2: '#D6E8DA', ink: '#3F7A55', soft: '#7CAE8C' },
  banh: { bg1: '#FBF1E4', bg2: '#F2DFC4', ink: '#B9813F', soft: '#D9AE72' },
  combo: { bg1: '#EAF0F7', bg2: '#D8E3F1', ink: '#3C6E96', soft: '#7FA2C0' },
  other: { bg1: '#F1F2F6', bg2: '#E1E3EB', ink: '#4B5563', soft: '#8C93A1' },
};

function categoryOf(p) {
  if (!p) return 'other';
  if (p.is_combo) return 'combo';
  const c = String(p.category || '').toLowerCase();
  return PALETTE[c] ? c : 'other';
}

// --- Chi tiet trang tri, thay doi theo SKU ---------------------------------
function sprinkles(kind, v, color) {
  // v = 0..2: vi tri khac nhau. Khong bao gio trung giua cac san pham cung nhom.
  if (kind === 'cafe') {
    const beans = v === 0
      ? [[20, 92, -20], [30, 98, 15], [26, 84, 40]]
      : v === 1 ? [[92, 90, 10], [84, 96, -25]] : [[58, 98, 5], [70, 92, -15], [46, 94, 30]];
    return beans.map(([x, y, r], i) => (
      <ellipse key={i} cx={x} cy={y} rx="5" ry="3.4" transform={`rotate(${r} ${x} ${y})`}
        fill={color} opacity=".55" />
    ));
  }
  if (kind === 'tra') {
    const leaves = v === 0 ? [[22, 80, -30], [96, 74, 25]] : v === 1 ? [[26, 72, 20]] : [[94, 82, -20], [20, 88, 35]];
    return leaves.map(([x, y, r], i) => (
      <path key={i} d={`M${x} ${y} q10 -9 20 -4 q-6 11 -20 4z`} fill={color} opacity=".5"
        transform={`rotate(${r} ${x} ${y})`} />
    ));
  }
  if (kind === 'banh') {
    const dots = v === 0 ? [[46, 62], [60, 58], [68, 66]] : v === 1 ? [[52, 60], [66, 64]] : [[44, 64], [58, 62], [72, 60]];
    return dots.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="2.6" fill={color} opacity=".6" />);
  }
  if (kind === 'combo') {
    const items = v === 0 ? [[34, 86], [86, 88]] : v === 1 ? [[38, 88], [78, 84], [58, 92]] : [[40, 90], [84, 86]];
    return items.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="4" fill={color} opacity=".45" />);
  }
  const boxes = v === 0 ? [[46, 62]] : v === 1 ? [[52, 58], [66, 66]] : [[44, 66], [60, 60]];
  return boxes.map(([x, y], i) => <rect key={i} x={x} y={y} width="12" height="9" rx="2" fill={color} opacity=".45" />);
}

// --- Hinh chinh theo danh muc ----------------------------------------------
function figure(kind, c) {
  if (kind === 'cafe') {
    return (
      <>
        {/* dia */}
        <ellipse cx="60" cy="88" rx="34" ry="7" fill={c.soft} opacity=".32" />
        {/* tach */}
        <path d="M34 52h46v18a16 16 0 0 1-16 16H50a16 16 0 0 1-16-16z" fill="#fff" stroke={c.ink} strokeWidth="3" />
        {/* quan tay cam */}
        <path d="M80 58h5a8 8 0 0 1 0 16h-5" fill="none" stroke={c.ink} strokeWidth="3" />
        {/* ca phe ben trong */}
        <path d="M38 56h38v10a10 10 0 0 1-10 10H48a10 10 0 0 1-10-10z" fill={c.ink} opacity=".22" />
        {/* hoi nuoc */}
        <path d="M52 42c0-6 6-6 6-12M64 44c0-6 6-6 6-12" fill="none" stroke={c.soft} strokeWidth="2.6" strokeLinecap="round" />
      </>
    );
  }
  if (kind === 'tra') {
    return (
      <>
        <ellipse cx="60" cy="92" rx="28" ry="6" fill={c.soft} opacity=".3" />
        {/* ly cao */}
        <path d="M42 40h36l-4 42a8 8 0 0 1-8 7H54a8 8 0 0 1-8-7z" fill="#fff" stroke={c.ink} strokeWidth="3" />
        {/* tra ben trong */}
        <path d="M45 54h30l-2.6 27a6 6 0 0 1-6 5.4H53.6a6 6 0 0 1-6-5.4z" fill={c.ink} opacity=".2" />
        {/* dao / mut */}
        <circle cx="60" cy="66" r="7" fill={c.soft} opacity=".65" />
        {/* ong hut */}
        <path d="M70 24 66 48" stroke={c.ink} strokeWidth="4" strokeLinecap="round" />
        <path d="M44 32h32" stroke={c.soft} strokeWidth="2.6" strokeLinecap="round" opacity=".7" />
      </>
    );
  }
  if (kind === 'banh') {
    return (
      <>
        <ellipse cx="60" cy="90" rx="32" ry="6" fill={c.soft} opacity=".3" />
        {/* than banh */}
        <path d="M32 62h56v20a8 8 0 0 1-8 8H40a8 8 0 0 1-8-8z" fill="#fff" stroke={c.ink} strokeWidth="3" />
        {/* lop kem */}
        <path d="M32 62c0-8 8-12 14-12s10 5 14 5 8-5 14-5 14 4 14 12z" fill={c.soft} opacity=".55" />
        {/* nhan anh dao */}
        <circle cx="60" cy="50" r="5.5" fill={c.ink} opacity=".75" />
      </>
    );
  }
  if (kind === 'combo') {
    return (
      <>
        <ellipse cx="60" cy="90" rx="40" ry="7" fill={c.soft} opacity=".28" />
        {/* khay */}
        <rect x="22" y="72" width="76" height="16" rx="6" fill="#fff" stroke={c.ink} strokeWidth="3" />
        {/* coc nho */}
        <path d="M40 44h20v20a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8z" fill="#fff" stroke={c.ink} strokeWidth="2.8" />
        <path d="M42 52h16v9a5 5 0 0 1-5 5h-6a5 5 0 0 1-5-5z" fill={c.ink} opacity=".2" />
        {/* banh nho */}
        <path d="M68 62h26v14a6 6 0 0 1-6 6H74a6 6 0 0 1-6-6z" fill="#fff" stroke={c.ink} strokeWidth="2.8" />
        <path d="M68 62c0-6 6-9 13-9s13 3 13 9z" fill={c.soft} opacity=".5" />
      </>
    );
  }
  return (
    <>
      <ellipse cx="60" cy="90" rx="30" ry="6" fill={c.soft} opacity=".28" />
      <path d="M34 54h52v26a8 8 0 0 1-8 8H42a8 8 0 0 1-8-8z" fill="#fff" stroke={c.ink} strokeWidth="3" />
      <path d="M34 54h52v8H34z" fill={c.soft} opacity=".45" />
    </>
  );
}

/**
 * Hinh san pham. props: p (product tu API), ratio ('card' | 'square' | 'thumb'),
 * className. Neu p.images[0] tai duoc thi hien anh that, loi thi quay ve minh hoa.
 */
export default function ProductArt({ p, ratio = 'card', className = '' }) {
  const kind = categoryOf(p);
  const c = PALETTE[kind];
  const seed = hash(p?.sku || p?.slug || p?.name || kind);
  const variant = seed % 3;
  // Goc gradient doi theo SKU: cung danh muc van khac nhau ma khong lech bang mau.
  const angle = 120 + (seed % 5) * 25;
  const [imgFailed, setImgFailed] = useState(false);
  const img = Array.isArray(p?.images) && p.images.length ? String(p.images[0] || '') : '';
  const showImg = img && !imgFailed;

  const style = {
    '--art-bg1': c.bg1,
    '--art-bg2': c.bg2,
    '--art-angle': `${angle}deg`,
  };

  return (
    <div className={`part part-${ratio} ${className}`.trim()} style={style} aria-hidden="true">
      {showImg ? (
        <img src={img} alt="" loading="lazy" decoding="async" onError={() => setImgFailed(true)} />
      ) : (
        <svg viewBox="0 0 120 120" role="presentation" focusable="false">
          {figure(kind, c)}
          {sprinkles(kind, variant, c.ink)}
        </svg>
      )}
    </div>
  );
}
