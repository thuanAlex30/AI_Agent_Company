import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getProductsBySkus, postOrder, quoteCart, getShippingMethods } from '../services/api.js';
import { fmtVND, uuid, normalizePhoneVN, isPhoneVN, friendlyOrderError, DELIVERY_TYPE_VN } from '../utils/format.js';
import { getCart, clearCart } from '../store/cart.js';
import { useAuth } from '../store/auth.js';
import Stepper from '../components/ui/Stepper.jsx';
import Button from '../components/ui/Button.jsx';
import Field, { Input, Select, Textarea } from '../components/ui/Field.jsx';
import Icon from '../components/ui/Icon.jsx';
import { Skeleton } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import Badge from '../components/ui/Badge.jsx';
import ProductMedia from '../components/ProductMedia.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STEPS = [
  { key: 'info', label: 'Thông tin' },
  { key: 'delivery', label: 'Giao nhận & thanh toán' },
  { key: 'confirm', label: 'Xác nhận' },
];

const PAY_METHODS = [
  { value: 'bank', label: 'Chuyển khoản / VietQR', desc: 'Quét mã chuyển khoản, cửa hàng ghi nhận khi nhận được tiền' },
  { value: 'cash', label: 'Thanh toán khi nhận hàng (COD)', desc: 'Đơn vị giao hàng thu tiền mặt' },
  { value: 'ewallet', label: 'Ví điện tử', desc: 'Nhân viên hỗ trợ hướng dẫn qua chat' },
];

export default function Checkout({ toast }) {
  const nav = useNavigate();
  const auth = useAuth();
  const [rows, setRows] = useState(null);
  // 'loading' | 'ok' | 'error'  — 'error' KHONG duoc hieu la "san pham khong ton tai".
  const [loadState, setLoadState] = useState('loading');
  const [loadErr, setLoadErr] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [total, setTotal] = useState(0);
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ name: '', phone: '', email: '', address: '', note: '', pay_method: 'bank', delivery_type: 'delivery' });
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const [submitErr, setSubmitErr] = useState('');
  // --- Gia tri do SERVER tinh (khong tu cong tru o client) ---
  const [shipMethods, setShipMethods] = useState([]);
  const [shippingMethod, setShippingMethod] = useState('');
  const [promoInput, setPromoInput] = useState('');
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState('');
  const quoteSeq = useRef(0);
  // Khoa cua bao gia dang hien thi: phai KHOP voi tham so hien tai moi cho dat don.
  const [quoteKey, setQuoteKey] = useState('');
  const [addresses, setAddresses] = useState([]);

  // Idempotency-Key: sinh 1 key/lan dat, GIU LAI khi that bai de gui lai cung key (tranh don trung)
  // idemSig: chu ky payload cua lan thu hien tai (doi payload => doi key).
  const idemKey = useRef(uuid());
  const idemSig = useRef('');
  const submitLock = useRef(false);

  usePageMeta('Thanh toán', 'Xác nhận thông tin nhận hàng, phương thức thanh toán và đặt đơn.');

  // Phuong thuc giao hang lay tu DB (quan tri cau hinh), khong hardcode o FE.
  useEffect(() => {
    let alive = true;
    getShippingMethods()
      .then((items) => {
        if (!alive) return;
        setShipMethods(items || []);
        setShippingMethod((cur) => cur || (items && items[0] ? items[0].code : ''));
      })
      .catch(() => { /* khong tai duoc: checkout van dat duoc, phi ship se do server tinh khi dat */ });
    return () => { alive = false; };
  }, []);

  // Khach da dang nhap: dien san ho so + dia chi da luu (van sua duoc).
  useEffect(() => {
    if (auth.status !== 'authed' || !auth.account) return;
    setF((cur) => ({
      ...cur,
      name: cur.name || auth.account.name || '',
      phone: cur.phone || auth.account.phone || '',
      email: cur.email || auth.account.email || '',
    }));
    import('../services/customer.js').then(({ customerApi }) => customerApi.addresses())
      .then((d) => setAddresses(d.items || []))
      .catch(() => setAddresses([]));
  }, [auth.status, auth.account]);

  useEffect(() => {
    let alive = true;
    setLoadState('loading');
    setLoadErr('');
    (async () => {
      const cart = getCart();
      if (!cart.length) {
        if (alive) { setRows([]); setLoadState('ok'); }
        return;
      }
      // Loi goi catalog PHAI hien thi thanh "khong tai duoc du lieu san pham"
      // (co nut thu lai), KHONG duoc nuot thanh Map rong => truoc day loi mang
      // bi hien nham la "san pham ngung ban" va gio hang co the bi dat voi gia 0.
      let map;
      try {
        map = await getProductsBySkus(cart.map((i) => i.sku));
      } catch (e) {
        if (!alive) return;
        setRows(null);
        setLoadState('error');
        setLoadErr((e && e.message) || 'Không tải được thông tin sản phẩm.');
        return;
      }
      let sum = 0;
      const out = cart.map((it) => {
        const p = map.get(it.sku);
        if (!p) return { ...it, name: it.sku, price: 0, missing: true };
        sum += Number(p.price) * Number(it.qty);
        return { ...it, name: p.name, price: p.price, stock: p.stock };
      });
      if (alive) { setRows(out); setTotal(sum); setLoadState('ok'); }
    })();
    return () => { alive = false; };
  }, [reloadTick]);

  // Bao gia tu server: chay lai khi gio / ma giam gia / phuong thuc giao doi.
  // Chi hien thi ket qua MOI NHAT (seq) — tranh response cu ghi de.
  const cartKey = rows && rows.length ? rows.map((r) => r.sku + 'x' + r.qty).join(',') : '';
  // Nhan tai cua hang => khong gui phuong thuc giao (server luon tinh phi 0).
  const effShip = f.delivery_type === 'pickup' ? '' : (shippingMethod || '');
  // Khoa cua bao gia tuong ung tham so hien tai (gio + ma + giao + phuong thuc).
  const wantQuoteKey = cartKey ? [cartKey, promoInput.trim(), effShip, f.delivery_type].join('|') : '';
  useEffect(() => {
    if (!cartKey) { setQuote(null); setQuoteKey(''); return; }
    const cart = getCart();
    if (!cart.length) { setQuote(null); setQuoteKey(''); return; }
    const seq = ++quoteSeq.current;
    setQuoteErr('');
    quoteCart({
      items: cart.map((i) => ({ sku: i.sku, qty: Number(i.qty) })),
      promo_code: promoInput.trim() || undefined,
      shipping_method: effShip || undefined,
      delivery_type: f.delivery_type,
    })
      .then((q) => {
        // Chi nhan response MOI NHAT (tranh response cu ghi de).
        if (seq !== quoteSeq.current) return;
        setQuote(q);
        setQuoteKey([cartKey, promoInput.trim(), effShip, f.delivery_type].join('|'));
      })
      .catch((e) => {
        if (seq !== quoteSeq.current) return;
        setQuote(null); setQuoteKey('');
        setQuoteErr((e && e.message) || 'Không tính được tạm tính');
      });
  }, [cartKey, promoInput, shippingMethod, f.delivery_type]);

  // Bao gia da dong bo voi tham so hien tai chua (khong dat don khi lech).
  const quoteFresh = Boolean(quote) && quoteKey === wantQuoteKey;

  const displayTotal = quote ? quote.total : total;
  const discount = quote ? quote.discount : 0;
  const shipFee = quote ? Number(quote.shipping && quote.shipping.fee) || 0 : 0;

  function validateStep(s) {
    const e = {};
    if (s === 0) {
      if (!f.name.trim()) e.name = 'Nhập họ tên';
      const ph = normalizePhoneVN(f.phone);
      if (!isPhoneVN(ph) && !EMAIL_RE.test(f.email.trim())) e.phone = 'Cần SĐT VN hoặc email';
      else if (f.phone.trim() && !isPhoneVN(ph)) e.phone = 'SĐT chưa đúng. Ví dụ: 0901234567';
      if (f.email.trim() && !EMAIL_RE.test(f.email.trim())) e.email = 'Email chưa đúng';
      if (f.delivery_type === 'delivery' && f.address.trim().length < 10) e.address = 'Nhập địa chỉ giao hàng đầy đủ (số nhà, đường, quận/huyện)';
    }
    if (s === 1) {
      if (!['cash', 'bank', 'ewallet'].includes(f.pay_method)) e.pay_method = 'Chọn phương thức thanh toán';
      if (!['delivery', 'pickup'].includes(f.delivery_type)) e.delivery_type = 'Chọn giao hàng hoặc nhận tại cửa hàng';
      if (f.delivery_type === 'delivery' && f.address.trim().length < 10) e.address = 'Nhập địa chỉ giao hàng đầy đủ';
    }
    setErrs(e);
    return Object.keys(e).length === 0;
  }

  function next() {
    if (!validateStep(step)) return;
    setStep((s) => Math.min(2, s + 1));
  }

  async function submit(ev) {
    ev.preventDefault();
    if (submitLock.current) return;            // chong bam dup
    // Chua xac minh duoc du lieu san pham (loi mang) => KHONG cho dat hang.
    if (loadState !== 'ok') {
      toast && toast.success('Chưa tải được thông tin sản phẩm — thử lại trước khi đặt');
      return;
    }
    if (!rows || !rows.length) { toast && toast.info('Giỏ hàng trống'); return; }
    if (rows.some((r) => r.missing || r.stock === 'out_of_stock')) {
      toast && toast.error('Có sản phẩm hết hàng hoặc ngừng bán — quay lại giỏ');
      return;
    }
    // Bao gia chua dong bo (dang tinh / loi / doi tham so) => KHONG dat don:
    // tong tien hien thi co the khac tong server se tinh.
    if (!quoteFresh) {
      toast && toast.error(quoteErr || 'Đang cập nhật giá — thử lại sau vài giây');
      return;
    }
    if (!validateStep(0) || !validateStep(1)) { setStep(0); return; }

    submitLock.current = true;
    setBusy(true);
    setSubmitErr('');
    // Key gan voi MOT LAN THU voi dung payload nay: retry y nguyen (mang/timeout,
    // bam lai) dung lai key => server dedupe. Nhung neu nguoi dung da sua gio
    // hang/dia chi/ma giam gia thi payload doi => key MOI, neu khong server se
    // tra 409 (dung key khac payload) va khach khong dat duoc don.
    const payload = {
      ...f,
      name: f.name.trim(),
      phone: normalizePhoneVN(f.phone),
      email: f.email.trim().toLowerCase(),
      items: rows.map((r) => ({ sku: r.sku, qty: Number(r.qty) })),
      // Ma giam gia + phuong thuc giao: server tinh lai, khach gui chi la goi y.
      promo_code: promoInput.trim() || undefined,
      // Nhan tai cua hang: khong gui phuong thuc giao (server luon tinh phi = 0).
      shipping_method: f.delivery_type === 'pickup' ? undefined : (shippingMethod || undefined),
    };
    const payloadSig = JSON.stringify(payload);
    if (idemSig.current !== payloadSig) {
      idemKey.current = uuid();
      idemSig.current = payloadSig;
    }
    try {
      // Dung LAI cung key neu gui lai -> server dedupe, khong tao don trung
      const d = await postOrder(payload, idemKey.current);
      clearCart();
      // Lookup token CHI giu trong sessionStorage — KHONG dua vao URL (spec §8)
      // va KHONG log ra console.
      try {
        if (d.lookup_token) sessionStorage.setItem('bizops-lookup:' + d.code, d.lookup_token);
        if (d.vietqr) sessionStorage.setItem('bizops-vietqr:' + d.code, JSON.stringify(d.vietqr));
      } catch {}
      nav('/xac-nhan?code=' + encodeURIComponent(d.code) + '&amount=' + encodeURIComponent(d.amount || total)
        + '&pay=' + encodeURIComponent(d.pay_method || f.pay_method)
        + '&delivery=' + encodeURIComponent(d.delivery_type || f.delivery_type)
        + (d.awaiting_approval ? '&awaiting=1' : ''));
    } catch (ex) {
      setSubmitErr(friendlyOrderError(ex));
      if (toast) toast.error('Đặt hàng chưa thành công — bạn có thể bấm lại, đơn sẽ không bị trùng.');
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  }

  if (loadState === 'loading') {
    return (
      <div className="cf-page cafe-scope">
        <div className="skel-stack" aria-busy="true">
          <Skeleton h={28} w="35%" />
          <Skeleton h={220} style={{ marginTop: 16 }} />
        </div>
      </div>
    );
  }

  if (loadState === 'error') {
    // Khong phai "san pham khong ton tai" — catalog khong truy cap duoc.
    // Gio hang KHONG bi xoa; nguoi dung co the thu lai.
    return (
      <div className="cf-page cafe-scope">
        <ErrorState
          heading="Thanh toán"
          title="Không tải được thông tin sản phẩm"
          description={`${loadErr} Giỏ hàng của bạn vẫn được giữ nguyên.`}
          onRetry={() => setReloadTick((t) => t + 1)}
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
      <h1 className="cart-head-h" style={{ marginBottom: 'var(--s-4)' }}>Thanh toán</h1>

      <Stepper steps={STEPS} current={step} />

      <div className="checkout-layout">
        <form className="ck-form" onSubmit={submit} noValidate>
          {step === 0 ? (
            <>
              {/* heading-order (WCAG): h1 -> h2 (khong nhay cap). CSS giong h3 cu. */}
              <div className="ck-block">
              <h2 className="ck-h">Thông tin liên hệ</h2>
              <Field label="Họ tên" required error={errs.name}>
                <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoComplete="name" />
              </Field>
              <Field label="SĐT" required error={errs.phone} hint="SĐT Việt Nam 10 số, bắt đầu bằng 0">
                <Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="09xxxxxxxx" inputMode="tel" autoComplete="tel" />
              </Field>
              <Field label="Email" error={errs.email} hint="Không bắt buộc nếu đã có SĐT">
                <Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} inputMode="email" autoComplete="email" />
              </Field>
              </div>

              <div className="ck-block">
              <h2 className="ck-h">Nhận hàng</h2>
              <Field label="Hình thức nhận hàng" required error={errs.delivery_type}>
                <div className="pay-methods" role="radiogroup" aria-label="Hình thức nhận hàng">
                  {[{value:'delivery',label:'Giao hàng',desc:'Giao tận nơi theo địa chỉ bên dưới'},{value:'pickup',label:'Nhận tại cửa hàng',desc:'Không cần địa chỉ giao, không phí vận chuyển'}].map(m=>(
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
                <Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="số nhà, đường, quận/huyện" autoComplete="street-address" />
              </Field>
              <Field label="Phương thức giao" hint="Phí vận chuyển do cửa hàng cấu hình, tính tự động">
                <Select value={shippingMethod} onChange={(e) => setShippingMethod(e.target.value)}>
                  {shipMethods.map((m) => (
                    <option key={m.code} value={m.code}>
                      {m.name}{Number(m.fee) ? ' · ' + fmtVND(m.fee) : ''}{m.free_over ? ' (miễn phí từ ' + fmtVND(m.free_over) + ')' : ''}{m.eta_text ? ' · ' + m.eta_text : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              </>) : null}
              <Field label="Ghi chú">
                <Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="ít đá, giao giờ hành chính…" maxLength={500} rows={3} />
              </Field>
              </div>

              <div className="ck-actions">
                <Button type="button" size="lg" iconRight="chevronRight" onClick={next}>Tiếp tục</Button>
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
                        <small style={{ display: 'block', color: 'var(--ink-400)' }}>{m.desc}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </Field>

              {f.pay_method === 'bank' ? <div className="alert">Sau khi đặt hàng, bạn sẽ thấy mã VietQR kèm ngân hàng, số tài khoản, số tiền và nội dung chuyển khoản là mã đơn.</div> : null}
              {f.pay_method === 'cash' ? <div className="alert">Đơn vị giao hàng thu tiền mặt khi giao. Chuẩn bị tiền lẻ giúp cửa hàng nhé.</div> : null}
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
                <strong>{PAY_METHODS.find((m) => m.value === f.pay_method)?.label}</strong>
              </div>

              {hasOut ? (
                <ErrorState title="Có sản phẩm không còn hàng" description="Quay lại giỏ hàng để cập nhật trước khi đặt." />
              ) : null}

              {submitErr ? (
                <div className="alert" role="alert">
                  <Icon name="alert" size={18} /> {submitErr}
                </div>
              ) : null}

              <div className="ck-actions">
                <Button type="button" variant="ghost" icon="chevronLeft" onClick={() => setStep(1)} disabled={busy}>Quay lại</Button>
                <Button type="submit" size="lg" loading={busy} disabled={busy || hasOut} icon="check">
                  {busy ? 'Đang đặt…' : `Đặt hàng · ${fmtVND(displayTotal)}`}
                </Button>
              </div>
              {busy ? <small style={{ color: 'var(--ink-400)' }}>Đừng bấm lần hai — hệ thống đang xử lý.</small> : null}
              </div>
            </>
          ) : null}
        </form>

        <aside className="checkout-summary" aria-label="Tóm tắt đơn hàng">
          <h2 className="ck-h" style={{ marginTop: 0 }}>Tóm tắt đơn</h2>
          {rows.map((r) => (
            <div className="ck-line" key={r.sku}>
              <ProductMedia p={r} ratio="thumb" className="ck-line-art" />
              <span className="ck-line-name">
                {r.name} <span style={{ color: 'var(--ink-400)' }}>× {r.qty}</span>
                {r.missing ? <Badge tone="err">ngừng bán</Badge> : null}
              </span>
              <span className="ck-line-amt">{fmtVND(r.price * r.qty)}</span>
            </div>
          ))}
          {quote ? (
            <>
              <div className="line"><span>Tạm tính</span><span>{fmtVND(quote.subtotal)}</span></div>
              {discount ? <div className="line"><span>Giảm giá {quote.promo && quote.promo.code ? '(' + quote.promo.code + ')' : ''}</span><span>-{fmtVND(discount)}</span></div> : null}
              <div className="line"><span>Phí giao{quote.shipping && quote.shipping.code ? ' (' + quote.shipping.name + ')' : ''}</span><span>{shipFee ? fmtVND(shipFee) : 'Miễn phí'}</span></div>
            </>
          ) : null}
          <div className="sum-total">
            <span>Tổng</span>
            <span>{fmtVND(displayTotal)}</span>
          </div>
          {quoteErr ? <small style={{ color: 'var(--err)' }}>{quoteErr}</small> : null}
          <div className="promo-box">
            <Field label="Mã giảm giá" hint={quote && quote.promo && quote.promo.code
              ? (quote.promo.applied ? 'Đã áp dụng' : (quote.promo.reason || 'Mã chưa áp dụng được'))
              : 'Nhập mã khuyến mãi nếu có'}>
              <Input value={promoInput} onChange={(e) => setPromoInput(e.target.value.toUpperCase())} placeholder="VD: SALE10" maxLength={40} />
            </Field>
          </div>
          <small style={{ color: 'var(--ink-400)', display: 'block', marginTop: 'var(--s-2)' }}>
            Giá do server quyết định theo giờ/kênh · combo trừ kho theo thành phần
          </small>
        </aside>
      </div>
    </div>
  );
}
