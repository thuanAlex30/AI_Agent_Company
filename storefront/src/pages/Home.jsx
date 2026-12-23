// pages/Home.jsx — BizOps Cafe: editorial cafe homepage.
//
// Bo cuc bien tap (editorial), KHONG phai luoi the:
//   hero bat doi xung (chu lon + anh san pham that) -> dai danh muc dang chuoi
//   -> thuc don luoi -> dai uu dai -> quy trinh dang danh so -> cam ket + teabreak.
// Du lieu: 100% tu API /api/public/* va store that (khong bia mon, khong bia gia).
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getProducts, getPromos } from '../services/api.js';
import { fmtVND } from '../utils/format.js';
import { getCart } from '../store/cart.js';
import ProductCard from '../components/ProductCard.jsx';
import ProductMedia from '../components/ProductMedia.jsx';
import Badge from '../components/ui/Badge.jsx';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import { SkeletonCard } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const MENU = [
  { value: '', label: 'Tất cả' },
  { value: 'cafe', label: 'Cà phê' },
  { value: 'tra', label: 'Trà' },
  { value: 'banh', label: 'Bánh' },
  { value: 'combo', label: 'Combo' },
];

// Loi ich cua quan: noi dung that, khong phai badge trang tri.
const PERKS = [
  { icon: 'clock', t: '8h–22h mỗi ngày', d: 'Nhận đơn giao trong khung giờ này' },
  { icon: 'truck', t: 'Nội thành 1–2 ngày', d: 'Liên tỉnh 2–4 ngày' },
  { icon: 'refresh', t: 'Đổi trả 7 ngày', d: 'Khi lỗi nhà sản xuất' },
  { icon: 'receipt', t: 'Hoá đơn VAT', d: 'Xuất trong 2 ngày làm việc' },
];

const STEPS = [
  { n: '01', t: 'Chọn món', d: 'Thêm vào giỏ từ thực đơn.', to: '/san-pham' },
  { n: '02', t: 'Kiểm tra giỏ', d: 'Số lượng và tổng tiền do hệ thống tính.', to: '/gio' },
  { n: '03', t: 'Thanh toán', d: 'Nhập thông tin nhận hàng, chọn cách giao.', to: '/thanh-toan' },
  { n: '04', t: 'Theo dõi đơn', d: 'Tra cứu bằng mã đơn + SĐT/email.', to: '/tra-cuu' },
];

export default function Home({ toast, pageTitle, pageDesc }) {
  const [items, setItems] = useState(null);
  const [promos, setPromos] = useState([]);
  const [err, setErr] = useState('');
  const [cat, setCat] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [cartN, setCartN] = useState(() => getCart().reduce((s, i) => s + Number(i.qty), 0));

  usePageMeta(
    pageTitle || 'BizOps Café — thực đơn & đặt món',
    pageDesc || 'Cà phê, trà, bánh và combo cho văn phòng. Đặt món, giao nội thành 1–2 ngày, tra cứu đơn trực tuyến.'
  );

  useEffect(() => {
    const fn = () => setCartN(getCart().reduce((s, i) => s + Number(i.qty), 0));
    window.addEventListener('bizops-cart', fn);
    return () => window.removeEventListener('bizops-cart', fn);
  }, []);

  useEffect(() => {
    let alive = true;
    setErr('');
    Promise.all([getProducts('limit=50'), getPromos().catch(() => [])])
      .then(([d, pm]) => { if (alive) { setItems(d.items || []); setPromos(pm || []); } })
      .catch((e) => { if (alive) setErr(e.message || 'Không tải được thực đơn'); });
    return () => { alive = false; };
  }, [reloadKey]);

  const all = items || [];
  const shown = useMemo(
    () => (cat ? all.filter((p) => (p.is_combo ? 'combo' : p.category) === cat) : all),
    [all, cat]
  );
  const combo = all.find((p) => p.is_combo);
  const heroProduct = all[0];

  return (
    <div className="cafe">
      {/* ---------------- HERO: bat doi xung, chu lon ben trai ---------------- */}
      <section className="cafe-hero">
        <div className="cafe-hero-copy">
          <span className="cafe-eyebrow">BizOps Café · Thực đơn hằng ngày</span>
          <h1 className="cafe-hero-h">
            Cà phê, trà &amp; bánh<br />
            <em>cho ngày làm việc.</em>
          </h1>
          <p className="cafe-hero-lead">
            Đặt món giao tận văn phòng, hoặc đặt teabreak cho cả team. Giá hiển thị là giá web,
            hệ thống xác thực lại khi thanh toán.
          </p>
          <div className="cafe-hero-cta">
            <a className="ui-btn btn-primary ui-btn-lg" href="#menu">Xem thực đơn</a>
            <Link className="ui-btn btn-ghost ui-btn-lg" to="/gio">
              Giỏ hàng{cartN ? ` (${cartN})` : ''}
            </Link>
            <Link className="ui-btn btn-ghost ui-btn-lg" to="/tra-cuu">Tra cứu đơn</Link>
          </div>
        </div>

        {/* Anh that cua san pham dau tien; khong co anh thi placeholder toi gian
            (khung giay + monogram), khong ve ly/tach minh hoa. */}
        <div className="cafe-hero-visual">
          {heroProduct
            ? <ProductMedia p={heroProduct} ratio="hero" priority />
            : <div className="pmedia pmedia-hero"><span className="pmedia-fallback" aria-hidden="true" /></div>}
          {heroProduct ? (
            <Link className="cafe-hero-tag" to={`/san-pham/${heroProduct.slug}`}>
              <span>{heroProduct.name}</span>
              <strong>{fmtVND(heroProduct.price)}</strong>
            </Link>
          ) : null}
        </div>
      </section>

      {/* ---------------- DAI DANH MUC (chuoi, khong phai the) ---------------- */}
      <nav className="cafe-strip" aria-label="Danh mục thực đơn">
        <span className="cafe-strip-label">Danh mục</span>
        <div className="cafe-strip-list" role="group" aria-label="Lọc theo danh mục">
          {MENU.map((m) => (
            <button
              key={m.value || 'all'}
              type="button"
              className={'cafe-strip-item' + (cat === m.value ? ' is-active' : '')}
              aria-pressed={cat === m.value}
              onClick={() => setCat(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="cafe-strip-meta">{all.length ? `${all.length} món` : 'Đang tải…'}</span>
      </nav>

      {/* ---------------- COMBO / UU DAI NOI BAT (dai ngang, khong phai card) ---------------- */}
      {combo ? (
        <section className="cafe-feature" aria-labelledby="combo-h">
          <div className="cafe-feature-media">
            <ProductMedia p={combo} ratio="wide" />
          </div>
          <div className="cafe-feature-copy">
            <Badge tone="sale">Combo tiết kiệm</Badge>
            <h2 id="combo-h">{combo.name}</h2>
            <p>{combo.description || 'Gồm nhiều món bán chạy, giá tốt hơn mua lẻ. Tồn kho tính theo thành phần.'}</p>
            <div className="cafe-feature-price">{fmtVND(combo.price)}</div>
            <Link className="ui-btn btn-primary" to={`/san-pham/${combo.slug}`}>Xem combo</Link>
          </div>
        </section>
      ) : null}

      {/* ---------------- THUC DON ---------------- */}
      <section id="menu" aria-labelledby="menu-h" className="cafe-menu">
        <header className="cafe-sec-head">
          <h2 id="menu-h" className="cafe-sec-h">Thực đơn</h2>
          <Link className="ui-btn btn-ghost ui-btn-sm" to="/gio">Giỏ hàng →</Link>
        </header>

        {err ? (
          <ErrorState title="Không tải được thực đơn" description={err} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : null}

        {!items && !err ? (
          <div className="commerce-grid">{[1, 2, 3, 4].map((i) => <SkeletonCard key={i} />)}</div>
        ) : null}

        {items && shown.length === 0 ? (
          <EmptyState
            icon="search"
            title="Chưa có món trong danh mục này"
            description="Thử danh mục khác hoặc xem tất cả."
            action={<Button variant="ghost" onClick={() => setCat('')}>Xem tất cả</Button>}
          />
        ) : null}

        {shown.length > 0 ? (
          <div className="commerce-grid">
            {shown.map((p, i) => <ProductCard key={p.sku} p={p} toast={toast} priority={i < 2} />)}
          </div>
        ) : null}
      </section>

      {/* ---------------- UU DAI (du lieu that) ---------------- */}
      {promos.length > 0 ? (
        <section aria-labelledby="promo-h" className="cafe-promos">
          <header className="cafe-sec-head">
            <h2 id="promo-h" className="cafe-sec-h">Ưu đãi đang chạy</h2>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/khuyen-mai">Tất cả →</Link>
          </header>
          <ul className="cafe-promo-list">
            {promos.slice(0, 4).map((m) => (
              <li key={m.code}>
                <span className="cafe-promo-code">{m.code}</span>
                <strong>{m.title}</strong>
                <span className="cafe-promo-desc">{m.description}</span>
                <span className="cafe-promo-date">
                  {m.start_date || ''} → {m.end_date || ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ---------------- QUY TRINH (danh so, khong phai the) ---------------- */}
      <section aria-labelledby="flow-h" className="cafe-flow">
        <h2 id="flow-h" className="cafe-sec-h">Đặt món thế nào?</h2>
        <ol className="cafe-steps">
          {STEPS.map((s) => (
            <li key={s.n}>
              <Link to={s.to}>
                <span className="cafe-step-n">{s.n}</span>
                <strong>{s.t}</strong>
                <span>{s.d}</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      {/* ---------------- CAM KET (van ban, khong phai 4 card) ---------------- */}
      <section aria-labelledby="perk-h" className="cafe-perks">
        <h2 id="perk-h" className="cafe-sec-h">Cam kết của quán</h2>
        <ul>
          {PERKS.map((p) => (
            <li key={p.t}>
              <Icon name={p.icon} size={18} />
              <span><strong>{p.t}</strong> {p.d}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* ---------------- TEABREAK ---------------- */}
      <section aria-labelledby="tb-h" className="cafe-teabreak">
        <div>
          <h2 id="tb-h">Đặt teabreak cho văn phòng</h2>
          <p>Teabreak 30–1000 người, xuất hoá đơn VAT, setup tận nơi. Gửi yêu cầu để được báo giá trong 24h.</p>
        </div>
        <Link className="ui-btn btn-primary ui-btn-lg" to="/dich-vu">Gửi yêu cầu</Link>
      </section>
    </div>
  );
}
