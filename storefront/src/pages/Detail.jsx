import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { getProduct, getProducts } from '../services/api.js';
import { fmtVND } from '../utils/format.js';
import { imageUrls } from '../utils/media.js';
import { addToCart, useCart } from '../store/cart.js';
import QuantityInput from '../components/ui/QuantityInput.jsx';
import PriceTag from '../components/ui/PriceTag.jsx';
import Badge from '../components/ui/Badge.jsx';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import Skeleton from '../components/ui/Skeleton.jsx';
import { ErrorState } from '../components/ui/States.jsx';
import ProductMedia from '../components/ProductMedia.jsx';
import ProductCard, {badgeLabel} from '../components/ProductCard.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import useStickyCta from '../hooks/useStickyCta.js';

const CAT_LABEL = { cafe: 'Cà phê', tra: 'Trà', banh: 'Bánh' };

export default function Detail({ toast }) {
  const { slug } = useParams();
  return <Product key={slug} slug={slug} toast={toast}/>;
}
function Product({slug,toast}) {
  const navigate = useNavigate();
  const cart = useCart();
  const [p, setP] = useState(null);
  const [err, setErr] = useState('');
  const [qty, setQty] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [related, setRelated] = useState([]);
  // Anh dang chon trong gallery (index trong danh sach anh that cua san pham).
  const [imgIdx, setImgIdx] = useState(0);
  const [failed, setFailed] = useState([]);

  // Trang co sticky CTA (mobile) -> danh dau <html> de CSS day noi + nang FAB len
  // tranh CHONG CHAP nut chat voi CTA (WCAG 2.2 target-size).
  const {target, bar, visible} = useStickyCta(Boolean(p && p.stock !== 'out_of_stock'));

  usePageMeta(p ? p.name : 'Chi tiết sản phẩm', p ? (p.description || '').slice(0, 160) : '', {noIndex: err === 'missing'});

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    getProduct(slug, {signal, cache: reloadKey === 0}).then(value => {
      if (!value?.sku || !value.name || value.price == null) throw new Error('Invalid product');
      if (!signal.aborted) setP(value);
    }).catch(e => {
      if (!signal.aborted) setErr(e.status === 404 || e.code === 'NOT_FOUND' ? 'missing' : 'network');
    });
    return () => controller.abort();
  }, [slug, reloadKey]);

  // San pham tuong tu: lay tu catalog THAT (cung danh muc truoc), khong bia du lieu.
  useEffect(() => {
    if (!p) return undefined;
    let alive = true;
    getProducts('limit=50')
      .then((d) => {
        if (!alive) return;
        const others = (d.items || []).filter((x) => x.sku !== p.sku);
        const same = others.filter((x) => (x.is_combo ? 'combo' : x.category) === (p.is_combo ? 'combo' : p.category));
        const sameSku = new Set(same.map((x) => x.sku));
        const rest = others.filter((x) => !sameSku.has(x.sku));
        setRelated([...same, ...rest].slice(0, 4));
      })
      .catch(() => { /* goi y la phu: loi khong duoc lam hong trang chi tiet */ });
    return () => { alive = false; };
  }, [p]);

  if (err) {
    return (
      <div className="cf-page cafe-scope">
        <ErrorState
          heading="Chi tiết sản phẩm"
          title={err === "missing" ? "Không thấy sản phẩm này" : "Không tải được sản phẩm"}
          description={err === "missing" ? "Món đã ngừng bán hoặc đường dẫn không đúng." : "Kiểm tra kết nối rồi thử lại."}
          onRetry={err !== 'missing' ? () => {setErr(''); setReloadKey(k => k + 1);} : undefined}
        />
        <Link className="ui-btn btn-ghost" to="/san-pham">Về thực đơn</Link>
      </div>
    );
  }
  if (!p) {
    return (
      <div className="cf-page cafe-scope">
        <div className="pdp" aria-busy="true">
          <p role="status" className="sr-only">Đang tải chi tiết món…</p>
          <Skeleton h={320} r={14} />
          <div>
            <Skeleton h={32} w="70%" />
            <Skeleton h={20} w="35%" style={{ marginTop: 12 }} />
            <Skeleton h={90} style={{ marginTop: 12 }} />
          </div>
        </div>
      </div>
    );
  }

  const out = p.stock === 'out_of_stock';
  const catLabel = p.is_combo ? 'Combo' : (CAT_LABEL[p.category] || 'Sản phẩm');
  const gallery = imageUrls(p).filter(url => !failed.includes(url));
  const hasGallery = gallery.length > 1;
  const max = p.max_quantity ?? 100;
  const remaining = Math.max(0,max - (cart.find(i => i.sku === p.sku)?.qty || 0));
  const count = Math.min(qty, Math.max(1, remaining));
  function add(immediate = false) {
    if (out) return;
    if (!remaining) return toast.error('Món này chỉ còn tối đa ' + max + ' sản phẩm.');
    if (!addToCart(p.sku, count)) return toast.error('Giỏ đã đủ 20 món khác nhau.');
    if (immediate === true) navigate('/thanh-toan');
    else toast.success('Đã thêm ' + count + ' × ' + p.name);
  }

  return (
    <div className="cf-page cafe-scope">
      <nav className="crumb" aria-label="Đường dẫn">
        <Link to="/demo-fb">BizOps Café</Link> / <Link to="/san-pham">Thực đơn</Link> /{' '}
        <Link to={`/san-pham?category=${p.is_combo ? 'combo' : (p.category || '')}`}>{catLabel}</Link> / <span>{p.name}</span>
      </nav>

      <div className="pdp">
        {/* --- Gallery: chi hien anh THAT co trong du lieu (images_json).
            Khong tu ve them "anh phu" gia de lap cho day gallery. --- */}
        <div className="pdp-media">
          <ProductMedia p={p} urls={gallery} ratio="hero" priority index={hasGallery ? imgIdx : 0}
            onFailure={url => {setFailed(prev => prev.includes(url) ? prev : [...prev,url]); setImgIdx(0);}}/>
          {hasGallery ? (
            <div className="pdp-thumbs" role="group" aria-label="Ảnh sản phẩm">
              {gallery.map((src, i) => (
                <button
                  key={src}
                  type="button"
                  className={'pdp-thumb' + (i === imgIdx ? ' is-active' : '')}
                  aria-pressed={i === imgIdx}
                  aria-label={`Xem ảnh ${i + 1}`}
                  onClick={() => setImgIdx(i)}
                >
                  <ProductMedia p={p} urls={[src]} ratio="thumb" onFailure={url => setFailed(prev => prev.includes(url) ? prev : [...prev,url])}/>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {/* --- Thong tin --- */}
        <div className="pdp-info">
          <div className="pdp-badges">
            <Badge tone={out ? 'neutral' : 'ok'}>{out ? 'Hết hàng' : 'Còn hàng'}</Badge>
            {badgeLabel(p.badge) ? <Badge tone="neutral">{badgeLabel(p.badge)}</Badge> : null}
            {p.is_combo ? <Badge tone="sale">Combo</Badge> : null}
          </div>

          <h1 className="pdp-title">{p.name}</h1>

          <div className="pdp-price">
            <PriceTag price={p.price} originalPrice={p.original_price} size="lg" />
            <span className="pdp-unit">{p.unit ? `/${p.unit}` : ''}</span>
          </div>
          <div ref={target}>
            {!out && <p className="pdp-price-note">{remaining ? `Tạm tính ${count} món · ${fmtVND(count * p.price)}` : 'Đã đạt giới hạn của món này.'}</p>}
            <div className="pdp-buy">
              <QuantityInput value={count} max={Math.max(1,remaining)} onChange={setQty} disabled={out || !remaining}/>
              <Button disabled={out || !remaining} icon="cart" onClick={add}>{out ? 'Hết hàng' : !remaining ? 'Đã đạt giới hạn' : 'Thêm vào giỏ'}</Button>
              {!out && <Button variant="ghost" disabled={!remaining} onClick={() => add(true)}>Mua ngay</Button>}
            </div>
          </div>
          {p.description ? <p className="pdp-desc">{p.description}</p> : null}

          {Array.isArray(p.combo_items) && p.combo_items.length > 0 ? (
            <div className="pdp-combo">
              <strong>Combo gồm</strong>
              <ul>
                {p.combo_items.map((c) => (
                  <li key={c.child_sku}>
                    <span>{c.name || c.child_sku}</span>
                    <span>× {c.qty}</span>
                  </li>
                ))}
              </ul>

            </div>
          ) : null}

          {/* Thuoc tinh that tu API */}
          <dl className="pdp-specs">
            <div><dt>Mã sản phẩm</dt><dd className="mono">{p.sku}</dd></div>
            <div><dt>Danh mục</dt><dd>{catLabel}</dd></div>
            {p.unit ? <div><dt>Đơn vị</dt><dd>{p.unit}</dd></div> : null}
            <div><dt>Tình trạng</dt><dd>{out ? 'Tạm hết hàng' : 'Sẵn sàng giao'}</dd></div>
          </dl>

          <ul className="pdp-perks">

            <li><Icon name="cart" size={16} /> Giữ mã đơn để tra cứu trạng thái bất cứ lúc nào</li>
          </ul>
        </div>
      </div>

      {/* --- San pham tuong tu (du lieu that) --- */}
      {related.length > 0 ? (
        <section aria-labelledby="pdp-related" className="pdp-related">
          <div className="sechd">
            <h2 id="pdp-related">Có thể bạn cũng thích</h2>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/san-pham">Xem tất cả →</Link>
          </div>
          <div className="commerce-grid">
            {related.map((x) => <ProductCard key={x.sku} p={x} toast={toast} heading="h3" />)}
          </div>
        </section>
      ) : null}

      {/* Nut "Them vao gio" dinh day man hinh tren mobile */}
      {visible && <div ref={bar} className="sticky-cta">
        <div className="sticky-cta-inner">
          <div className="sticky-cta-price"><strong>{count} × {fmtVND(p.price)}</strong></div>
          <Button full disabled={out || !remaining} icon="cart" onClick={add}>
            {out ? 'Hết hàng' : !remaining ? 'Đã đạt giới hạn' : 'Thêm vào giỏ'}
          </Button>
        </div>
      </div>}
    </div>
  );
}
