import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from './ui/Icon.jsx';
import Modal from './ui/Modal.jsx';
import { useAuth } from '../store/auth.js';
import { cartCount, getCart } from '../store/cart.js';

// Dung `localhost` (khong phai 127.0.0.1): Vite co the chi lang nghe IPv6 (::1),
// khi do 127.0.0.1 bi tu choi ket noi con localhost van phan giai dung.
const ERP_URL = import.meta.env.VITE_ERP_URL || 'http://localhost:5173';

// Phan tu co the focus trong drawer (dung cho focus trap va focus ban dau).
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// ---------------------------------------------------------------------------
// Dieu huong marketing. MOI muc deu tro toi route hoac anchor CO THAT
// (khong tao link gia, khong hua trang chua ton tai).
// ---------------------------------------------------------------------------
const NAV = [
  {
    label: 'Sản phẩm',
    items: [
      { label: 'Nền tảng tổng quan', desc: 'Một hệ thống vận hành thống nhất', to: '/nen-tang', icon: 'layers' },
      { label: 'Module nghiệp vụ', desc: 'Bán hàng, tài chính, kho, nhân sự…', href: '/#module', icon: 'grid' },
      { label: 'Quy trình nghiệp vụ', desc: 'Đơn → kho → công nợ → thanh toán', href: '/#quy-trinh', icon: 'workflow' },
      { label: 'Quản trị & bảo mật', desc: 'Phân quyền, phiên, audit', href: '/#bao-mat', icon: 'shield' },
    ],
  },
  {
    label: 'Giải pháp',
    items: [
      { label: 'Theo ngành nghề', desc: 'Bán lẻ, F&B, phân phối, sản xuất', href: '/#nganh-nghe', icon: 'building' },
      { label: 'Doanh nghiệp vừa và nhỏ', desc: 'Vận hành tập trung thay file rời', href: '/#van-de', icon: 'target' },
      { label: 'Tích hợp & triển khai', desc: 'API công khai, dữ liệu tập trung', href: '/#trien-khai', icon: 'database' },
    ],
  },
  { label: 'AI Agent', to: '/ai-agent' },
  {
    label: 'Tài nguyên',
    items: [
      { label: 'Hỏi đáp', desc: 'Câu hỏi thường gặp về sản phẩm', href: '/#faq', icon: 'info' },
      { label: 'Trung tâm hỗ trợ', desc: 'FAQ, liên hệ, chat trợ lý', to: '/ho-tro', icon: 'chat' },
      { label: 'Demo F&B', desc: 'Thử luồng đặt món → tra cứu', to: '/demo-fb', icon: 'service' },
    ],
  },
];

const MOBILE_NAV = [
  { to: '/', label: 'Tổng quan', icon: 'home', end: true },
  { to: '/nen-tang', label: 'Nền tảng', icon: 'layers' },
  { to: '/ai-agent', label: 'AI Agent', icon: 'sparkle' },
  { to: '/san-pham', label: 'Sản phẩm', icon: 'grid' },
  { to: '/tai-khoan', label: 'Tài khoản', icon: 'user' },
];

const FOOTER = [  {
    h: 'Sản phẩm',
    links: [
      { label: 'Nền tảng', to: '/nen-tang' },
      { label: 'Module nghiệp vụ', href: '/#module' },
      { label: 'AI Agent', to: '/ai-agent' },
      { label: 'Quy trình nghiệp vụ', href: '/#quy-trinh' },
    ],
  },
  {
    h: 'Giải pháp',
    links: [
      { label: 'Theo ngành nghề', href: '/#nganh-nghe' },
      { label: 'Quản trị & bảo mật', href: '/#bao-mat' },
      { label: 'Tích hợp & triển khai', href: '/#trien-khai' },
    ],
  },
  {
    h: 'Tài nguyên',
    links: [
      { label: 'Demo F&B', to: '/demo-fb' },
      { label: 'Trung tâm hỗ trợ', to: '/ho-tro' },
      { label: 'Hỏi đáp', href: '/#faq' },
    ],
  },
  {
    h: 'Tài khoản',
    links: [
      { label: 'Đăng nhập', to: '/tai-khoan/dang-nhap' },
      { label: 'Đăng ký', to: '/tai-khoan/dang-ky' },
      { label: 'Đơn hàng của tôi', to: '/tai-khoan/don-hang' },
      { label: 'Tra cứu đơn', to: '/tra-cuu' },
    ],
  },
];

/**
 * Menu con (disclosure, KHONG phai menu ARIA vi noi dung chi la cac link):
 * mo bang hover (chuot that), bang click/tap, va bang Enter/Space tren trigger.
 * aria-expanded / aria-controls luon phan anh dung trang thai that.
 */
function NavMenu({ label, items, id, onNavigate }) {
  // Tach "dang hover" khoi "da ghim bang click": neu dung chung mot state thi
  // chuot da hover (menu mo) roi click se toggle ve false -> menu dong ngay.
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const wrapRef = useRef(null);
  const triggerRef = useRef(null);
  const popRef = useRef(null);
  // Chi mo bang hover tren thiet bi co chuot that. Tren man hinh cam ung,
  // mouseenter duoc ban ra ngay truoc cu tap -> menu se "mo lai" ngay sau khi
  // nguoi dung vua dong no.
  const canHoverRef = useRef(false);
  // Sau khi nguoi dung bam trigger de DONG menu, khong cho hover mo lai cho
  // toi khi chuot roi ra ngoai (neu khong menu trong nhu khong phan hoi click).
  const suppressHoverRef = useRef(false);

  const close = useCallback(() => { setPinned(false); setHovered(false); }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    canHoverRef.current = mq.matches;
    const onChange = (e) => { canHoverRef.current = e.matches; };
    if (mq.addEventListener) { mq.addEventListener('change', onChange); return () => mq.removeEventListener('change', onChange); }
    mq.addListener(onChange); // Safari cu
    return () => mq.removeListener(onChange);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) close(); };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      // Dong bang Esc: tra focus ve trigger, neu khong focus dang o trong popup
      // se roi ve <body> va nguoi dung ban phim mat vi tri.
      close();
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  // Tab ra khoi vung menu => dong. Neu khong, menu mo mai va che noi dung ben duoi
  // trong khi focus da di tiep sang phan tu khac.
  function onBlur(e) {
    if (wrapRef.current && e.relatedTarget && !wrapRef.current.contains(e.relatedTarget)) close();
  }

  function onTriggerClick() {
    if (open) {
      suppressHoverRef.current = true;
      close();
    } else {
      setPinned(true);
    }
  }

  // Phim mui ten trong vung menu: ArrowDown tu trigger vao link dau tien,
  // ArrowDown/Up di chuyen giua cac link, Home/End toi dau/cuoi.
  function onWrapKeyDown(e) {
    if (!open || !popRef.current) return;
    if (e.key === 'Tab') return;
    const links = Array.from(popRef.current.querySelectorAll('a[href], button:not([disabled])'));
    if (!links.length) return;
    const idx = links.indexOf(document.activeElement);
    let next = null;
    if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % links.length;
    else if (e.key === 'ArrowUp') next = idx <= 0 ? links.length - 1 : idx - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = links.length - 1;
    if (next == null) return;
    e.preventDefault();
    links[next].focus();
  }

  const go = () => { close(); onNavigate?.(); };

  return (
    <div
      className={'nav-menu' + (open ? ' is-open' : '')}
      ref={wrapRef}
      onBlur={onBlur}
      onKeyDown={onWrapKeyDown}
      onMouseEnter={() => { if (canHoverRef.current && !suppressHoverRef.current) setHovered(true); }}
      onMouseLeave={() => {
        suppressHoverRef.current = false;
        // Dang dieu huong bang ban phim trong menu thi khong dong vi chuot roi ra.
        if (wrapRef.current && wrapRef.current.contains(document.activeElement)) return;
        setHovered(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="nav-trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={onTriggerClick}
      >
        {label}
        <Icon name="chevronDown" size={14} className="nav-caret" />
      </button>
      <div className="nav-pop" id={id} ref={popRef} hidden={!open}>
        {items.map((it) => {
          const inner = (
            <>
              <span className="nav-pop-ico" aria-hidden="true"><Icon name={it.icon} size={18} /></span>
              <span>
                <strong>{it.label}</strong>
                <small>{it.desc}</small>
              </span>
            </>
          );
          return it.to ? (
            <Link key={it.label} to={it.to} className="nav-pop-item" onClick={go}>{inner}</Link>
          ) : (
            <a key={it.label} href={it.href} className="nav-pop-item" onClick={go}>{inner}</a>
          );
        })}
      </div>
    </div>
  );
}


// Tai khoan khach hang (khong phai dang nhap nhan vien ERP).
// Chua dang nhap => /tai-khoan/dang-nhap. Da dang nhap => ten + menu tai khoan.
function AccountLink() {
  const { status, account } = useAuth();
  if (status === 'authed' && account) {
    return (
      <Link className="ui-btn btn-ghost ui-btn-sm hide-sm account-chip" to="/tai-khoan">
        <Icon name="user" size={16} /> {String(account.name || 'Tài khoản').split(' ').slice(-1)[0]}
      </Link>
    );
  }
  return <Link className="ui-btn btn-ghost ui-btn-sm hide-sm" to="/tai-khoan/dang-nhap">Đăng nhập</Link>;
}

// Nut gio hang: so luong lay tu store (localStorage) va cap nhat qua su kien
// 'bizops-cart' (them/xoa, ke ca tab khac qua storage event).
// Bam vao mo drawer tom tat gio ngay tai cho (khong phai roi trang), van co
// link sang trang gio day du.
function CartLink({ onOpen }) {
  const [n, setN] = useState(cartCount());
  useEffect(() => {
    const fn = () => setN(cartCount());
    window.addEventListener('bizops-cart', fn);
    return () => window.removeEventListener('bizops-cart', fn);
  }, []);
  return (
    <button type="button" className="icon-btn cart-link" aria-label={n ? `Giỏ hàng, ${n} sản phẩm` : 'Giỏ hàng'} onClick={onOpen}>
      <Icon name="cart" size={20} />
      {n > 0 ? <span className="cart-badge" aria-hidden="true">{n > 99 ? '99+' : n}</span> : null}
    </button>
  );
}

// Tim kiem nhanh tren header: dieu huong sang /tim-kiem?q=...
function HeaderSearch() {
  const [q, setQ] = useState('');
  const nav = useNavigate();
  return (
    <form
      className="header-search"
      role="search"
      onSubmit={(e) => { e.preventDefault(); const v = q.trim(); if (v) { nav('/tim-kiem?q=' + encodeURIComponent(v)); setQ(''); } }}
    >
      <Icon name="search" size={16} aria-hidden="true" />
      <input
        type="search"
        aria-label="Tìm sản phẩm"
        placeholder="Tìm món, sản phẩm…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        maxLength={60}
      />
    </form>
  );
}

/**
 * Drawer tom tat gio: hien thi dung nhung gi store co (SKU + so luong) va
 * KHONG tu tinh tien. Tong tien chi hien thi khi trang Gio/Checkout lay bao gia
 * tu server; o day chi nhac dieu do de khong bao gio hien con so sai.
 */
function CartDrawer({ open, onClose }) {
  const [lines, setLines] = useState([]);
  useEffect(() => {
    const sync = () => setLines(getCart());
    sync();
    if (!open) return undefined;
    window.addEventListener('bizops-cart', sync);
    return () => window.removeEventListener('bizops-cart', sync);
  }, [open]);

  const count = lines.reduce((s, i) => s + Number(i.qty), 0);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Giỏ hàng"
      variant="drawer"
      labelledBy="cart-drawer-title"
      footer={(
        <div className="row" style={{ width: '100%' }}>
          <Link className="ui-btn btn-ghost" to="/gio" onClick={onClose}>Xem giỏ đầy đủ</Link>
          <Link className="ui-btn btn-primary" to="/thanh-toan" onClick={onClose} style={{ marginLeft: 'auto' }}>
            Thanh toán →
          </Link>
        </div>
      )}
    >
      {!lines.length ? (
        <p style={{ color: 'var(--ink-400)' }}>Giỏ đang trống. Chọn món trong thực đơn để bắt đầu.</p>
      ) : (
        <>
          <p style={{ color: 'var(--ink-400)', fontSize: 'var(--fs-sm)', marginTop: 0 }}>
            {count} sản phẩm · {lines.length} dòng
          </p>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--s-2)' }}>
            {lines.map((l) => (
              <li key={l.sku} style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--s-3)', borderBottom: '1px dashed var(--line)', paddingBottom: 'var(--s-2)' }}>
                <span className="mono" style={{ fontSize: 'var(--fs-sm)' }}>{l.sku}</span>
                <span style={{ color: 'var(--ink-600)' }}>× {l.qty}</span>
              </li>
            ))}
          </ul>
          <p style={{ color: 'var(--ink-400)', fontSize: 'var(--fs-xs)' }}>
            Giá và tổng tiền do hệ thống tính ở bước thanh toán.
          </p>
        </>
      )}
    </Modal>
  );
}

// Shell theo loai mat phang. Moi loai co be ngang rieng:
// - marketing: khong boc (trang tu dung .container de full-bleed dung)
// - commerce: luoi san pham rong
// - reading: van ban / bieu mau / tai khoan (hep hon de doc)
// - checkout / account: mat phang rieng cua chung
const MARKETING = ['/', '/nen-tang', '/ai-agent', '/ho-tro'];
// Mat phang thuong mai: can rong de luoi san pham / 2 cot gio hang thở được.
const COMMERCE = ['/gio', '/thanh-toan', '/xac-nhan', '/san-pham', '/tim-kiem', '/khuyen-mai', '/dich-vu', '/tra-cuu'];
const READING = ['/tai-khoan/dang-nhap', '/tai-khoan/dang-ky', '/tai-khoan/quen-mat-khau', '/tai-khoan/dat-lai-mat-khau', '/tai-khoan/xac-minh'];
function shellFor(path) {
  if (MARKETING.includes(path)) return '';
  if (path.startsWith('/thanh-toan')) return 'page-shell page-shell-checkout';
  if (path.startsWith('/tai-khoan')) return accountShell(path);
  if (path.startsWith('/san-pham')) return 'page-shell page-shell-wide';
  if (path === '/demo-fb') return 'page-shell page-shell-wide';
  if (READING.includes(path)) return 'page-shell page-shell-narrow';
  if (COMMERCE.includes(path)) return 'page-shell';
  return '';
}
function accountShell(path) {
  return path === '/tai-khoan/don-hang' || path.startsWith('/tai-khoan/don-hang/')
    ? 'page-shell'
    : 'page-shell page-shell-narrow';
}

export default function Layout({ children }) {
  const [scrolled, setScrolled] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const loc = useLocation();
  // Shell theo loai mat phang: moi loai co be ngang phu hop, khong bat tat ca
  // trang dung chung mot container. Trang marketing tu boc `.container` nen
  // khong can shell (de full-bleed hoat dong).
  const shell = shellFor(loc.pathname);
  const menuBtnRef = useRef(null);
  const drawerRef = useRef(null);
  // true khi drawer dong VI DOI ROUTE: luc do khong duoc tra focus ve nut menu
  // (focus phai o noi dung moi), va cung khong duoc "nhay" ve trigger cu.
  const routeCloseRef = useRef(false);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { setScrolled(window.scrollY > 8); raf = 0; });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);

  // Doi route -> dong drawer. Danh dau de effect focus biet day KHONG phai
  // nguoi dung chu dong dong: khong gianh lai focus sau khi da dieu huong.
  //
  // setState trong effect la dung o day: drawer phai dong DONG BO voi su kien
  // dieu huong (he thong ngoai React = router), khong the tinh tu du lieu render.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { routeCloseRef.current = true; setDrawer(false); }, [loc.pathname]);

  // Scroll toi hash khi dieu huong tu trang khac (React Router khong tu scroll)
  useEffect(() => {
    if (loc.hash) {
      const el = document.querySelector(loc.hash);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }
  }, [loc]);

  /* Drawer di dong = dialog modal that su:
     - khoa scroll nen, don dep o CUNG mot cleanup (khong de body bi khoa lai);
     - dua focus vao drawer khi mo, giu focus ben trong (Tab / Shift+Tab vong);
     - Escape dong; khi dong thi tra focus ve nut da mo no.
     effect chi phu thuoc `drawer` nen listener khong bi dang ky trung. */
  useEffect(() => {
    if (!drawer) return undefined;
    routeCloseRef.current = false; // lan dong nay la do nguoi dung, khong phai do route
    const opener = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : menuBtnRef.current;
    const panel = drawerRef.current;
    // Chup gia tri ref NGAY trong effect: cleanup chay sau nay, ref co the da tro
    // sang node khac (hoac null) => focus se tra ve sai cho.
    const menuBtn = menuBtnRef.current;
    document.body.style.overflow = 'hidden';

    const focusables = () => Array.from(panel ? panel.querySelectorAll(FOCUSABLE) : []);
    // Focus phan tu dau tien phu hop (nut dong) thay vi ca drawer.
    focusables()[0]?.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); setDrawer(false); return; }
      if (e.key !== 'Tab' || !panel) return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0]; const last = f[f.length - 1];
      const inside = panel.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);

    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
      // Dong do doi route: khong gianh focus ve trigger. Neu focus da mat (link
      // vua bam da bi go khoi DOM) thi chuyen focus toi noi dung moi.
      if (routeCloseRef.current) {
        routeCloseRef.current = false;
        if (!document.activeElement || document.activeElement === document.body) {
          const main = document.getElementById('main');
          if (main) main.focus();
        }
        return;
      }
      // Tra focus ve noi da mo drawer de nguoi dung ban phim khong mat ngu canh.
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
      else menuBtn?.focus();
    };
  }, [drawer]);

  return (
    <>
      <a className="skip-link" href="#main">Bỏ qua tới nội dung</a>

      <header className={'site-header' + (scrolled ? ' is-scrolled' : '')}>
        <div className="container site-header-inner">
          <Link className="brand" to="/" aria-label="BizOps AI — trang chủ">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 19V9l7-5 7 5v10" />
                <path d="M9.5 19v-5h5v5" />
              </svg>
            </span>
            BizOps<span className="brand-ai">AI</span>
          </Link>

          <nav className="site-nav" aria-label="Danh mục chính">
            {NAV.map((n, i) => (n.items
              ? <NavMenu key={n.label} label={n.label} items={n.items} id={'nav-pop-' + i} />
              : <NavLink key={n.label} to={n.to} className="nav-link">{n.label}</NavLink>))}
          </nav>

          <div className="site-actions">
            <HeaderSearch />
            <AccountLink />
            <CartLink onOpen={() => setCartOpen(true)} />
            <Link className="ui-btn btn-primary ui-btn-sm hide-sm" to="/#demo">Đăng ký tư vấn</Link>
            <button
              ref={menuBtnRef}
              type="button"
              className="icon-btn menu-toggle"
              aria-label={drawer ? 'Đóng menu' : 'Mở menu'}
              aria-expanded={drawer}
              aria-controls="site-drawer"
              onClick={() => setDrawer((d) => !d)}
            >
              <Icon name={drawer ? 'close' : 'menu'} size={22} />
            </button>
          </div>
        </div>
      </header>

      {drawer ? (
        <>
          <div className="site-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />
          <div id="site-drawer" ref={drawerRef} className="site-drawer" role="dialog" aria-modal="true" aria-label="Menu">
            <div className="site-drawer-head">
              <span className="brand brand-dark">BizOps<span className="brand-ai">AI</span></span>
              <button type="button" className="icon-btn" aria-label="Đóng menu" onClick={() => setDrawer(false)}>
                <Icon name="close" size={20} />
              </button>
            </div>
            <nav className="site-drawer-nav" aria-label="Menu di động">
              {MOBILE_NAV.map((n) => (
                <NavLink key={n.to} to={n.to} end={n.end} className="drawer-link">
                  <Icon name={n.icon} size={18} /> {n.label}
                </NavLink>
              ))}
              <div className="drawer-sep" />
              <Link className="drawer-link" to="/gio">
                <Icon name="cart" size={18} /> Giỏ hàng
              </Link>
              <Link className="drawer-link" to="/tai-khoan/dang-nhap">
                <Icon name="user" size={18} /> Tài khoản khách hàng
              </Link>
              <a className="drawer-link" href={ERP_URL} target="_blank" rel="noreferrer">
                <Icon name="lock" size={18} /> Đăng nhập ERP (nhân viên)
              </a>
              <Link className="ui-btn btn-primary ui-btn-full" to="/#demo" style={{ marginTop: 'var(--s-3)' }}>
                Đăng ký tư vấn
              </Link>
            </nav>
          </div>
        </>
      ) : null}

      <main id="main" tabIndex={-1}>
        {shell ? <div className={shell}>{children}</div> : children}
      </main>

      <CartDrawer open={cartOpen} onClose={() => setCartOpen(false)} />

      <footer className="site-footer">
        <div className="container site-footer-inner">
          <div className="site-footer-brand">
            <span className="brand brand-dark">BizOps<span className="brand-ai">AI</span></span>
            <p>Enterprise Operations Platform powered by AI Agents. Quản lý vận hành doanh nghiệp trên một nền tảng thống nhất.</p>
            <span className="ui-badge bd-neutral">Website giới thiệu sản phẩm · bản demo</span>
          </div>
          {FOOTER.map((col) => (
            <div key={col.h} className="site-footer-col">
              <h2 className="footer-h">{col.h}</h2>
              {col.links.map((l) => (l.to
                ? <Link key={l.label} to={l.to}>{l.label}</Link>
                : <a key={l.label} href={l.href}>{l.label}</a>))}
            </div>
          ))}
          <div className="site-footer-col">
            <h2 className="footer-h">Liên hệ</h2>
            <Link to="/ho-tro">Trung tâm hỗ trợ</Link>
            <a href={ERP_URL} target="_blank" rel="noreferrer">Đăng nhập ERP</a>
            <Link to="/#demo">Đăng ký tư vấn</Link>
          </div>
        </div>
        <div className="container site-footer-legal">
          <span>© {new Date().getFullYear()} BizOps AI. Bản demo giới thiệu sản phẩm.</span>
          <span className="site-footer-legal-links">
            <Link to="/ho-tro">Điều khoản &amp; quyền riêng tư</Link>
            <span aria-hidden="true">·</span>
            <Link to="/ho-tro">Hỗ trợ</Link>
          </span>
        </div>
      </footer>

      <nav className="mobile-nav" aria-label="Điều hướng nhanh">
        {MOBILE_NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}>
            <span className="mnav-ico"><Icon name={n.icon} size={22} /></span>
            <span>{n.label}</span>
          </NavLink>
        ))}
      </nav>
    </>
  );
}
