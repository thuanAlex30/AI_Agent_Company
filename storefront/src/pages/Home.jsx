// pages/Home.jsx — Storefront F&B (BizOps Café): hero, thuc don, quy trinh dat mon.
// Duoc dung boi /demo-fb (co gan nhan du lieu minh hoa). Dung CHUNG du lieu va
// luong that voi cua hang: API /api/public/*, gio hang localStorage, /thanh-toan,
// /xac-nhan, /tra-cuu. Moi trang thai hien thi deu den tu backend hoac store that.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getProducts, getPromos } from '../services/api.js';
import { fmtVND } from '../utils/format.js';
import { getCart } from '../store/cart.js';
import ProductCard from '../components/ProductCard.jsx';
import ProductArt from '../components/ProductArt.jsx';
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
  const hero = all.slice(0, 3);

  return (
    <>
      {/* ---------------- HERO ---------------- */}
      <section className="home-hero">
        <div>
          <Badge tone="brand">BizOps Café</Badge>
          <h1>Cà phê, trà &amp; bánh cho ngày làm việc</h1>
          <p>
            Đặt món giao tận văn phòng, hoặc đặt teabreak cho cả team. Giá hiển thị là giá web,
            hệ thống xác thực lại khi thanh toán.
          </p>
          <div className="home-hero-cta">
            <a className="ui-btn btn-primary ui-btn-lg" href="#menu">Xem thực đơn</a>
            <Link className="ui-btn btn-ghost ui-btn-lg" to="/gio">
              Giỏ hàng{cartN ? ` (${cartN})` : ''}
            </Link>
            <Link className="ui-btn btn-ghost ui-btn-lg" to="/tra-cuu">Tra cứu đơn</Link>
          </div>
        </div>
        <div className="home-hero-visual" aria-hidden="true">
          {hero.length
            ? hero.map((p, i) => <ProductArt key={p.sku} p={p} ratio={i === 0 ? 'square' : 'card'} />)
            : <div className="part part-square" />}
        </div>
      </section>

      {/* ---------------- COMBO / FLASH ---------------- */}
      {combo ? (
        <div className="flash">
          <div style={{ display: 'flex', gap: 'var(--s-3)', alignItems: 'center', minWidth: 0 }}>
            <ProductArt p={combo} ratio="thumb" />
            <div style={{ minWidth: 0 }}>
              <Badge tone="sale">Combo tiết kiệm</Badge>
              <strong style={{ display: 'block', marginTop: 4 }}>{combo.name}</strong>
              <div className="price">{fmtVND(combo.price)}</div>
            </div>
          </div>
          <Link className="ui-btn btn-primary" to={`/san-pham/${combo.slug}`}>Xem combo</Link>
        </div>
      ) : null}

      {/* ---------------- MENU ---------------- */}
      <section id="menu" aria-labelledby="menu-h">
        <div className="sechd">
          <div>
            <h2 id="menu-h">Thực đơn</h2>
            <p style={{ margin: 0, color: 'var(--ink-400)', fontSize: 'var(--fs-sm)' }}>
              {all.length ? `${all.length} món đang bán` : 'Đang tải thực đơn…'}
            </p>
          </div>
          <Link className="ui-btn btn-ghost ui-btn-sm" to="/gio">Giỏ hàng →</Link>
        </div>

        <div className="chip-row" role="group" aria-label="Lọc theo danh mục" style={{ marginBottom: 'var(--s-4)' }}>
          {MENU.map((m) => (
            <button
              key={m.value || 'all'}
              type="button"
              className={'chip' + (cat === m.value ? ' is-active' : '')}
              aria-pressed={cat === m.value}
              onClick={() => setCat(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>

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
            {shown.map((p) => <ProductCard key={p.sku} p={p} toast={toast} />)}
          </div>
        ) : null}
      </section>

      {/* ---------------- KHUYEN MAI (du lieu that) ---------------- */}
      {promos.length > 0 ? (
        <section aria-labelledby="promo-h" style={{ marginTop: 'var(--s-7)' }}>
          <div className="sechd">
            <h2 id="promo-h">Ưu đãi đang chạy</h2>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/khuyen-mai">Tất cả →</Link>
          </div>
          <div className="commerce-grid">
            {promos.slice(0, 4).map((m) => (
              <article className="card" key={m.code}>
                <Badge tone="sale">{m.code}</Badge>
                <h3 style={{ marginTop: 'var(--s-2)' }}>{m.title}</h3>
                <p style={{ color: 'var(--ink-600)', margin: '0 0 var(--s-2)' }}>{m.description}</p>
                <p style={{ color: 'var(--ink-400)', fontSize: 'var(--fs-xs)', margin: 0 }}>
                  {m.start_date || ''} → {m.end_date || ''}
                </p>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {/* ---------------- QUY TRINH DAT MON ---------------- */}
      <section aria-labelledby="flow-h" style={{ marginTop: 'var(--s-7)' }}>
        <div className="sechd"><h2 id="flow-h">Đặt món thế nào?</h2></div>
        <div className="commerce-grid">
          {[
            { n: 1, t: 'Chọn món', d: 'Thêm vào giỏ từ thực đơn', to: '/san-pham', icon: 'grid' },
            { n: 2, t: 'Kiểm tra giỏ', d: 'Số lượng và tổng tiền do hệ thống tính', to: '/gio', icon: 'cart' },
            { n: 3, t: 'Thanh toán', d: 'Nhập thông tin nhận hàng, chọn cách giao', to: '/thanh-toan', icon: 'wallet' },
            { n: 4, t: 'Theo dõi đơn', d: 'Tra cứu bằng mã đơn + SĐT/email', to: '/tra-cuu', icon: 'search' },
          ].map((s) => (
            <Link className="cat-tile" key={s.n} to={s.to}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Badge tone="brand">Bước {s.n}</Badge>
                <Icon name={s.icon} size={18} />
              </span>
              <strong>{s.t}</strong>
              <span>{s.d}</span>
            </Link>
          ))}
        </div>
      </section>

      {/* ---------------- LOI ICH ---------------- */}
      <section aria-labelledby="perk-h" style={{ marginTop: 'var(--s-7)' }}>
        <div className="sechd"><h2 id="perk-h">Cam kết của quán</h2></div>
        <div className="commerce-grid">
          {PERKS.map((p) => (
            <div className="card" key={p.t}>
              <span style={{ color: 'var(--accent-600)' }}><Icon name={p.icon} size={20} /></span>
              <h3 style={{ margin: 'var(--s-2) 0 4px' }}>{p.t}</h3>
              <p style={{ margin: 0, color: 'var(--ink-400)', fontSize: 'var(--fs-sm)' }}>{p.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ---------------- TEABREAK ---------------- */}
      <section aria-labelledby="tb-h" style={{ marginTop: 'var(--s-7)' }}>
        <div className="sechd">
          <h2 id="tb-h">Đặt teabreak cho văn phòng</h2>
          <Link className="ui-btn btn-ghost ui-btn-sm" to="/dich-vu">Báo giá →</Link>
        </div>
        <div className="card" style={{ display: 'flex', gap: 'var(--s-3)', alignItems: 'center', flexWrap: 'wrap' }}>
          <Icon name="gift" size={22} />
          <p style={{ margin: 0, flex: 1, minWidth: 220, color: 'var(--ink-600)' }}>
            Teabreak 30–1000 người, xuất hoá đơn VAT, setup tận nơi. Gửi yêu cầu để được báo giá.
          </p>
          <Link className="ui-btn btn-primary" to="/dich-vu">Gửi yêu cầu</Link>
        </div>
      </section>
    </>
  );
}
