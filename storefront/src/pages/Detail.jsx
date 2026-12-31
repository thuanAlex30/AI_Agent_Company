import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { getProduct, getProducts } from '../services/api.js';
import { fmtVND, lineAmount } from '../utils/format.js';
import { imageUrls } from '../utils/media.js';
import { addToCart, getCart, getCartGeneration, useCart, MAX_LINES, MAX_QTY } from '../store/cart.js';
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
import { CAFE_CATS } from '../components/CafeHeader.jsx';

const CAT_LABEL = Object.fromEntries(CAFE_CATS.map(({ key, label }) => [key, label]));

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
  const [selectedImage, setSelectedImage] = useState(null);
  const [failed, setFailed] = useState([]);

  // Trang co sticky CTA (mobile) -> danh dau <html> de CSS day noi + nang FAB len
  // tranh CHONG CHAP nut chat voi CTA (WCAG 2.2 target-size).
  const max = Math.min(p?.max_quantity ?? MAX_QTY, MAX_QTY);
  const available = Boolean(p && p.stock !== 'out_of_stock' && max >= 1);
  const remaining = p ? Math.max(0,max - (cart.find(i => i.sku === p.sku)?.qty || 0)) : 0;
  const {target, bar, visible} = useStickyCta(available && remaining > 0);

  usePageMeta(p ? p.name : 'Chi tiết sản phẩm', p ? (p.description || '').slice(0, 160) : '', {noIndex: err === 'missing'});

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    getProduct(slug, {signal, cache: reloadKey === 0}).then(value => {
      if (!signal.aborted) setP(value);
    }).catch(e => {
      if (!signal.aborted) setErr(e.status === 404 || e.code === 'NOT_FOUND' ? 'missing' : 'network');
    });
    return () => controller.abort();
  }, [slug, reloadKey]);

  // San pham tuong tu: lay tu catalog THAT (cung danh muc truoc), khong bia du lieu.
  useEffect(() => {
    if (!p) return undefined;
    const controller = new AbortController();
    getProducts('limit=50', {signal: controller.signal})
      .then((d) => {
        if (controller.signal.aborted) return;
        const others = (d.items || []).filter((x) => x.sku !== p.sku);
        const same = others.filter((x) => (x.is_combo ? 'combo' : x.category) === (p.is_combo ? 'combo' : p.category));
        const sameSku = new Set(same.map((x) => x.sku));
        const rest = others.filter((x) => !sameSku.has(x.sku));
        setRelated([...same, ...rest].slice(0, 4));
      })
      .catch(() => { /* goi y la phu: loi khong duoc lam hong trang chi tiet */ });
    return () => controller.abort();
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

  const out = !available;
  const catLabel = p.is_combo ? 'Combo' : (CAT_LABEL[p.category] || 'Sản phẩm');
  const gallery = imageUrls(p).filter(url => !failed.includes(url));
  const imageIndex = Math.max(0,gallery.indexOf(selectedImage));
  const count = Math.min(qty, Math.max(1, remaining));
  const estimate = fmtVND(lineAmount(p.price, count));
  async function add(immediate = false) {
    if (out) return;
    const generation = getCartGeneration();
    const added = await addToCart(p.sku, count, undefined, max);
    if (generation !== getCartGeneration()) return;
    if (!added) {
      const inCart = getCart().find(i => i.sku === p.sku)?.qty || 0;
      if (inCart + count > max) return toast.error('Mỗi đơn có thể chọn tối đa ' + max + ' phần của món này.');
      return toast.error(`Giỏ đã đủ ${MAX_LINES} món khác nhau.`);
    }
    if (immediate === true) navigate('/thanh-toan');
    else toast.success('Đã thêm ' + count + ' × ' + p.name);
  }
  function markImageFailed(url) {
    setFailed(prev => prev.includes(url) ? prev : [...prev,url]);
  }

  return (
    <div className="cf-page cafe-scope cafe-detail-page">
      <nav className="crumb" aria-label="Đường dẫn">
        <Link to="/">BizOps Café</Link> / <Link to="/san-pham">Thực đơn</Link> /{' '}
        {(p.is_combo || CAT_LABEL[p.category]) && <><Link to={`/san-pham?category=${p.is_combo ? 'combo' : p.category}`}>{catLabel}</Link> / </>}
        <span aria-current="page">{p.name}</span>
      </nav>

      <div className="pdp">
        {/* --- Gallery: chi hien anh THAT co trong du lieu (images_json).
            Khong tu ve them "anh phu" gia de lap cho day gallery. --- */}
        <div className="pdp-media">
          <ProductMedia p={p} urls={gallery} ratio="hero" priority index={imageIndex} onFailure={markImageFailed}/>
          {gallery.length > 1 ? (
            <div className="pdp-thumbs" role="group" aria-label="Ảnh sản phẩm">
              {gallery.map((src, i) => (
                <button
                  key={src}
                  type="button"
                  className={'pdp-thumb' + (i === imageIndex ? ' is-active' : '')}
                  aria-pressed={i === imageIndex}
                  aria-label={`Xem ảnh ${i + 1}`}
                  onClick={() => setSelectedImage(src)}
                  onKeyDown={e => {
                    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
                    e.preventDefault();
                    const next = e.key === 'Home' ? 0 : e.key === 'End' ? gallery.length - 1 :
                      (i + (e.key === 'ArrowRight' ? 1 : -1) + gallery.length) % gallery.length;
                    setSelectedImage(gallery[next]);
                    e.currentTarget.parentElement.children[next]?.focus();
                  }}
                >
                  <ProductMedia p={p} urls={[src]} ratio="thumb" onFailure={markImageFailed} decorative/>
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
          {p.description && <p className="pdp-desc">{p.description}</p>}
          <div className="pdp-price">
            <PriceTag price={p.price} originalPrice={p.original_price} size="lg" />
            {p.unit && <span className="pdp-unit">/ {p.unit}</span>}
          </div>
          <div ref={target} className="pdp-purchase">
            {!out && <p className="pdp-price-note" role="status">{remaining ? `Tạm tính ${count} món · ${estimate}` : 'Đã đạt giới hạn của món này.'}</p>}
            <div className="pdp-buy">
              {!out && <QuantityInput value={count} max={Math.max(1,remaining)} onChange={setQty} disabled={!remaining}/>}
              <Button disabled={out || !remaining} icon="cart" onClick={add}>{out ? 'Hết hàng' : !remaining ? 'Đã đạt giới hạn' : 'Thêm vào giỏ'}</Button>
              {!out && <Button variant="ghost" disabled={!remaining} onClick={() => add(true)}>Mua ngay</Button>}
            </div>
          </div>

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
          </dl>
        </div>
      </div>

      {/* --- San pham tuong tu (du lieu that) --- */}
      {related.length > 0 ? (
        <section aria-labelledby="pdp-related" className="pdp-related">
          <div className="sechd">
            <h2 id="pdp-related">Có thể bạn cũng thích</h2>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/san-pham">Xem thực đơn <Icon name="arrowRight" size={15}/></Link>
          </div>
          <div className="commerce-grid">
            {related.map((x) => <ProductCard key={x.sku} p={x} toast={toast} heading="h3" />)}
          </div>
        </section>
      ) : null}

      {/* Nut "Them vao gio" dinh day man hinh tren mobile */}
      {visible && <div ref={bar} className="sticky-cta">
        <div className="sticky-cta-inner">
          <div className="sticky-cta-price"><small>Tạm tính · {count} món</small><strong>{estimate}</strong></div>
          <Button icon="cart" onClick={add}>Thêm vào giỏ</Button>
        </div>
      </div>}
    </div>
  );
}
