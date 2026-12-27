// main.jsx — Entry + mount.
//
// SPEC §7.1/§7.2: LCP chi duoc ghi MOT lan, o thoi diem paint DAU TIEN.
//
// index.html chua STATIC SHELL (hero + H1) de H1 paint ngay tu HTML ma khong
// phai doi JS tai + phan tich + render React.
//
// Vấn đề (đo bằng PerformanceObserver, scripts/bench.cjs + scripts/lcp-elements.cjs):
//   `createRoot().render()` của React 18 XOÁ #root rồi vẽ lại. Nếu React mount
//   TRƯỚC lúc trình duyệt kịp paint, shell bị xoá TRƯỚC lần paint đầu tiên →
//   ứng viên LCP đầu (H1 của shell) bị MẤT → Chrome chỉ ghi LCP ở thời điểm React
//   vẽ xong (~2.9–3.4 s) → vượt ngân sách 2.5 s.
//
// Cách sửa: cho trình duyệt PAINT shell trước, rồi mới mount React.
//   - `requestAnimationFrame`: trình duyệt commit một frame (paint shell).
//   - `setTimeout(..., 0)`: là MACROTASK → chạy SAU bước render của frame đó →
//     React mount SAU khi shell đã paint.
//   - H1 của React có CÙNG kích thước với H1 của shell (cùng CSS inline) →
//     Chrome KHÔNG ghi lại LCP (LCP chỉ cập nhật khi ứng viên MỚI có diện tích
//     LỚN HƠN ứng viên hiện tại).
import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/tokens.css';
import './styles/fonts.css';
import './styles/ui.css';
import './styles.css';
import './styles/landing.css';
// IMMERSIVE DIGITAL MOTION: nap SAU landing.css de các rule chuyển động
// override transition/animation tĩnh đã có (không dùng !important).
import './styles/motion.css';
import './styles/premium.css';
import './styles/three.css';
// Commerce surfaces 2.0 (art san pham, gio hang, tai khoan, checkout summary)
import './styles/commerce.css';
// BizOps Café: nhan dien thuong mai F&B (header/footer/trang mua hang rieng).
import './styles/cafe.css';
// Button Experience 2.0: nap CUOI de thang cac rule min-height cu.
import './styles/buttons.css';
import './styles/storefront.css';
import App from './App.jsx';

const container = document.getElementById('root');

/**
 * PRELOAD chunk cua route hien tai — loai bo "waterfall" lazy-load.
 *
 * Vấn đề (đo bằng scripts/route-preload-lab.cjs + scripts/timeline.cjs, Slow 4G):
 *   Route dung `React.lazy` -> chunk route chi duoc tai SAU khi index.js da
 *   chay xong va render. Day la 1 ROUND-TRIP thua (150ms RTT) + them mot lan
 *   parse/compile chunk. Timeline that tren /san-pham:
 *       421ms  vendor-react.js  (bat dau tai)
 *      4263ms  Catalog.js       (route chunk — sau khi app da render)
 *   -> UI chi co the hien san pham o ~4.4s -> TBT cao.
 *
 * Cách sửa: `import()` chunk route NGAY khi module index.js chay (song song voi
 *   viec React mount). Dynamic import khong block render, nhung browser bat dau
 *   tai chunk ngay -> chunk san dung khi React can.
 *   => giu duoc lợi ích "chi tai chunk can dung" + bo duoc 1 RTT.
 */
function preloadRouteChunk() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const MAP = {
    '/': () => import('./pages/Landing.jsx'),
    '/nen-tang': () => import('./pages/NenTang.jsx'),
    '/ai-agent': () => import('./pages/AiAgent.jsx'),
    '/demo-fb': () => import('./pages/DemoFb.jsx'),
    '/san-pham': () => import('./pages/Catalog.jsx'),
    '/dich-vu': () => import('./pages/Services.jsx'),
    '/gio': () => import('./pages/Cart.jsx'),
    '/thanh-toan': () => import('./pages/Checkout.jsx'),
    '/xac-nhan': () => import('./pages/Confirm.jsx'),
    '/tra-cuu': () => import('./pages/Lookup.jsx'),
    '/tim-kiem': () => import('./pages/SearchPage.jsx'),
    '/khuyen-mai': () => import('./pages/Promos.jsx'),
    '/ho-tro': () => import('./pages/Support.jsx'),
    '/tai-khoan': () => import('./pages/account/Account.jsx'),
    '/tai-khoan/dang-nhap': () => import('./pages/account/Login.jsx'),
    '/tai-khoan/dang-ky': () => import('./pages/account/Register.jsx'),
    '/tai-khoan/quen-mat-khau': () => import('./pages/account/Password.jsx'),
    '/tai-khoan/dat-lai-mat-khau': () => import('./pages/account/Password.jsx'),
    '/tai-khoan/xac-minh': () => import('./pages/account/Password.jsx'),
    '/tai-khoan/don-hang': () => import('./pages/account/MyOrders.jsx'),
  };
  const loader = /^\/san-pham\/[^/]+$/.test(path)
    ? () => import('./pages/Detail.jsx')
    : /^\/tai-khoan\/don-hang\/[^/]+$/.test(path)
      ? () => import('./pages/account/MyOrders.jsx')
      : MAP[path];
  if (!loader) return;
  // ChatWidget: phu add-on, tai song song de mo FAB ngay.
  import('./components/ChatWidget.jsx').catch(() => {});
  // Dynamic import: bat dau tai ngay, khong block.
  loader().catch(() => {});
}
function mountApp() {
  if (!container) return;
  preloadRouteChunk();
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

// Mount sau khi shell da paint:
//  - Tab dang hien: cho 1 frame (rAF) roi mount o macrotask ke tiep -> shell paint truoc.
//  - Tab an (mo o background / prerender): rAF KHONG BAO GIO chay, va Chrome boc
//    timer xuong ~1 lan/phut -> app se ket o shell tinh rat lau. Khong co paint
//    nao de giu nen mount ngay.
if (document.visibilityState === 'visible' && typeof window.requestAnimationFrame === 'function') {
  window.requestAnimationFrame(() => {
    window.setTimeout(mountApp, 0);
  });
} else {
  mountApp();
}
