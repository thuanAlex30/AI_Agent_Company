// components/CafeHeader.jsx — Header riêng cho BizOps Café (khu thương mại).
//
// Tách khỏi header marketing ERP: khách đang mua cà phê/bánh không cần thấy
// "Module nghiệp vụ" hay "Quản trị & bảo mật". Cùng API, cùng auth, cùng cart
// engine với storefront enterprise, nhưng điều hướng và nhận diện là của quán.
//
// Không đổi đường dẫn thương mại hiện có: mọi link ở đây trỏ tới route đã tồn tại.
import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import Modal from './ui/Modal.jsx';
import Icon from './ui/Icon.jsx';
import { useAuth } from '../store/auth.js';
import { useCart } from '../store/cart.js';

// Danh mục trùng với giá trị `category` mà backend trả về (xem Catalog.jsx).
export const CAFE_CATS = [
  { to: '/san-pham?category=cafe', label: 'Cà phê', key: 'cafe' },
  { to: '/san-pham?category=tra', label: 'Trà', key: 'tra' },
  { to: '/san-pham?category=banh', label: 'Bánh', key: 'banh' },
  { to: '/san-pham?category=combo', label: 'Combo', key: 'combo' },
];

export default function CafeHeader({ onOpenCart }) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const n = useCart().reduce((sum,i) => sum + i.qty,0);
  const loc = useLocation();
  const nav = useNavigate();
  const { status, account } = useAuth();
  const [q, setQ] = useState('');
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { setScrolled(window.scrollY > 8); raf = 0; });
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);

  // Đổi route -> đóng menu mobile.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setOpen(false); }, [loc.pathname, loc.search]);

  // Menu mobile là dialog thật: khóa scroll nền, Escape đóng, trả focus về nút mở.
  useEffect(() => {
    const wide = matchMedia('(min-width:1000px)');
    const direction = matchMedia('(orientation:landscape)');
    const close = () => setOpen(false);
    wide.addEventListener('change',close);
    direction.addEventListener('change',close);
    return () => {wide.removeEventListener('change',close); direction.removeEventListener('change',close);};
  }, []);

  function submitSearch(e) {
    e.preventDefault();
    const v = q.trim();
    if (v) { nav('/tim-kiem?q=' + encodeURIComponent(v)); setQ(''); }
  }

  return (
    <>
      <header className={'cafe-header' + (scrolled ? ' is-scrolled' : '')}>
        <div className="cafe-header-inner">
          <Link className="cafe-brand" to="/demo-fb" aria-label="BizOps Café — trang chủ cửa hàng">
            <span className="cafe-brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z" />
                <path d="M16 10h2.5a2.5 2.5 0 0 1 0 5H16" />
                <path d="M7 5.5c0-.8.8-1 .8-1.8M11 5.5c0-.8.8-1 .8-1.8" />
              </svg>
            </span>
            <span className="cafe-brand-txt">BizOps<em>Café</em></span>
          </Link>

          <nav className="cafe-nav" aria-label="Danh mục cửa hàng">
            <NavLink to="/san-pham" end className="cafe-nav-link">
              Thực đơn
            </NavLink>
            <NavLink to="/khuyen-mai" className={({ isActive }) => 'cafe-nav-link' + (isActive ? ' is-active' : '')}>
              Khuyến mãi
            </NavLink>
            <NavLink to="/dich-vu" className={({ isActive }) => 'cafe-nav-link' + (isActive ? ' is-active' : '')}>
              Teabreak
            </NavLink>
            <NavLink to="/ho-tro/cafe" className="cafe-nav-link">Hỗ trợ</NavLink>
          </nav>

          <form className="cafe-search" role="search" aria-label="Tìm món trong cửa hàng" onSubmit={submitSearch}>
              <input
                type="search"
                aria-label="Tìm món"
                placeholder="Tìm cà phê, trà, bánh…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                maxLength={60}
              />
              <button type="submit" className="cafe-search-submit" aria-label="Tìm món"><Icon name="search" size={17}/></button>
          </form>
          <div className="cafe-actions">
            <Link className="cafe-icon cafe-search-link" to="/tim-kiem" aria-label="Tìm món"><Icon name="search" size={20}/></Link>
            <Link className="cafe-icon cafe-track" to="/tra-cuu" aria-label="Tra cứu đơn"><Icon name="receipt" size={19} /></Link>
            <Link className="cafe-icon cafe-account" to={status === 'authed' ? '/tai-khoan' : '/tai-khoan/dang-nhap'} aria-label={status === 'authed' ? 'Tài khoản của tôi' : 'Đăng nhập'}>
              <Icon name="user" size={19} />
              {status === 'authed' && account ? <span className="cafe-icon-dot" aria-hidden="true" /> : null}
            </Link>
            <button type="button" className="cafe-icon cafe-cart" aria-label={n ? `Giỏ hàng, ${n} sản phẩm` : 'Giỏ hàng'} onClick={onOpenCart}>
              <Icon name="cart" size={19} />
              {n > 0 ? <span className="cafe-cart-n" aria-hidden="true">{n > 99 ? '99+' : n}</span> : null}
            </button>
            <button
              type="button"
              className="cafe-icon cafe-menu-btn"
              aria-label={open ? 'Đóng menu' : 'Mở menu'}
              aria-expanded={open}
              aria-haspopup="dialog"
              onClick={() => setOpen((v) => !v)}
            >
              <Icon name={open ? 'close' : 'menu'} size={20} />
            </button>
          </div>
        </div>
      </header>

      <Modal open={open} title="BizOps Café" variant="drawer" onClose={() => setOpen(false)}>
            <nav onClick={e => {if (e.target.closest('a')) setOpen(false);}} className="cafe-drawer-nav" aria-label="Menu cửa hàng di động">
              <Link to="/demo-fb">Trang chủ cửa hàng</Link>
              <Link to="/san-pham">Toàn bộ thực đơn</Link>
              {CAFE_CATS.map((c) => <Link key={c.key} to={c.to}>{c.label}</Link>)}
              <Link to="/khuyen-mai">Khuyến mãi</Link>
              <Link to="/dich-vu">Đặt teabreak</Link>
              <Link to="/tra-cuu">Tra cứu đơn</Link>
              <Link to="/ho-tro/cafe">Câu hỏi thường gặp</Link>
              <button className="ui-btn btn-ghost" onClick={() => {setOpen(false); requestAnimationFrame(() => window.dispatchEvent(new Event('bizops-open-chat')));}}>Hỗ trợ đặt món</button>
              <Link to="/gio">Giỏ hàng{n ? ` (${n})` : ''}</Link>
              <Link to={status === 'authed' ? '/tai-khoan' : '/tai-khoan/dang-nhap'}>
                {status === 'authed' ? 'Tài khoản của tôi' : 'Đăng nhập / Đăng ký'}
              </Link>
            </nav>
      </Modal>
    </>
  );
}

// Footer thương mại: gọn, đúng việc, không lặp lại sitemap ERP.
export function CafeFooter() {
  const {status} = useAuth();
  const count = useCart().reduce((sum,i) => sum+i.qty,0);
  return (
    <footer className="cafe-footer">
      <div className="cafe-footer-inner">
        <div className="cafe-footer-brand">
          <span className="cafe-brand-txt">BizOps<em>Café</em></span>
          <p>Cà phê, trà và bánh cho ngày làm việc. Đặt giao tận văn phòng, hoặc đặt teabreak cho cả team.</p>
          <span className="cafe-footer-note">Khu demo F&amp;B · dữ liệu minh hoạ</span>
        </div>
        <div className="cafe-footer-col">
          <h2>Mua sắm</h2>
          <Link to="/san-pham">Thực đơn</Link>
          <Link to="/khuyen-mai">Khuyến mãi</Link>
          <Link to="/gio">Giỏ hàng ({count})</Link>
          <Link to="/tra-cuu">Tra cứu đơn</Link>
        </div>
        <div className="cafe-footer-col">
          <h2>Hỗ trợ</h2>
          <Link to="/ho-tro/cafe">Câu hỏi thường gặp</Link>
          <Link to="/dich-vu">Đặt teabreak</Link>
          <Link to="/tai-khoan/don-hang">Đơn hàng của tôi</Link>
          <Link to={status === 'authed' ? '/tai-khoan' : '/tai-khoan/dang-nhap'}>{status === 'authed' ? 'Tài khoản của tôi' : 'Đăng nhập'}</Link>
          <button className="footer-chat" onClick={() => window.dispatchEvent(new Event('bizops-open-chat'))}>Hỗ trợ đặt món</button>
        </div>
        <div className="cafe-footer-col">
          <h2>BizOps AI</h2>
          <Link to="/">Về trang chủ</Link>
          <Link to="/nen-tang">Nền tảng</Link>
          <Link to="/ai-agent">AI Agent</Link>
        </div>
      </div>
      <div className="cafe-footer-legal">
        <span>© {new Date().getFullYear()} BizOps AI · BizOps Café là khu demo, không phải cửa hàng thương mại đang hoạt động.</span>
      </div>
    </footer>
  );
}

export function CafeMobileNav({onOpenCart}) {
  const items = useCart().reduce((sum, item) => sum + item.qty, 0);
  return <nav className="mobile-nav cafe-mobile-nav" aria-label="Đặt món nhanh">
    <NavLink to="/san-pham"><Icon name="grid" size={18}/>Thực đơn</NavLink>
    <NavLink to="/khuyen-mai"><Icon name="tag" size={18}/>Ưu đãi</NavLink>
    <button className="ui-btn btn-primary" type="button" onClick={onOpenCart}>
      <Icon name="cart" size={18}/><span>Giỏ hàng{items > 0 ? ` (${items})` : ''}</span>
    </button>
  </nav>;
}
