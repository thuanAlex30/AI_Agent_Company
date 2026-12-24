import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getProductsBySkus, quoteCart, validateCoupon } from '../services/api.js';
import { fmtVND } from '../utils/format.js';
import { getCart, setQty, clearCart } from '../store/cart.js';
import QuantityInput from '../components/ui/QuantityInput.jsx';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import Badge from '../components/ui/Badge.jsx';
import Skeleton from '../components/ui/Skeleton.jsx';
import { ErrorState } from '../components/ui/States.jsx';
import ProductMedia from '../components/ProductMedia.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const COUPON_KEY = 'bizops-cart-coupon';

export default function Cart({ toast }) {
  const [tick, setTick] = useState(0);
  const [rows, setRows] = useState(null);
  const [loadErr, setLoadErr] = useState('');
  // Bao gia tu SERVER: khong tu tinh tong o frontend.
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState('');
  const [quoting, setQuoting] = useState(false);
  const [coupon, setCoupon] = useState(() => {
    try { return localStorage.getItem(COUPON_KEY) || ''; } catch { return ''; }
  });
  const [couponMsg, setCouponMsg] = useState(null);
  const [couponBusy, setCouponBusy] = useState(false);

  usePageMeta('Giỏ hàng', 'Xem lại sản phẩm đã chọn trước khi thanh toán.');

  useEffect(() => {
    const fn = () => setTick((t) => t + 1);
    window.addEventListener('bizops-cart', fn);
    return () => window.removeEventListener('bizops-cart', fn);
  }, []);

  // 1) Thong tin san pham (ten, ton kho, danh muc) de hien thi dong gio.
  useEffect(() => {
    let alive = true;
    setLoadErr('');
    (async () => {
      const cart = getCart();
      if (!cart.length) { if (alive) setRows([]); return; }
      try {
        const map = await getProductsBySkus(cart.map((i) => i.sku));
        const out = cart.map((it) => {
          const p = map.get(it.sku);
          if (!p) return { ...it, name: it.sku, price: 0, stock: 'out_of_stock', missing: true };
          return { ...it, name: p.name, price: p.price, stock: p.stock, slug: p.slug, is_combo: p.is_combo, category: p.category, unit: p.unit };
        });
        if (alive) setRows(out);
      } catch (e) {
        // Giu nguyen gio hang, bao loi ro rang + cho thu lai. Truoc day loi
        // mang bi hien thanh "Het hang" voi gia 0 (sai nghiep vu).
        if (!alive) return;
        setRows(null);
        setLoadErr((e && e.message) || 'Không tải được thông tin sản phẩm.');
      }
    })();
    return () => { alive = false; };
  }, [tick]);

  // `tick` la tin hieu "gio da doi" (su kien bizops-cart) nen no la phu thuoc
  // CO Y: getCart() doc localStorage, khong phai state cua React.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lines = useMemo(() => getCart().map((i) => ({ sku: i.sku, qty: Number(i.qty) })), [tick]);

  // 2) Bao gia: server la nguon su that cho don gia / giam gia / phi ship / tong.
  useEffect(() => {
    if (!lines.length) { setQuote(null); setQuoteErr(''); return undefined; }
    let alive = true;
    setQuoting(true);
    setQuoteErr('');
    const t = setTimeout(() => {
      quoteCart({ items: lines, ...(coupon.trim() ? { promo_code: coupon.trim() } : {}) })
        .then((q) => { if (alive) setQuote(q); })
        .catch((e) => { if (alive) { setQuote(null); setQuoteErr((e && e.message) || 'Không tính được tổng tiền.'); } })
        .finally(() => { if (alive) setQuoting(false); });
    }, 150);
    return () => { alive = false; clearTimeout(t); };
  }, [lines, coupon]);

  // Xoa co hoan tac (toast "Hoan tac" 5 giay)
  function removeRow(r) {
    const before = getCart();
    setQty(r.sku, 0);
    if (toast) {
      toast.push(`Đã xóa ${r.name}`, {
        tone: 'info',
        duration: 5000,
        action: {
          label: 'Hoàn tác',
          onClick: () => { before.forEach((i) => setQty(i.sku, i.qty)); },
        },
      });
    }
  }

  async function applyCoupon(e) {
    e.preventDefault();
    const code = coupon.trim();
    if (!code) { setCouponMsg(null); try { localStorage.removeItem(COUPON_KEY); } catch { /* ignore */ } return; }
    setCouponBusy(true);
    try {
      // Kiem tra qua server truoc khi luu: khong bao gio hien "da ap dung" khi chua xac nhan.
      const r = await validateCoupon({ items: lines, promo_code: code });
      if (r.applied) {
        setCouponMsg({ ok: true, text: `Đã áp dụng ${r.code || code}${r.discount ? ` · giảm ${fmtVND(r.discount)}` : ''}` });
        try { localStorage.setItem(COUPON_KEY, code); } catch { /* ignore */ }
      } else {
        setCouponMsg({ ok: false, text: r.reason || 'Mã không dùng được cho đơn này.' });
        try { localStorage.removeItem(COUPON_KEY); } catch { /* ignore */ }
      }
    } catch (ex) {
      setCouponMsg({ ok: false, text: (ex && ex.message) || 'Không kiểm tra được mã.' });
    } finally { setCouponBusy(false); }
  }

  function dropCoupon() {
    setCoupon('');
    setCouponMsg(null);
    try { localStorage.removeItem(COUPON_KEY); } catch { /* ignore */ }
  }

  // Mọi trạng thái (lỗi tải, đang tải, trống, có hàng) dùng chung một
  // hệ thống gutter — không trả về trần để mất padding ngang.
  if (loadErr) {
    return (
      <div className="cf-page cafe-scope">
        <ErrorState
          heading="Giỏ hàng"
          title="Không tải được thông tin sản phẩm"
          description={`${loadErr} Giỏ hàng của bạn vẫn được giữ nguyên.`}
          onRetry={() => setTick((t) => t + 1)}
        />
      </div>
    );
  }

  if (rows === null) {
    return (
      <div className="cf-page cafe-scope">
        <div className="skel-stack" aria-busy="true">
          <Skeleton h={24} w="40%" />
          <Skeleton h={56} style={{ marginTop: 12 }} />
          <Skeleton h={56} style={{ marginTop: 8 }} />
        </div>
      </div>
    );
  }

  if (!rows.length) {
    return (
      <div className="cf-page cafe-scope">
        <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / Giỏ hàng</nav>
        <div className="cart-empty">
          <span className="cart-empty-ico" aria-hidden="true"><Icon name="cart" size={30} /></span>
          <h1 className="cart-empty-h">Giỏ hàng đang trống</h1>
          <p className="cart-empty-p">Chưa có món nào. Ghé thực đơn để chọn cà phê, trà hoặc bánh cho ngày làm việc.</p>
          <div className="cart-empty-cta">
            <Link className="ui-btn btn-primary" to="/san-pham">Xem thực đơn</Link>
            <Link className="ui-btn btn-ghost" to="/khuyen-mai">Ưu đãi đang chạy</Link>
          </div>
        </div>
      </div>
    );
  }

  const hasOut = rows.some((r) => r.stock === 'out_of_stock');
  const count = rows.reduce((s, r) => s + Number(r.qty), 0);
  // Gia tung dong, tam tinh, giam gia, phi ship va tong: UU TIEN so cua server.
  // Chi khi server chua kip tra bao gia (dang tai / loi mang) moi hien so tam
  // tinh tu gia catalog va GHI RO la tam tinh o duoi.
  const quoteLine = new Map((quote?.lines || []).map((l) => [l.sku, l]));
  const subtotal = quote ? quote.subtotal : rows.reduce((s, r) => s + Number(r.price) * Number(r.qty), 0);
  const discount = quote ? Number(quote.discount || 0) : 0;
  const shipFee = quote && quote.shipping ? Number(quote.shipping.fee || 0) : null;
  const total = quote ? quote.total : subtotal;

  return (
    <div className="cf-page cafe-scope">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / Giỏ hàng</nav>
      <div className="cart-head">
        <h1 className="cart-head-h">Giỏ hàng</h1>
        <span className="cart-head-meta">{count} sản phẩm · {rows.length} món</span>
      </div>

      {hasOut ? (
        <div className="alert" role="alert">
          <Icon name="alert" size={18} /> Có sản phẩm vừa hết hàng — xóa khỏi giỏ trước khi thanh toán nhé.
        </div>
      ) : null}

      <div className="cart-layout">
        {/* ---------------- Danh sach ---------------- */}
        <div className="cart-panel">
          <div className="cart-panel-h">
            <h2>Sản phẩm trong giỏ</h2>
            <Button size="sm" variant="ghost" icon="trash" onClick={() => clearCart()}>Xóa giỏ</Button>
          </div>

          {rows.map((r) => (
            <div className="cart-line" key={r.sku}>
              <div className="cart-line-thumb">
                <ProductMedia p={r} ratio="thumb" />
              </div>
              <div className="cart-line-info">
                <Link className="cart-line-name" to={r.slug ? `/san-pham/${r.slug}` : '#'}>
                  {r.missing ? `${r.sku} (ngừng bán)` : r.name}
                </Link>
                <span className="cart-line-meta">
                  {r.missing ? 'Sản phẩm không còn trong hệ thống' : `${fmtVND(quoteLine.get(r.sku)?.unit_price ?? r.price)}${r.unit ? ` / ${r.unit}` : ''}`}
                </span>
                {r.stock === 'out_of_stock' ? <Badge tone="err">Hết hàng</Badge> : null}
              </div>
              <div className="cart-line-qty">
                <QuantityInput
                  value={Number(r.qty)}
                  min={0}
                  max={100}
                  label={`Số lượng ${r.name}`}
                  onChange={(v) => setQty(r.sku, v)}
                />
              </div>
              <div className="cart-line-sum">
                {fmtVND(quoteLine.get(r.sku)?.line_total ?? r.price * r.qty)}
              </div>
              <button type="button" className="icon-btn cart-line-del" aria-label={`Xóa ${r.name}`} onClick={() => removeRow(r)}>
                <Icon name="trash" size={18} />
              </button>
            </div>
          ))}

          <div style={{ padding: 'var(--s-3) var(--s-4)' }}>
            <Link className="ui-btn btn-ghost ui-btn-sm" to="/san-pham">← Tiếp tục mua sắm</Link>
          </div>
        </div>

        {/* ---------------- Summary ---------------- */}
        <aside className="cart-summary" aria-label="Tóm tắt đơn hàng">
          <h2>Tóm tắt đơn hàng</h2>

          <form className="cart-coupon" onSubmit={applyCoupon}>
            <input
              aria-label="Mã giảm giá"
              placeholder="Mã giảm giá"
              value={coupon}
              onChange={(e) => { setCoupon(e.target.value.toUpperCase()); setCouponMsg(null); }}
              maxLength={40}
            />
            {coupon ? (
              <Button type="button" size="sm" variant="ghost" onClick={dropCoupon} aria-label="Bỏ mã">Bỏ</Button>
            ) : null}
            <Button type="submit" size="sm" variant="subtle" loading={couponBusy}>Áp dụng</Button>
          </form>
          {couponMsg ? (
            <p style={{ margin: 0, fontSize: 'var(--fs-xs)', color: couponMsg.ok ? 'var(--ok)' : 'var(--err)' }} role="status">
              {couponMsg.text}
            </p>
          ) : null}

          <div className="cart-sum-row"><span>Tạm tính</span><span>{fmtVND(subtotal)}</span></div>
          {discount > 0 ? (
            <div className="cart-sum-row" style={{ color: 'var(--ok)' }}>
              <span>Giảm giá{quote?.promo?.code ? ` (${quote.promo.code})` : ''}</span>
              <span style={{ color: 'var(--ok)' }}>−{fmtVND(discount)}</span>
            </div>
          ) : null}
          <div className="cart-sum-row">
            <span>Phí giao hàng</span>
            <span>{shipFee === null ? 'Tính ở bước thanh toán' : (shipFee === 0 ? 'Miễn phí' : fmtVND(shipFee))}</span>
          </div>
          <div className="cart-sum-row is-total">
            <span>Tổng cộng</span>
            <span>{quoting ? '…' : fmtVND(total)}</span>
          </div>

          {quoteErr ? (
            <p style={{ margin: 0, fontSize: 'var(--fs-xs)', color: 'var(--err)' }} role="alert">
              {quoteErr} Đang hiển thị tạm tính.
            </p>
          ) : (
            <p className="cart-sum-note">
              Giá, khuyến mãi và tổng tiền do hệ thống xác thực lúc thanh toán.
            </p>
          )}

          <Link
            className={'ui-btn btn-primary ui-btn-lg' + (hasOut ? ' disabled' : '')}
            to="/thanh-toan"
            aria-disabled={hasOut}
            onClick={(e) => { if (hasOut) e.preventDefault(); }}
          >
            Tiến hành thanh toán →
          </Link>
        </aside>
      </div>

      {/* Tong tien co dinh o day tren mobile */}
      <div className="cart-sticky">
        <div className="cart-sticky-inner">
          <div><small>Tổng cộng</small><strong>{quoting ? '…' : fmtVND(total)}</strong></div>
          <Link
            className={'ui-btn btn-primary' + (hasOut ? ' disabled' : '')}
            to="/thanh-toan"
            aria-disabled={hasOut}
            onClick={(e) => { if (hasOut) e.preventDefault(); }}
          >
            Thanh toán →
          </Link>
        </div>
      </div>
    </div>
  );
}
