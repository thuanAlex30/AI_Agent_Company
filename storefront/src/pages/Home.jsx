// pages/Home.jsx — BizOps Café: trang chủ cửa hàng (thương mại).
//
// Cấu trúc theo hành trình mua hàng thật, mỗi section một hình thức riêng:
//   hero chiến dịch (full-bleed, chữ lớn + món đầu) -> dải danh mục
//   -> tuyến món nổi bật (rail ngang) -> combo (khối tối, ảnh trái)
//   -> ưu đãi (danh sách chữ, không phải card) -> thực đơn (lưới sản phẩm)
//   -> quy trình đặt món (số thứ tự) -> cam kết -> teabreak.
//
// MOI du lieu deu tu API that (/api/public/*) hoac store that:
// khong bia mon, bia gia, bia khuyen mai.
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
import { CAFE_HERO, CAFE_COMBO_FEATURE } from '../utils/cafePhotos.js';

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
  // Khong hien cung mot SKU hai lan: API co the tra trung khi phan trang/seed.
  const unique = useMemo(() => {
    const seen = new Set();
    return all.filter((p) => (seen.has(p.sku) ? false : (seen.add(p.sku), true)));
  }, [all]);
  const shown = useMemo(
    () => (cat ? unique.filter((p) => (p.is_combo ? 'combo' : p.category) === cat) : unique),
    [unique, cat]
  );
  // Luoi thuc don: mot the cho moi TEN mon. Du lieu demo seed nhieu SKU cung ten
  // (chi khac ma) -> neu khong gop, khach thay 49 the giong het nhau.
  // Khong gop thi cung khong the chon dung: the nao cung tro ve cung mot slug.
  const menu = useMemo(() => {
    const byName = new Map();
    for (const p of shown) {
      const k = String(p.name || p.sku).trim().toLowerCase();
      if (!byName.has(k)) byName.set(k, p);
    }
    return [...byName.values()];
  }, [shown]);
  const combo = unique.find((p) => p.is_combo);
  const heroProduct = unique[0];
  // Mon noi bat: con hang, va KHONG lap lai cung mot ten (du lieu demo co nhieu
  // SKU trung ten). Day la khu trung bay, khong phai danh muc day du.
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

  return (
    <div className="cafe cafe-scope">
      {/* ---------------- HERO CHIẾN DỊCH ---------------- */}
      <section className="cafe-hero-v2">
        <div className="cafe-hero-v2-inner">
          <div className="cafe-hero-v2-copy">
            <span className="cafe-eyebrow">BizOps Café · Thực đơn hằng ngày</span>
            <h1 className="cafe-hero-v2-h">
              Cà phê, trà &amp; bánh<br />
              <em>cho ngày làm việc.</em>
            </h1>
            <p className="cafe-hero-v2-lead">
              Đặt món giao tận văn phòng, hoặc đặt teabreak cho cả team. Giá hiển thị là giá web,
              hệ thống xác thực lại khi thanh toán.
            </p>
            <div className="cafe-hero-v2-cta">
              <a className="ui-btn btn-primary ui-btn-lg" href="#menu">Xem thực đơn</a>
              <Link className="ui-btn btn-ghost ui-btn-lg" to="/gio">
                Giỏ hàng{cartN ? ` (${cartN})` : ''}
              </Link>
            </div>
            <dl className="cafe-hero-v2-facts">
              <div><dt>Giao nội thành</dt><dd>1–2 ngày</dd></div>
              <div><dt>Mở cửa</dt><dd>8h–22h</dd></div>
              <div><dt>Hoá đơn VAT</dt><dd>Có</dd></div>
            </dl>
          </div>

          {/* Anh that cua mon dau tien; placeholder la mot tam giay co chu dich,
              khong ve ly/tach minh hoa. */}
          <div className="cafe-hero-v2-visual">
            <img
              className="cafe-hero-v2-img"
              src={CAFE_HERO}
              alt="Ly cà phê sữa BizOps Café"
              loading="eager"
              fetchPriority="high"
              decoding="async"
            />
            {heroProduct ? (
              <Link className="cafe-hero-v2-tag" to={`/san-pham/${heroProduct.slug}`}>
                <span className="cafe-hero-v2-tag-k">Món hôm nay</span>
                <span className="cafe-hero-v2-tag-n">{heroProduct.name}</span>
                <strong>{fmtVND(heroProduct.price)}</strong>
              </Link>
            ) : null}
          </div>
        </div>
      </section>

      {/* ---------------- DẢI DANH MỤC ---------------- */}
      <nav className="cafe-cats" aria-label="Danh mục thực đơn">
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
        <Link className="cafe-cats-all" to="/san-pham">Toàn bộ thực đơn →</Link>
      </nav>

      {/* ---------------- MÓN NỔI BẬT: rail ngang ---------------- */}
      {featured.length > 0 ? (
        <section className="cafe-rail-sec" aria-labelledby="rail-h">
          <header className="cafe-sec-head">
            <div>
              <h2 id="rail-h" className="cafe-sec-h">Món nổi bật</h2>
              <p className="cafe-sec-sub">Những món khách gọi nhiều trong thực đơn demo.</p>
            </div>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/san-pham">Xem tất cả →</Link>
          </header>
          <ul className="cafe-rail">
            {featured.map((p, i) => (
              <li key={p.sku} className="cafe-rail-item">
                <Link to={`/san-pham/${p.slug}`} className="cafe-rail-media">
                  <ProductMedia p={p} ratio="card" priority={i < 2} />
                </Link>
                <div className="cafe-rail-body">
                  <h3><Link to={`/san-pham/${p.slug}`}>{p.name}</Link></h3>
                  <span className="cafe-rail-price">{fmtVND(p.price)}</span>
                  {p.description ? <p>{p.description}</p> : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* ---------------- COMBO / ƯU ĐÃI NỔI BẬT ---------------- */}
      {combo ? (
        <section className="cafe-feature" aria-labelledby="combo-h">
          <div className="cafe-feature-media">
            <img className="cafe-feature-img" src={CAFE_COMBO_FEATURE} alt="Combo đồ uống và bánh BizOps Café" loading="lazy" decoding="async" />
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

      {/* ---------------- THỰC ĐƠN ---------------- */}
      <section id="menu" aria-labelledby="menu-h" className="cafe-menu">
        <header className="cafe-sec-head">
          <div>
            <h2 id="menu-h" className="cafe-sec-h">Thực đơn</h2>
            <p className="cafe-sec-sub">
              {all.length ? `${menu.length} món · giao tận văn phòng` : 'Đang tải thực đơn…'}
            </p>
          </div>
          <Link className="ui-btn btn-ghost ui-btn-sm" to="/gio">Giỏ hàng →</Link>
        </header>

        {err ? (
          <ErrorState title="Không tải được thực đơn" description={err} onRetry={() => setReloadKey((k) => k + 1)} />
        ) : null}

        {!items && !err ? (
          <div className="commerce-grid">{[1, 2, 3, 4].map((i) => <SkeletonCard key={i} />)}</div>
        ) : null}

        {items && menu.length === 0 ? (
          <EmptyState
            icon="search"
            title="Chưa có món trong danh mục này"
            description="Thử danh mục khác hoặc xem tất cả."
            action={<Button variant="ghost" onClick={() => setCat('')}>Xem tất cả</Button>}
          />
        ) : null}

        {menu.length > 0 ? (
          <div className="commerce-grid">
            {menu.map((p, i) => <ProductCard key={p.sku} p={p} toast={toast} priority={i < 2} />)}
          </div>
        ) : null}
      </section>

      {/* ---------------- ƯU ĐÃI (dữ liệu thật) ---------------- */}
      {promos.length > 0 ? (
        <section aria-labelledby="promo-h" className="cafe-promos">
          <header className="cafe-sec-head">
            <div>
              <h2 id="promo-h" className="cafe-sec-h">Ưu đãi đang chạy</h2>
              <p className="cafe-sec-sub">Mã áp dụng ở bước thanh toán, hệ thống kiểm tra lại điều kiện.</p>
            </div>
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

      {/* ---------------- QUY TRÌNH (đánh số, không phải thẻ) ---------------- */}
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

      {/* ---------------- CAM KẾT (văn bản, không phải 4 card) ---------------- */}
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
