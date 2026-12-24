// pages/Home.jsx — BizOps Café: trang chủ thương mại (full-bleed).
//
// Moi du lieu hien thi deu tu API that (/api/public/*) hoac cau hinh duoc xac
// nhan: khong bia mon, bia gia, bia khuyen mai, khong cam ket dich vu chua co
// nguon du lieu chinh thuc. Hero la banner chien dich, KHONG gan ten/gia cua
// mot SKU bat ky len anh nen khong tuong ung.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getProducts, getPromos } from '../services/api.js';
import { fmtVND } from '../utils/format.js';
import { getCart } from '../store/cart.js';
import ProductCard from '../components/ProductCard.jsx';
import ProductMedia from '../components/ProductMedia.jsx';
import { SkeletonCard } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import { CAFE_HERO } from '../utils/cafePhotos.js';
import { imageUrls } from '../utils/media.js';

const MENU = [
  { value: '', label: 'Tất cả' },
  { value: 'cafe', label: 'Cà phê' },
  { value: 'tra', label: 'Trà' },
  { value: 'banh', label: 'Bánh' },
  { value: 'combo', label: 'Combo' },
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
    pageDesc || 'Cà phê, trà, bánh và combo cho văn phòng. Đặt món và tra cứu đơn trực tuyến.'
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
  // API co the tra trung SKU khi phan trang/seed -> loai trung de khong lap the.
  const unique = useMemo(() => {
    const seen = new Set();
    return all.filter((p) => (seen.has(p.sku) ? false : (seen.add(p.sku), true)));
  }, [all]);
  const shown = useMemo(
    () => (cat ? unique.filter((p) => (p.is_combo ? 'combo' : p.category) === cat) : unique),
    [unique, cat]
  );
  // Mot the cho moi TEN mon (du lieu demo co nhieu SKU cung ten).
  const menu = useMemo(() => {
    const byName = new Map();
    for (const p of shown) {
      const k = String(p.name || p.sku).trim().toLowerCase();
      if (!byName.has(k)) byName.set(k, p);
    }
    return [...byName.values()];
  }, [shown]);
  const combo = useMemo(() => unique.find((p) => p.is_combo), [unique]);
  const comboPhoto = useMemo(() => (combo ? imageUrls(combo, 1)[0] : null), [combo]);
  const featured = useMemo(() => {
    const seenNames = new Set();
    return unique
      .filter((p) => p.stock !== 'out_of_stock')
      .filter((p) => {
        const k = String(p.name || p.sku).trim().toLowerCase();
        if (seenNames.has(k)) return false;
        seenNames.add(k);
        return true;
      })
      .slice(0, 8);
  }, [unique]);
  // Backend /api/public/promotions đã lọc is_active + ngày nghiệp vụ VN;
  // response chỉ gồm code/title/description/start_date/end_date — dùng thẳng,
  // không đọc trường trạng thái không tồn tại, không phán đoán lại ở frontend.
  const livePromos = Array.isArray(promos) ? promos : [];

  return (
    // DemoFb da boc `.cf-page` duy nhat; Home khong boc them de tranh gutter kep.
    <>
      {/* ---------------- HERO CHIẾN DỊCH ---------------- */}
      <section className="cafe-hero cf-bleed" aria-labelledby="hero-h">
        <div className="cafe-hero-in">
          <div className="cafe-hero-copy">
            <span className="cafe-eyebrow">BizOps Café · Thực đơn trực tuyến</span>
            <h1 id="hero-h" className="cafe-hero-h">
              Cà phê, trà &amp; bánh<br />
              <em>cho ngày làm việc.</em>
            </h1>
            <p className="cafe-hero-lead">
              Chọn món từ thực đơn, kiểm tra giỏ hàng và hoàn tất đặt món trực tuyến.
              Mọi giá trị đơn hàng được hệ thống xác thực lại trước khi thanh toán.
            </p>
            <div className="cafe-hero-cta">
              <a className="ui-btn btn-primary ui-btn-lg" href="#menu">Xem thực đơn</a>
              <Link className="ui-btn btn-ghost ui-btn-lg" to="/khuyen-mai">Ưu đãi</Link>
            </div>
          </div>
          <div className="cafe-hero-visual">
            <img
              className="cafe-hero-img"
              src={CAFE_HERO}
              alt="Không gian và đồ uống BizOps Café"
              loading="eager"
              fetchPriority="high"
              decoding="async"
            />
            {/* Banner chien dich: khong gan ten/gia cua mot SKU khong tuong ung. */}
            <div className="cafe-hero-caption">
              <span>BizOps Café · Đặt món trực tuyến</span>
              <Link to="/san-pham">Xem thực đơn →</Link>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- DẢI DANH MỤC (lien ket route that) ---------------- */}
      <nav className="cafe-cats cf-bleed" aria-label="Danh mục thực đơn">
        <span className="cafe-cats-label">Danh mục</span>
        <div className="cafe-cats-list" role="group" aria-label="Lọc theo danh mục">
          {MENU.map((m) => (
            <button
              key={m.value || 'all'}
              type="button"
              className={'cafe-cat' + (cat === m.value ? ' is-active' : '')}
              aria-pressed={cat === m.value}
              onClick={() => setCat(m.value)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <Link className="cafe-cats-all" to="/san-pham">Tất cả sản phẩm →</Link>
      </nav>

      {/* ---------------- MÓN NỔI BẬT: rail ngang ---------------- */}
      {featured.length > 0 ? (
        <section className="cafe-sec cafe-sec-tint cf-bleed" aria-labelledby="rail-h">
          <div className="cafe-sec-head">
            <div>
              <h2 id="rail-h" className="cafe-sec-h">Món nổi bật</h2>
              <p className="cafe-sec-sub">Gợi ý từ thực đơn hiện có.</p>
            </div>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/san-pham">Xem tất cả →</Link>
          </div>
          <ul className="cafe-rail">
            {featured.map((p, i) => (
              <li key={p.sku} className="cafe-rail-item">
                <Link to={`/san-pham/${p.slug}`} className="cafe-rail-media">
                  <ProductMedia p={p} ratio="card" priority={i < 2} />
                </Link>
                <div className="cafe-rail-body">
                  <h3><Link to={`/san-pham/${p.slug}`}>{p.name}</Link></h3>
                  <span className="cafe-rail-price">{fmtVND(p.price)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ---------------- COMBO: anh that cua chinh combo do ---------------- */}
      {combo && comboPhoto ? (
        <section className="cafe-feature cf-bleed" aria-labelledby="combo-h">
          <div className="cafe-feature-media">
            <img
              className="cafe-feature-img"
              src={comboPhoto}
              alt={combo.name}
              loading="lazy"
              decoding="async"
              onError={(e) => { e.currentTarget.style.display = 'none'; }}
            />
          </div>
          <div className="cafe-feature-copy">
            <span className="cafe-eyebrow" style={{ color: 'var(--cafe-300)' }}>Combo BizOps Café</span>
            <h2 id="combo-h">{combo.name}</h2>
            {combo.description ? <p>{combo.description}</p> : null}
            <div className="cafe-feature-price">{fmtVND(combo.price)}</div>
            <Link className="ui-btn btn-primary" to={`/san-pham/${combo.slug}`}>Xem chi tiết combo</Link>
          </div>
        </section>
      ) : null}

      {/* ---------------- THỰC ĐƠN (luoi rong, 5-6 cot man hinh lon) ---------------- */}
      <section id="menu" aria-labelledby="menu-h" className="cafe-sec">
        <div className="cafe-sec-head">
          <div>
            <h2 id="menu-h" className="cafe-sec-h">Thực đơn</h2>
            <p className="cafe-sec-sub">
              {all.length ? `${menu.length} món đang hiển thị` : 'Đang tải thực đơn…'}
            </p>
          </div>
          <Link className="ui-btn btn-ghost ui-btn-sm" to="/gio">
            Giỏ hàng{cartN ? ` (${cartN})` : ''} →
          </Link>
        </div>

        {err ? (
          <ErrorState title="Không tải được thực đơn" description={err} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : null}

        {!items && !err ? (
          <div className="commerce-grid">{Array.from({ length: 6 }, (_, i) => <SkeletonCard key={i} />)}</div>
        ) : null}

        {items && menu.length === 0 ? (
          <EmptyState
            icon="search"
            title="Chưa có món trong danh mục này"
            description="Thử danh mục khác hoặc xem tất cả."
            action={<button type="button" className="ui-btn btn-ghost" onClick={() => setCat('')}>Xem tất cả</button>}
          />
        ) : null}

        {menu.length > 0 ? (
          <div className="commerce-grid">
            {menu.map((p, i) => <ProductCard key={p.sku} p={p} toast={toast} priority={i < 2} />)}
          </div>
        ) : null}
      </section>

      {/* ---------------- ƯU ĐÃI ĐANG CHẠY (du lieu that) ---------------- */}
      {livePromos.length > 0 ? (
        <section aria-labelledby="promo-h" className="cafe-sec cafe-sec-tint cf-bleed">
          <div className="cafe-sec-head">
            <div>
              <h2 id="promo-h" className="cafe-sec-h">Ưu đãi đang chạy</h2>
              <p className="cafe-sec-sub">Mã áp dụng ở bước thanh toán, hệ thống kiểm tra lại điều kiện.</p>
            </div>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/khuyen-mai">Tất cả ưu đãi →</Link>
          </div>
          <ul className="cafe-promo-list">
            {livePromos.slice(0, 4).map((m) => (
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

      {/* ---------------- QUY TRÌNH ĐẶT MÓN ---------------- */}
      <section aria-labelledby="flow-h" className="cafe-sec">
        <div className="cafe-sec-head"><h2 id="flow-h" className="cafe-sec-h">Đặt món thế nào?</h2></div>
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

      {/* ---------------- TEABREAK ---------------- */}
      <section aria-labelledby="tb-h" className="cafe-teabreak cf-bleed">
        <div>
          <h2 id="tb-h">Teabreak cho văn phòng</h2>
          <p>Xem các gói dịch vụ teabreak và gửi yêu cầu tư vấn.</p>
        </div>
        <Link className="ui-btn btn-primary ui-btn-lg" to="/dich-vu">Xem dịch vụ →</Link>
      </section>
    </>
  );
}
