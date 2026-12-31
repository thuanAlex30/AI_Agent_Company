import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import VnpayLink from '../components/VnpayLink.jsx';
import PayosLink from '../components/PayosLink.jsx';
import { getShippingMethods } from '../services/api.js';
import { fmtVND, normalizePhoneVN, isPhoneVN, DELIVERY_TYPE_VN } from '../utils/format.js';
import { cartStorageMatches, getCart, getCoupon, getCartVersion, clearCartIfUnchanged } from '../store/cart.js';
import { captureSession } from '../services/customer.js';
import {
  checkout, checkoutState, storageKey, readCheckoutDraft, saveCheckoutDraft, clearCheckoutDraft,
} from '../services/checkout.js';
import { bootAuth, useAuth } from '../store/auth.js';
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
import '../styles/checkout-account.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkoutError(error, attempt) {
  if (error.code === 'CHECKOUT_STORAGE') return 'Hãy cho phép trình duyệt lưu dữ liệu trên thiết bị này, rồi kiểm tra lại. Nếu đã đặt, hãy tra cứu trước khi đặt tiếp.';
  if (error.code === 'CHECKOUT_PROOF') return 'Không đọc được lần đặt trước. Hãy tra cứu bằng mã đơn hoặc liên hệ cửa hàng để xác minh trước khi đặt tiếp.';
  if (error.status === 401 || ['SESSION_CHANGED','AUTH_EXPIRED'].includes(error.code)) return 'Phiên đăng nhập đã thay đổi. Hãy đăng nhập lại vào tài khoản đã dùng để kiểm tra đơn.';
  if (['OTHER_TAB','CART_CHANGED'].includes(error.code)) return error.message;
  if (attempt === 'pending') {
    if (error.code === 'NETWORK') return 'Đã mất kết nối khi xác minh. Hãy kết nối lại và chọn Kiểm tra đơn hàng.';
    if (error.code === 'TIMEOUT') return 'Quá thời gian chờ. Hãy chọn Kiểm tra đơn hàng để xác minh kết quả.';
    return 'Kết quả đặt hàng đang chờ xác minh. Hãy chọn Kiểm tra đơn hàng sau ít phút.';
  }
  if (['NOT_FOUND','OUT_OF_STOCK','STOCK_SHORTAGE'].includes(error.code)) return 'Có món đã hết hoặc ngừng bán. Hãy kiểm tra lại giỏ hàng.';
  if (error.code === 'VALIDATION') return 'Thông tin đặt hàng chưa hợp lệ. Hãy kiểm tra thông tin đã nhập.';
  return 'Chưa thể xử lý yêu cầu. Hãy kiểm tra lại trước khi đặt tiếp.';
}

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

const DELIVERY_METHODS = [
  { value: 'delivery', label: 'Giao hàng', desc: 'Giao tận nơi theo địa chỉ bên dưới' },
  { value: 'pickup', label: 'Nhận tại cửa hàng', desc: 'Nhận trực tiếp tại quán' },
];

function CheckoutOptions({ name, label, options, value, onChange, error, pickup }) {
  return <fieldset className="checkout-options" aria-describedby={error ? `${name}-error` : undefined}>
    <legend className="ui-label">{label}</legend>
    <div className="checkout-option-list">
      {options.map(option => <label key={option.value} className="checkout-option">
        <input type="radio" name={name} value={option.value} checked={value === option.value}
          aria-invalid={error ? true : undefined} onChange={onChange} />
        <span><strong>{option.label}</strong><small>{pickup && option.value === 'cash' ? 'Thanh toán tại quầy' : option.desc}</small></span>
      </label>)}
    </div>
    {error && <p className="ui-error" role="alert" id={`${name}-error`}>{error}</p>}
  </fieldset>;
}

export default function Checkout(props) {
  const auth = useAuth();
  const account = auth.account?.id ?? null;
  if (auth.status === 'unknown') return <div className="cf-page cafe-scope"><p role="status">Đang tải thông tin thanh toán…</p></div>;
  if (auth.status === 'unavailable') return <div className="cf-page cafe-scope"><ErrorState heading="Thanh toán"
    title="Chưa xác minh được phiên đăng nhập" description="Hãy thử lại để tiếp tục với đúng tài khoản." onRetry={bootAuth} /></div>;
  return <CheckoutForm key={account ?? 'guest'} auth={auth} {...props}/>;
}

function CheckoutForm({ toast, auth }) {
  const nav = useNavigate();
  const account = auth.account?.id ?? null;
  const form = useRef(null);
  const summary = useRef(null);
  const [step, setStep] = useState(0);
  const [draft, setF] = useState(() => ({
    address: '', note: '', pay_method: 'bank', delivery_type: 'delivery', shipping_method: '',
    ...readCheckoutDraft(account),
  }));
  const f = { name: auth.account?.name || '', phone: auth.account?.phone || '', email: auth.account?.email || '', ...draft };
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [submitErr, setSubmitErr] = useState('');
  // --- Gia tri do SERVER tinh (khong tu cong tru o client) ---
  const [shipMethods, setShipMethods] = useState([]);
  const shippingMethod = draft.shipping_method;
  const [shipAttempt, retryShipping] = useState(0);
  const [shipState, setShipState] = useState('loading');
  const [addresses, setAddresses] = useState([]);

  const [attemptState, setAttemptState] = useState(() => checkoutState(account));
  const [previousTotal, setPreviousTotal] = useState(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const submitLock = useRef(false);
  const draftEdited = useRef(false);
  useEffect(() => {
    if (draftEdited.current) saveCheckoutDraft(account, draft);
  }, [account, draft]);
  useEffect(() => {
    const sync = event => {
      if (!submitLock.current && (event.key === storageKey(account) || event.key === null)) {
        setAttemptState(checkoutState(account));
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [account]);

  usePageMeta('Thanh toán', 'Xác nhận thông tin nhận hàng, phương thức thanh toán và đặt đơn.');

  // Phuong thuc giao hang lay tu DB (quan tri cau hinh), khong hardcode o FE.
  function reloadShipping() {
    setStep(0);
    setShipState('loading');
    setSubmitErr('');
    retryShipping(n => n + 1);
  }
  useEffect(() => {
    let alive = true;
    getShippingMethods()
      .then((items) => {
        if (!alive) return;
        const available = items.filter(m => m.code && m.code.toLowerCase() !== 'pickup');
        setShipMethods(available);
        setF(current => available.some(method => method.code === current.shipping_method) ? current
          : { ...current, shipping_method: available[0]?.code || '' });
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
  const basket = useBasket(f.delivery_type, shippingMethod, pickup || shipState === 'ready', shipAttempt);
  const {rows, quote, items, code, valid, loading, error} = basket;
  const canSubmit = valid && quote?.complete && quote.total > 0 && quote?.quote_id && (pickup || (quote?.shipping?.code === shippingMethod && quote?.shipping?.fee != null));
  const [expanded, setExpanded] = useState(false);
  const lastStep = useRef(0);
  const focusInvalid = useRef(false);
  useLayoutEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    const heading = form.current?.querySelector('h2');
    if (!heading) return;
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'start', behavior:'instant'});
  }, [step]);
  useLayoutEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    const invalid = form.current?.querySelector('[aria-invalid="true"]');
    if (invalid) {
      invalid.focus({preventScroll:true});
      invalid.scrollIntoView({block:'center', behavior:'instant'});
    }
  }, [errs, step]);

  function updateField(e) {
    const { name, value } = e.target;
    draftEdited.current = true;
    setF(current => ({ ...current, [name]: value }));
    if (errs[name] || (name === 'email' && !f.phone.trim())) {
      setErrs(current => ({ ...current, [name]: undefined, ...(name === 'email' && !f.phone.trim() ? { phone: undefined } : {}) }));
    }
  }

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
      if (f.delivery_type === 'delivery' && f.address.trim().length > 546) e.address = 'Địa chỉ giao hàng tối đa 546 ký tự.';
    }
    if (s === 1) {
      if (!['cash', 'bank', 'ewallet'].includes(f.pay_method)) e.pay_method = 'Chọn phương thức thanh toán';
    }
    focusInvalid.current = Object.keys(e).length > 0;
    setErrs(e);
    return !focusInvalid.current;
  }

  function next() {
    if (!pickup && (shipState !== 'ready' || basket.errorCode === 'SHIPPING_UNAVAILABLE')) return;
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
      shipping_method: pickup ? undefined : shippingMethod,
    };
    await finish(payload);
  }

  async function finish(payload) {
    if (submitLock.current) return;
    submitLock.current = true;
    setBusy(true);
    setSubmitErr('');
    const activeSession = captureSession();
    const active = () => mounted.current && activeSession();
    const revision = getCartVersion();
    try {
      const d = await checkout(account, payload, () => JSON.stringify([getCart(), getCoupon(), getCartVersion()]),
        () => cartStorageMatches(items, code, revision), async result => {
          if (active() && !result.closed && result.unchanged) {
            await clearCartIfUnchanged(items, code, revision, active).catch(() => false);
          }
          return active() && result.acknowledge();
        });
      if (!active()) return;
      if (d.missing) {
        setAttemptState(checkoutState(account));
        basket.retry();
        toast?.info('Phiên đặt hàng đã thay đổi ở tab khác. Hãy kiểm tra biên nhận hoặc tra cứu trước khi đặt tiếp.');
        return;
      }
      if (d.closed) {
        setAttemptState(checkoutState(account));
        basket.retry();
        toast?.info('Lần đặt trước chưa tạo đơn. Hãy kiểm tra lại trước khi đặt.');
        return;
      }
      draftEdited.current = false;
      clearCheckoutDraft(account);
      nav('/xac-nhan?code=' + encodeURIComponent(d.code), { replace: true, state: { receiptNeedsRecovery: !d.receiptSaved } });
    } catch (ex) {
      if (!active()) return;
      const currentAttempt = checkoutState(account);
      setAttemptState(currentAttempt);
      if (ex.code === 'SHIPPING_UNAVAILABLE') {
        reloadShipping();
        toast?.info('Phương thức giao đã ngừng áp dụng. Hãy chọn lại cách nhận món.');
      } else if (ex.code === 'QUOTE_CHANGED') {
        setPreviousTotal(quote?.total ?? null);
        basket.retry();
        setSubmitErr('Báo giá đã thay đổi. Hãy kiểm tra và xác nhận lại.');
      } else {
        const message = checkoutError(ex, currentAttempt);
        setSubmitErr(message);
      }
    } finally {
      submitLock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  if (attemptState !== 'ready') return (
    <section className="cf-page cafe-scope checkout-page">
      <div className="checkout-recovery">
        <h1>Kiểm tra lần đặt hàng trước</h1>
        <p role="status">{busy ? 'Đang kiểm tra đơn hàng…' : attemptState === 'pending'
          ? 'Chưa rõ kết quả của lần đặt trước. Hãy kiểm tra đơn trước khi đặt tiếp.'
          : checkoutError({ code: attemptState === 'unreadable' ? 'CHECKOUT_PROOF' : 'CHECKOUT_STORAGE' }, attemptState)}</p>
        {submitErr && <p className="ui-error" role="alert">{submitErr}</p>}
        <div className="purchase-actions">
          {attemptState === 'pending' && <Button loading={busy} onClick={()=>finish(null)}>Kiểm tra đơn hàng</Button>}
          {attemptState === 'unavailable' && <Button onClick={() => setAttemptState(checkoutState(account))}>Kiểm tra quyền lưu trữ</Button>}
          <Link to="/tra-cuu" className="ui-btn btn-ghost">Tra cứu đơn hàng</Link>
          <Link to="/gio" className="ui-btn btn-ghost">Về giỏ hàng</Link>
        </div>
      </div>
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
    <div className="cf-page cafe-scope checkout-page">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / <Link to="/gio">Giỏ</Link> / Thanh toán</nav>
      <header className="shop-page-head">
        <h1 className="cart-head-h">Thanh toán</h1>
        <p>Chọn cách nhận món, thanh toán và kiểm tra đơn trước khi đặt.</p>
      </header>

      <Stepper steps={STEPS} current={step} />
      {!hasOut && <VnpayLink/>}
      {!hasOut && <PayosLink/>}

      <div className="checkout-layout">
        <aside className="checkout-summary" ref={summary} aria-labelledby="checkout-summary-title" tabIndex={-1}>
          <h2 className="purchase-summary-heading" id="checkout-summary-title">Tóm tắt đơn</h2>
          <button type="button" className="summary-toggle ui-btn btn-ghost" aria-expanded={expanded} aria-controls="checkout-cost-details" onClick={() => setExpanded(open => !open)}>
            {expanded ? 'Ẩn chi tiết đơn' : `Xem ${items.reduce((sum, item) => sum + item.qty, 0)} món và chi phí`}
            <Icon name="chevronDown" size={16} aria-hidden="true" />
          </button>
          <Totals basket={basket} checkout detailsId="checkout-cost-details" reloadShipping={reloadShipping}>
            <ul className={'ck-lines' + (expanded ? ' expanded' : '')}>
              {rows.map(row => {
                const line = basket.lines?.get(row.sku);
                return <li className="ck-line" key={row.sku}>
                  <ProductMedia p={row} ratio="thumb" className="ck-line-art"/>
                  <span className="ck-line-name">{row.name}<small>{line ? `${fmtVND(line.unit_price)} × ${row.qty}` : `Số lượng ${row.qty}`}</small></span>
                  <strong className="ck-line-amt">{line ? fmtVND(line.line_total) : '—'}</strong>
                </li>;
              })}
            </ul>
          </Totals>
        </aside>
        <form ref={form} className="ck-form" onSubmit={submit} aria-busy={busy} noValidate>
          {step === 0 ? (
            <>
              {/* heading-order (WCAG): h1 -> h2 (khong nhay cap). CSS giong h3 cu. */}
              <div className="ck-block">
              <h2 className="ck-h" tabIndex={-1}>Thông tin liên hệ</h2>
              {auth.status === 'guest' && <Link to="/tai-khoan/dang-nhap" state={{ from: '/thanh-toan' }}>
                Đăng nhập để dùng địa chỉ đã lưu
              </Link>}
              <Field label="Họ tên" required error={errs.name}>
                <Input name="name" value={f.name} onChange={updateField} maxLength={120} autoComplete="name" />
              </Field>
              <div className="purchase-field-pair">
                <Field label="Số điện thoại" error={errs.phone} hint="Dùng số Việt Nam hoặc nhập email">
                  <Input name="phone" type="tel" maxLength={20} value={f.phone} onChange={updateField} inputMode="tel" autoComplete="tel" />
                </Field>
                <Field label="Email" error={errs.email} hint="Tùy chọn khi đã nhập số điện thoại">
                  <Input name="email" type="email" maxLength={160} value={f.email} onChange={updateField} inputMode="email" autoComplete="email" />
                </Field>
              </div>
              </div>

              <div className="ck-block">
              <h2 className="ck-h">Nhận hàng</h2>
              <CheckoutOptions name="delivery_type" label="Hình thức nhận hàng" options={DELIVERY_METHODS} value={f.delivery_type} onChange={updateField} error={errs.delivery_type}/>
              {f.delivery_type==='delivery' ? (
              <>
                {addresses.length ? (
                  <Field label="Chọn địa chỉ đã lưu">
                    <Select
                      value=""
                      onChange={(e) => {
                        const a = addresses.find((x) => String(x.id) === e.target.value);
                        if (!a) return;
                        draftEdited.current = true;
                        setF({
                          ...f,
                          address: [a.address, a.ward, a.district, a.city].filter(Boolean).join(', '),
                          name: a.recipient_name || f.name,
                          phone: a.phone || f.phone,
                        });
                        setErrs(current => ({ ...current, name: undefined, phone: undefined, address: undefined }));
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
                <Textarea name="address" rows={3} maxLength={546} value={f.address} onChange={updateField} autoComplete="shipping street-address" />
              </Field>
              {shipState !== 'ready' ?
                <div role="status">{shipState === 'loading' ? 'Đang tải hình thức giao…' : <>
                  {shipState === 'empty' ? 'Chưa có hình thức giao hàng. Bạn có thể nhận tại quán.' : 'Không tải được hình thức giao.'}
                  <button type="button" className="ui-btn btn-ghost" onClick={reloadShipping}>Thử lại</button>
                </>}</div> :
              <Field label="Phương thức giao">
                <Select name="shipping_method" value={shippingMethod} onChange={updateField}>
                  {shipMethods.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.name}{Number(m.fee) ? ' · ' + fmtVND(m.fee) : ''}{m.free_over ? ' (miễn phí từ ' + fmtVND(m.free_over) + ')' : ''}{m.eta_text ? ' · ' + m.eta_text : ''}
                    </option>
                  ))}
                </Select>
              </Field>}
              {shipState === 'ready' && <div className="purchase-actions">
                {basket.errorCode === 'SHIPPING_UNAVAILABLE' && <span className="ui-error">Hãy chọn phương thức giao khác.</span>}
                <Button variant="ghost" icon="refresh" onClick={reloadShipping}>Cập nhật phương thức giao</Button>
              </div>}
              </>) : null}
              <Field label="Ghi chú">
                <Textarea name="note" value={f.note} onChange={updateField} maxLength={500} rows={3} />
              </Field>
              </div>

              <div className="ck-actions">
                <Button type="submit" size="lg" iconRight="chevronRight" disabled={!pickup && (shipState !== 'ready' || basket.errorCode === 'SHIPPING_UNAVAILABLE')}>Tiếp tục</Button>
              </div>
            </>
          ) : null}

          {step === 1 ? (
            <>
              <div className="ck-block">
              <h2 className="ck-h" tabIndex={-1}>Thanh toán</h2>
              <CheckoutOptions name="pay_method" label="Phương thức thanh toán" options={PAY_METHODS} value={f.pay_method} onChange={updateField} error={errs.pay_method} pickup={pickup}/>

              {f.pay_method === 'bank' ? <div className="alert">Chỉ chuyển khoản khi đơn đã được duyệt và có hướng dẫn thanh toán.</div> : null}
              {f.pay_method === 'cash' ? <div className="alert">{pickup ? 'Thanh toán tại quầy khi nhận món.' : 'Thanh toán tiền mặt khi nhận hàng.'}</div> : null}
              {f.pay_method === 'ewallet' && <div className="alert">Khi đơn được duyệt, hãy mở chat trên trang xác nhận để nhận hướng dẫn thanh toán qua ví.</div>}
              </div>

              <div className="ck-actions">
                <Button type="button" variant="ghost" icon="chevronLeft" onClick={() => setStep(0)}>Quay lại</Button>
                <Button type="submit" size="lg" iconRight="chevronRight">Xem lại đơn</Button>
              </div>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <div className="ck-block">
              <h2 className="ck-h" tabIndex={-1}>Kiểm tra đơn trước khi đặt</h2>
              <dl className="purchase-details">
                <div><dt>Họ tên</dt><dd>{f.name}</dd></div>
                {f.phone.trim() && <div><dt>Số điện thoại</dt><dd>{normalizePhoneVN(f.phone)}</dd></div>}
                {f.email.trim() && <div><dt>Email</dt><dd>{f.email.trim()}</dd></div>}
                <div><dt>Nhận hàng</dt><dd>{DELIVERY_TYPE_VN[f.delivery_type]}</dd></div>
                {!pickup && <div><dt>Địa chỉ</dt><dd>{f.address}</dd></div>}
                {!pickup && quote?.shipping?.name && <div><dt>Phương thức giao</dt><dd>{quote.shipping.name}</dd></div>}
                {f.note && <div><dt>Ghi chú</dt><dd>{f.note}</dd></div>}
                <div><dt>Thanh toán</dt><dd>{pickup && f.pay_method === 'cash' ? 'Thanh toán tại quầy' : PAY_METHODS.find(m => m.value === f.pay_method)?.label}</dd></div>
              </dl>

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
              {!canSubmit && <button type="button" className="ui-btn btn-ghost" onClick={() => {
                setExpanded(true);
                summary.current?.focus({preventScroll:true});
                summary.current?.scrollIntoView({block:'start'});
              }}>Kiểm tra lại báo giá</button>}
              <div className="ck-actions">
                <Button type="button" variant="ghost" icon="chevronLeft" onClick={() => setStep(1)} disabled={busy}>Quay lại</Button>
                <Button type="submit" size="lg" loading={busy} disabled={busy || hasOut || !canSubmit} icon="check">
                  {busy ? 'Đang đặt…' : canSubmit ? 'Đặt hàng · ' + fmtVND(quote.total) : 'Chờ xác nhận giá'}
                </Button>
              </div>
              {busy && <p className="purchase-note" role="status">Đang xử lý yêu cầu đặt hàng…</p>}
              </div>
            </>
          ) : null}
        </form>

      </div>
    </div>
  );
}
