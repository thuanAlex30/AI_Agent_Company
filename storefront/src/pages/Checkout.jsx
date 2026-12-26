import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getShippingMethods } from '../services/api.js';
import { fmtVND, normalizePhoneVN, isPhoneVN, friendlyOrderError, DELIVERY_TYPE_VN } from '../utils/format.js';
import { getCart, getCoupon, clearCart } from '../store/cart.js';
import {checkout, pendingOrder} from '../services/checkout.js';
import { useAuth } from '../store/auth.js';
import Stepper from '../components/ui/Stepper.jsx';
import Button from '../components/ui/Button.jsx';
import Field, { Input, Select, Textarea } from '../components/ui/Field.jsx';
import Icon from '../components/ui/Icon.jsx';
import { Skeleton } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import {useBasket} from '../hooks/useBasket.js';
import {Totals} from '../components/Basket.jsx';
import ProductMedia from '../components/ProductMedia.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STEPS = [
  { key: 'info', label: 'Thông tin' },
  { key: 'delivery', label: 'Thanh toán' },
  { key: 'confirm', label: 'Xác nhận' },
];

const PAY_METHODS = [
  { value: 'bank', label: 'Chuyển khoản / VietQR', desc: 'Quét mã chuyển khoản, cửa hàng ghi nhận khi nhận được tiền' },
  { value: 'cash', label: 'Thanh toán khi nhận hàng (COD)', desc: 'Đơn vị giao hàng thu tiền mặt' },
  { value: 'ewallet', label: 'Ví điện tử', desc: 'Nhân viên hỗ trợ hướng dẫn qua chat' },
];

export default function Checkout(props) {
  const auth = useAuth();
  return <CheckoutForm key={auth.account?.id ?? auth.status} {...props}/>;
}

function CheckoutForm({ toast }) {
  const nav = useNavigate();
  const auth = useAuth();
  const form = useRef(null);
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ name: auth.account?.name || '', phone: auth.account?.phone || '', email: auth.account?.email || '', address: '', note: '', pay_method: 'bank', delivery_type: 'delivery' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [submitErr, setSubmitErr] = useState('');
  // --- Gia tri do SERVER tinh (khong tu cong tru o client) ---
  const [shipMethods, setShipMethods] = useState([]);
  const [shippingMethod, setShippingMethod] = useState('');
  const [shipAttempt, retryShipping] = useState(0);
  const [shipState, setShipState] = useState('loading');
  const [addresses, setAddresses] = useState([]);

  const account = auth.account?.id ?? null;
  const [pending, setPending] = useState(() => pendingOrder(account));
  const [previousTotal, setPreviousTotal] = useState(null);
  const mounted = useRef(false);
  useEffect(()=>{ mounted.current = true; return ()=>{ mounted.current = false; }; },[]);
  const submitLock = useRef(false);

  usePageMeta('Thanh toán', 'Xác nhận thông tin nhận hàng, phương thức thanh toán và đặt đơn.');

  // Phuong thuc giao hang lay tu DB (quan tri cau hinh), khong hardcode o FE.
  useEffect(() => {
    let alive = true;
    getShippingMethods()
      .then((items) => {
        if (!alive) return;
        const available = items.filter(m => m.code && m.code !== 'pickup');
        setShipMethods(available);
        setShippingMethod(available[0]?.code || '');
        setShipState(available.length ? 'ready' : 'empty');
      })
      .catch(() => { if (alive) setShipState('error'); });
    return () => { alive = false; };
  }, [shipAttempt]);

  // Khach da dang nhap: dien san ho so + dia chi da luu (van sua duoc).
  useEffect(() => {
    let live = true;
    if (auth.status !== 'authed' || !auth.account) return;
    import('../services/customer.js').then(({ customerApi }) => customerApi.addresses())
      .then(d => { if (live) setAddresses(d.items || []); }).catch(() => {});
    return () => {live = false;};
  }, [auth.status, auth.account]);

  const pickup = f.delivery_type === 'pickup';
  const basket = useBasket(f.delivery_type, shippingMethod, pickup || shipState === 'ready');
  const {rows, quote, items, code, valid, loading, error} = basket;
  const canSubmit = valid && quote?.complete && quote?.quote_id && (pickup || (quote?.shipping?.code === shippingMethod && quote?.shipping?.fee != null));
  const [expanded, setExpanded] = useState(false);
  const lastStep = useRef(0);
  useLayoutEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    const heading = form.current?.querySelector('h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'start', behavior:'instant'});
  }, [step]);
  useLayoutEffect(() => {
    const invalid = form.current?.querySelector('[aria-invalid="true"]');
    if (invalid) {
      invalid.focus({preventScroll:true});
      invalid.scrollIntoView({block:'center', behavior:'instant'});
    }
  }, [errs]);

  function validateStep(s) {
    const e = {};
    if (s === 0) {
      if (!['delivery', 'pickup'].includes(f.delivery_type)) e.delivery_type = 'Chọn giao hàng hoặc nhận tại cửa hàng';
      if (!f.name.trim()) e.name = 'Nhập họ tên';
      const ph = normalizePhoneVN(f.phone);
      if (!f.phone.trim() && !f.email.trim()) e.phone = 'Cần SĐT VN hoặc email';
      else if (f.phone.trim() && !isPhoneVN(ph)) e.phone = 'SĐT chưa đúng. Ví dụ: 0901234567';
      if (f.email.trim() && !EMAIL_RE.test(f.email.trim())) e.email = 'Email chưa đúng';
      if (f.delivery_type === 'delivery' && f.address.trim().length < 10) e.address = 'Nhập địa chỉ giao hàng đầy đủ (số nhà, đường, quận/huyện)';
    }
    if (s === 1) {
      if (!['cash', 'bank', 'ewallet'].includes(f.pay_method)) e.pay_method = 'Chọn phương thức thanh toán';
    }
    setErrs(e);
    return Object.keys(e).length === 0;
  }

  function next() {
    if (!pickup && shipState !== 'ready') return;
    if (!validateStep(step)) return;
    setStep((s) => Math.min(2, s + 1));
  }

  async function submit(ev) {
    ev.preventDefault();
    if (submitLock.current) return;            // chong bam dup
    // Chua xac minh duoc du lieu san pham (loi mang) => KHONG cho dat hang.
    if (step !== 2) return next();
    if (items !== getCart() || code !== getCoupon() || loading || error) {
      toast && toast.error('Chưa tải được thông tin sản phẩm — thử lại trước khi đặt');
      return;
    }
    if (!rows || !rows.length) { toast && toast.info('Giỏ hàng trống'); return; }
    if (rows.some((r) => r.missing || r.stock === 'out_of_stock')) {
      toast && toast.error('Có sản phẩm hết hàng hoặc ngừng bán — quay lại giỏ');
      return;
    }
    // Bao gia chua dong bo (dang tinh / loi / doi tham so) => KHONG dat don:
    // tong tien hien thi co the khac tong server se tinh.
    if (!canSubmit) {
      toast && toast.error(basket.message || 'Đang cập nhật giá — thử lại sau vài giây');
      return;
    }
    if (!validateStep(0)) { setStep(0); return; }
    if (!validateStep(1)) { setStep(1); return; }

    const payload = {
      expected_account: account, quote_id: quote.quote_id,
      ...f,
      name: f.name.trim(),
      phone: normalizePhoneVN(f.phone),
      email: f.email.trim().toLowerCase(),
      items,
      address: pickup ? '' : f.address.trim(),
      promo_code: code || undefined,
      // Nhan tai cua hang: khong gui phuong thuc giao (server luon tinh phi = 0).
      shipping_method: f.delivery_type === 'pickup' ? undefined : (shippingMethod || undefined),
    };
    await finish(payload);
  }

  async function finish(payload) {
    if (!payload && submitLock.current) return;
    submitLock.current = true;
    setBusy(true);
    setSubmitErr('');
    try {
      const d = await checkout(account,payload,()=>JSON.stringify([getCart(),getCoupon()]));
      if (!mounted.current) return;
      setPending(false);
      if (d.closed) {
        d.acknowledge();
        basket.retry();
        toast?.info('Lần đặt trước chưa tạo đơn. Hãy kiểm tra lại trước khi đặt.');
        return;
      }
      if (d.unchanged && items === getCart() && code === getCoupon()) clearCart();
      d.acknowledge();
      nav('/xac-nhan?code=' + encodeURIComponent(d.code), {replace:true});
    } catch (ex) {
      if (!mounted.current) return;
      setPending(pendingOrder(account));
      if (ex.code === 'QUOTE_CHANGED') {
        setPreviousTotal(quote.total);
        basket.retry();
        setSubmitErr('Báo giá đã thay đổi. Hãy kiểm tra và xác nhận lại.');
      } else {
        const message = ['OTHER_TAB','CART_CHANGED'].includes(ex.code) ? ex.message
          : ex.name === 'SecurityError' || ex.name === 'QuotaExceededError'
            ? 'Không lưu được phiên đặt hàng. Hãy kiểm tra quyền lưu trữ của trình duyệt.'
            : friendlyOrderError(ex);
        setSubmitErr(message);
        toast?.error(message);
      }
    } finally {
      submitLock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  if (pending && auth.status !== 'unknown') return (
    <section className="cf-page cafe-scope" aria-live="polite">
      <h1>Kiểm tra lần đặt hàng trước</h1>
      <p>Chưa xác định được kết quả. Kiểm tra để tìm đơn đã tạo trước khi đặt tiếp.</p>
      {submitErr && <p role="alert">{submitErr}</p>}
      <Button loading={busy} disabled={busy} onClick={()=>finish(null)}>Kiểm tra đơn hàng</Button>
      <Link to="/gio" className="ui-btn btn-ghost">Về giỏ hàng</Link>
    </section>
  );
  if (loading) {
    return (
      <div className="cf-page cafe-scope">
        <div className="skel-stack" aria-busy="true">
          <Skeleton h={28} w="35%" />
          <Skeleton h={220} style={{ marginTop: 16 }} />
        </div>
      </div>
    );
  }

  if (error) {
    // Khong phai "san pham khong ton tai" — catalog khong truy cap duoc.
    // Gio hang KHONG bi xoa; nguoi dung co the thu lai.
    return (
      <div className="cf-page cafe-scope">
        <ErrorState
          heading="Thanh toán"
          title="Không tải được thông tin sản phẩm"
          description="Giỏ hàng của bạn vẫn được giữ nguyên."
          onRetry={basket.retry}
        />
      </div>
    );
  }

  if (!rows.length) {
    return (
      <div className="cf-page cafe-scope">
        <EmptyState
          icon="cart"
          heading="Thanh toán"
          title="Giỏ trống"
          description="Thêm sản phẩm vào giỏ trước khi thanh toán."
          action={<Link className="ui-btn btn-primary" to="/san-pham">Xem sản phẩm</Link>}
        />
      </div>
    );
  }

  const hasOut = rows.some((r) => r.missing || r.stock === 'out_of_stock');

  return (
    <div className="cf-page cafe-scope">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / <Link to="/gio">Giỏ</Link> / Thanh toán</nav>
      <header className="shop-page-head">
        <h1 className="cart-head-h">Thanh toán</h1>
        <p>Chọn cách nhận món, thanh toán và kiểm tra đơn trước khi đặt.</p>
      </header>

      <Stepper steps={STEPS} current={step} />

      <div className="checkout-layout">
        <form ref={form} className="ck-form" onSubmit={submit} noValidate>
          {step === 0 ? (
            <>
              {/* heading-order (WCAG): h1 -> h2 (khong nhay cap). CSS giong h3 cu. */}
              <div className="ck-block">
              <h2 className="ck-h">Thông tin liên hệ</h2>
              <Field label="Họ tên" required error={errs.name}>
                <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoComplete="name" />
              </Field>
              <Field label="Số điện thoại" error={errs.phone} hint="Nhập số điện thoại Việt Nam hoặc email">
                <Input type="tel" maxLength={20} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="09xxxxxxxx" inputMode="tel" autoComplete="tel" />
              </Field>
              <Field label="Email" error={errs.email} hint="Không bắt buộc nếu đã có SĐT">
                <Input type="email" maxLength={160} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} inputMode="email" autoComplete="email" />
              </Field>
              </div>

              <div className="ck-block">
              <h2 className="ck-h">Nhận hàng</h2>
              <Field label="Hình thức nhận hàng" required error={errs.delivery_type}>
                <div className="pay-methods" role="radiogroup" aria-label="Hình thức nhận hàng">
                  {[{value:'delivery',label:'Giao hàng',desc:'Giao tận nơi theo địa chỉ bên dưới'},{value:'pickup',label:'Nhận tại cửa hàng',desc:'Nhận trực tiếp tại quán'}].map(m=>(
                    <label key={m.value} className={'pay-method'+(f.delivery_type===m.value?' is-active':'')}>
                      <input type="radio" name="delivery_type" value={m.value} checked={f.delivery_type===m.value} onChange={e=>setF({...f,delivery_type:e.target.value})} />
                      <span><strong>{m.label}</strong><small style={{display:'block',color:'var(--ink-400)'}}>{m.desc}</small></span>
                    </label>))}
                </div>
              </Field>
              {f.delivery_type==='delivery' ? (
              <>
                {addresses.length ? (
                  <Field label="Chọn địa chỉ đã lưu">
                    <Select
                      value=""
                      onChange={(e) => {
                        const a = addresses.find((x) => String(x.id) === e.target.value);
                        if (!a) return;
                        setF({
                          ...f,
                          address: [a.address, a.ward, a.district, a.city].filter(Boolean).join(', '),
                          name: a.recipient_name || f.name,
                          phone: a.phone || f.phone,
                        });
                      }}
                    >
                      <option value="">— Nhập địa chỉ mới bên dưới —</option>
                      {addresses.map((a) => (
                        <option key={a.id} value={a.id}>
                          {(a.label ? a.label + ': ' : '') + [a.address, a.ward, a.district, a.city].filter(Boolean).join(', ')}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : null}
              <Field label="Địa chỉ giao" required error={errs.address} hint="Số nhà, đường, quận/huyện">
                <Textarea rows={2} maxLength={300} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="số nhà, đường, quận/huyện" autoComplete="street-address" />
              </Field>
              {shipState !== 'ready' ?
                <div role="status">{shipState === 'loading' ? 'Đang tải hình thức giao…' : <>
                  {shipState === 'empty' ? 'Chưa có hình thức giao hàng. Bạn có thể nhận tại quán.' : 'Không tải được hình thức giao.'}
                  <button type="button" className="ui-btn btn-ghost" onClick={() => {setShipState('loading'); retryShipping(n => n + 1);}}>Thử lại</button>
                </>}</div> :
              <Field label="Phương thức giao">
                <Select value={shippingMethod} onChange={(e) => setShippingMethod(e.target.value)}>
                  {shipMethods.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.name}{Number(m.fee) ? ' · ' + fmtVND(m.fee) : ''}{m.free_over ? ' (miễn phí từ ' + fmtVND(m.free_over) + ')' : ''}{m.eta_text ? ' · ' + m.eta_text : ''}
                    </option>
                  ))}
                </Select>
              </Field>}
              </>) : null}
              <Field label="Ghi chú">
                <Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="ít đá, giao giờ hành chính…" maxLength={500} rows={3} />
              </Field>
              </div>

              <div className="ck-actions">
                <Button type="button" size="lg" iconRight="chevronRight" disabled={!pickup && shipState !== "ready"} onClick={next}>Tiếp tục</Button>
              </div>
            </>
          ) : null}

          {step === 1 ? (
            <>
              <div className="ck-block">
              <h2 className="ck-h">Phương thức thanh toán</h2>
              <Field label="Phương thức thanh toán" required error={errs.pay_method}>
                <div className="pay-methods" role="radiogroup" aria-label="Phương thức thanh toán">
                  {PAY_METHODS.map((m) => (
                    <label key={m.value} className={'pay-method' + (f.pay_method === m.value ? ' is-active' : '')}>
                      <input
                        type="radio"
                        name="pay_method"
                        value={m.value}
                        checked={f.pay_method === m.value}
                        onChange={(e) => setF({ ...f, pay_method: e.target.value })}
                      />
                      <span>
                        <strong>{m.label}</strong>
                        <small style={{ display: 'block', color: 'var(--ink-400)' }}>{pickup && m.value === 'cash' ? 'Thanh toán tại quầy' : m.desc}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </Field>

              {f.pay_method === 'bank' ? <div className="alert">Chỉ chuyển khoản khi đơn đã được duyệt và có hướng dẫn thanh toán.</div> : null}
              {f.pay_method === 'cash' ? <div className="alert">{pickup ? 'Thanh toán tại quầy khi nhận món.' : 'Thanh toán tiền mặt khi nhận hàng.'}</div> : null}
              </div>

              <div className="ck-actions">
                <Button type="button" variant="ghost" icon="chevronLeft" onClick={() => setStep(0)}>Quay lại</Button>
                <Button type="button" size="lg" iconRight="chevronRight" onClick={next}>Xem lại đơn</Button>
              </div>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <div className="ck-block">
              <h2 className="ck-h">Xác nhận đặt hàng</h2>
              <div className="line"><span>Họ tên</span><strong>{f.name}</strong></div>
              <div className="line"><span>Liên hệ</span><strong>{normalizePhoneVN(f.phone) || f.email}</strong></div>
              <div className="line"><span>Nhận hàng</span><strong>{DELIVERY_TYPE_VN[f.delivery_type]}</strong></div>
              {f.delivery_type==='delivery' ? <div className="line"><span>Địa chỉ</span><strong>{f.address}</strong></div> : null}
              {f.note ? <div className="line"><span>Ghi chú</span><strong>{f.note}</strong></div> : null}
              <div className="line">
                <span>Thanh toán</span>
                <strong>{pickup && f.pay_method === 'cash' ? 'Thanh toán tại quầy' : PAY_METHODS.find(m => m.value === f.pay_method)?.label}</strong>
              </div>

              {hasOut ? (
                <ErrorState title="Có sản phẩm không còn hàng" description="Quay lại giỏ hàng để cập nhật trước khi đặt." />
              ) : null}

              {submitErr ? (
                <div className="alert" role="alert">
                  <Icon name="alert" size={18} /> {submitErr}
                </div>
              ) : null}

              {previousTotal != null && quote && <p role="status">Tổng trước {fmtVND(previousTotal)} · Tổng mới {fmtVND(quote.total)}</p>}
              {basket.changed && <p role="alert">Giá món đã thay đổi. Vui lòng kiểm tra lại tổng tiền trước khi đặt.</p>}
              {!canSubmit && <button type="button" className="ui-btn btn-ghost" onClick={() => document.querySelector('.checkout-summary')?.scrollIntoView()}>Kiểm tra lại báo giá</button>}
              <div className="ck-actions">
                <Button type="button" variant="ghost" icon="chevronLeft" onClick={() => setStep(1)} disabled={busy}>Quay lại</Button>
                <Button type="submit" size="lg" loading={busy} disabled={busy || hasOut || !canSubmit} icon="check">
                  {busy ? 'Đang đặt…' : canSubmit ? 'Đặt hàng · ' + fmtVND(quote.total) : 'Chờ xác nhận giá'}
                </Button>
              </div>
              {busy ? <small style={{ color: 'var(--ink-400)' }}>Đừng bấm lần hai — hệ thống đang xử lý.</small> : null}
              </div>
            </>
          ) : null}
        </form>

        <aside className="checkout-summary" aria-label="Tóm tắt đơn hàng">
          <h2 className="ck-h">Tóm tắt đơn</h2>
          <button type="button" className="summary-toggle ui-btn btn-ghost" aria-expanded={expanded} aria-controls="checkout-items" onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Thu gọn' : 'Xem'} {items.reduce((sum,i) => sum + i.qty,0)} món · {quote ? fmtVND(quote.total) : '—'}
          </button>
          <div id="checkout-items" className={'ck-lines' + (expanded ? ' expanded' : '')}>
            {rows.map(r => {
              const line = basket.lines?.get(r.sku);
              return <div className="ck-line" key={r.sku}>
                <ProductMedia p={r} ratio="thumb" className="ck-line-art"/>
                <span className="ck-line-name">{r.name}<small>{line && fmtVND(line.unit_price)} × {r.qty}</small></span>
                <strong className="ck-line-amt">{line ? fmtVND(line.line_total) : '—'}</strong>
              </div>;
            })}
          </div>
          <Totals basket={basket} checkout/>
        </aside>
      </div>
    </div>
  );
}
