import { Link, NavLink, useLocation } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import Icon from './ui/Icon.jsx';

// Dung `localhost` (khong phai 127.0.0.1): Vite co the chi lang nghe IPv6 (::1),
// khi do 127.0.0.1 bi tu choi ket noi con localhost van phan giai dung.
const ERP_URL = import.meta.env.VITE_ERP_URL || 'http://localhost:5173';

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
  { to: '/demo-fb', label: 'Demo F&B', icon: 'service' },
  { to: '/ho-tro', label: 'Hỗ trợ', icon: 'chat' },
];

const FOOTER = [
  {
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
];

/**
 * Menu con: mo bang hover (chuot) va bang click/Enter (ban phim).
 * Escape + click ngoai deu dong. aria-expanded / aria-controls day du.
 */
function NavMenu({ label, items, id, onNavigate }) {
  // Tach "dang hover" khoi "da ghim bang click": neu dung chung mot state thi
  // chuot da hover (menu mo) roi click se toggle ve false -> menu dong ngay.
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const wrapRef = useRef(null);
  const triggerRef = useRef(null);

  const close = () => { setPinned(false); setHovered(false); };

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
  }, [open]);

  return (
    <div
      className={'nav-menu' + (open ? ' is-open' : '')}
      ref={wrapRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        className="nav-trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setPinned((p) => !p)}
      >
        {label}
        <Icon name="chevronDown" size={14} className="nav-caret" />
      </button>
      <div className="nav-pop" id={id} hidden={!open}>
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
            <Link key={it.label} to={it.to} className="nav-pop-item" onClick={() => { setOpen(false); onNavigate?.(); }}>{inner}</Link>
          ) : (
            <a key={it.label} href={it.href} className="nav-pop-item" onClick={() => { setOpen(false); onNavigate?.(); }}>{inner}</a>
          );
        })}
      </div>
    </div>
  );
}

export default function Layout({ children }) {
  const [scrolled, setScrolled] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const loc = useLocation();

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { setScrolled(window.scrollY > 8); raf = 0; });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);

  // Doi route -> dong drawer
  useEffect(() => { setDrawer(false); }, [loc.pathname]);

  // Scroll toi hash khi dieu huong tu trang khac (React Router khong tu scroll)
  useEffect(() => {
    if (loc.hash) {
      const el = document.querySelector(loc.hash);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }
  }, [loc]);

  // Khoa scroll nen khi drawer mo + dong bang Esc (dialog phai thoat duoc bang ban phim)
  useEffect(() => {
    document.body.style.overflow = drawer ? 'hidden' : '';
    if (!drawer) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setDrawer(false); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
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
            <a className="ui-btn btn-ghost ui-btn-sm hide-sm" href={ERP_URL} target="_blank" rel="noreferrer">Đăng nhập</a>
            <Link className="ui-btn btn-primary ui-btn-sm" to="/#demo">Đăng ký tư vấn</Link>
            <button
              type="button"
              className="icon-btn menu-toggle"
              aria-label={drawer ? 'Đóng menu' : 'Mở menu'}
              aria-expanded={drawer}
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
          <div className="site-drawer" role="dialog" aria-modal="true" aria-label="Menu">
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
              <a className="drawer-link" href={ERP_URL} target="_blank" rel="noreferrer">
                <Icon name="user" size={18} /> Đăng nhập ERP
              </a>
              <Link className="ui-btn btn-primary ui-btn-full" to="/#demo" style={{ marginTop: 'var(--s-3)' }}>
                Đăng ký tư vấn
              </Link>
            </nav>
          </div>
        </>
      ) : null}

      <main id="main">{children}</main>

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
