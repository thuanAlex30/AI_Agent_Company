import useOrderWatch, {ongoing, retryWindow} from '../hooks/useOrderWatch.js';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useFormIdentity} from '../hooks/useFormIdentity.js';
import {Link, useLocation, useSearchParams} from 'react-router-dom';
import {lookupByToken, lookupOrder} from '../services/api.js';
import {DELIVERY_TYPE_VN, fmtVND, ORDER_STATUS_VN, PAY_METHOD_VN, normalizePhoneVN, isPhoneVN, wholeVND, paymentStatusVN} from '../utils/format.js';
import Field, {Input} from '../components/ui/Field.jsx';
import Button from '../components/ui/Button.jsx';
import VietQrBox from '../components/VietQrBox.jsx';
import {PayosOrderAction} from '../components/PayosLink.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import {readOrderReceipt} from '../services/checkout.js';
import {useAuth} from '../store/auth.js';
import Icon from '../components/ui/Icon.jsx';
import '../styles/checkout-account.css';

function Order({data, toast, refresh, busy, stale, confirmation, verifiedToken}) {
  const {timeline, payment_status, fulfillment_status, status, remain, held_amount, remain_reason} = data;
  const pickup = data.delivery_type === 'pickup';
  const states = [fulfillment_status, status, payment_status, timeline?.current, timeline?.payment_status];
  const terminal = ['refunded','rejected','cancelled','closed'].find(s => states.includes(s));
  const closed = terminal || timeline?.cancelled || remain_reason;
  const waiting = data.awaiting_approval || states.includes('pending_approval') || states.includes('draft');
  const held = (wholeVND(held_amount) ?? 0n) > 0n;
  const payment = payment_status || timeline?.payment_status;
  const balance = wholeVND(remain);
  const paid = payment === 'paid' && balance === 0n;
  const shipmentStatus = data.shipment?.status;
  const title = terminal ? ORDER_STATUS_VN[terminal] : timeline?.cancelled ? 'Tiến trình đã dừng' : remain_reason || (waiting ? 'Đang chờ duyệt'
    : held ? 'Đang đối soát thanh toán' : timeline?.complete ? 'Hoàn tất'
    : timeline?.delivered ? (pickup ? 'Đã nhận tại quán' : 'Đã giao')
    : !pickup && ['shipping', 'failed'].includes(shipmentStatus) ? ORDER_STATUS_VN[shipmentStatus]
    : ORDER_STATUS_VN[fulfillment_status || status] || 'Chưa có cập nhật');
  const payable = !closed && !waiting && balance != null && balance > 0n && ['unpaid', 'partial'].includes(payment);
  const paymentLabel = pickup && data.pay_method === 'cash' ? 'Thanh toán tại quầy' : PAY_METHOD_VN[data.pay_method];
  const orderInfo = [DELIVERY_TYPE_VN[data.delivery_type], paymentLabel].filter(Boolean).join(' · ');
  const labels = {received:'Đã đặt', approved:'Đã duyệt', making:'Chuẩn bị',
    shipping:pickup ? (timeline?.delivered ? 'Đã nhận tại quán' : 'Nhận tại quán') :
      (timeline?.delivered ? 'Đã giao' : data.shipment?.status === 'failed' ? 'Giao chưa thành công' : 'Giao hàng'),
    done:'Hoàn tất'};
  async function copy(value) {
    try {await navigator.clipboard.writeText(value); toast?.success('Đã sao chép');}
    catch {toast?.info('Hãy chọn và sao chép mã trực tiếp.');}
  }
  return <section className="lookup-result" aria-labelledby="order-code" aria-busy={busy}>
    <div className="lookup-result-head">
      <div className="purchase-receipt-code">
        {confirmation && <Icon name="receipt" size={22} />}
        <div><p>Mã đơn hàng</p><h2 id="order-code" tabIndex={-1}>{data.code}</h2></div>
      </div>
      <Button variant="ghost" icon="copy" onClick={() => copy(data.code)}>Sao chép mã</Button>
    </div>
    <div className="order-status-head">
      <div><h3>{title}</h3>{orderInfo && <p>{orderInfo}</p>}</div>
      <Button variant="ghost" icon="refresh" loading={busy} onClick={refresh}>Cập nhật trạng thái</Button>
    </div>
    <dl className="purchase-details">
      {status && <div><dt>Đơn hàng</dt><dd>{ORDER_STATUS_VN[status] || status}</dd></div>}
      {fulfillment_status && <div><dt>{pickup ? 'Nhận tại quán' : 'Giao nhận'}</dt><dd>{ORDER_STATUS_VN[fulfillment_status] || fulfillment_status}</dd></div>}
      <div><dt>Thanh toán</dt><dd>{paymentStatusVN(payment)}</dd></div>
      <div><dt>Tổng đơn</dt><dd>{fmtVND(data.amount)}</dd></div>
      {data.paid > 0 && <div><dt>Đã ghi nhận</dt><dd>{fmtVND(data.paid)}</dd></div>}
      {payable && <div><dt>{held ? 'Còn lại sau đối soát' : 'Còn phải trả'}</dt><dd>{fmtVND(remain)}</dd></div>}
    </dl>
    {held && <p className="alert" role="status">Đang xử lý {fmtVND(held_amount)}. Vui lòng không chuyển lại khoản này.</p>}
    {data.refund_queued > 0 && <p className="alert" role="status">Đang chờ hoàn {fmtVND(data.refund_queued)}.</p>}
    {waiting && !closed && <p className="alert">Vui lòng chờ cửa hàng xác nhận trước khi thanh toán.</p>}
    {!closed && !waiting && !held && paid && <p className="alert ok">Đã thanh toán đủ.</p>}
    {payable && !held && !(data.refund_queued > 0) && data.pay_method === 'bank' && verifiedToken &&
      <PayosOrderAction key={JSON.stringify([data.code, remain])} code={data.code} amount={Number(balance)}
        token={verifiedToken} disabled={busy || stale}/>}
    {payable && !busy && !stale && !(data.refund_queued > 0) && <>
      {data.pay_method === 'bank' && !held && (data.vietqr?.configured && wholeVND(data.vietqr.amount) === balance
        ? <VietQrBox vietqr={data.vietqr} code={data.code} amount={remain} onCopy={copy}/>
        : <p>Chưa có thông tin chuyển khoản cho đơn này. Hãy cập nhật trạng thái hoặc liên hệ hỗ trợ.</p>)}
      {data.pay_method === 'cash' && !held && !timeline?.delivered && DELIVERY_TYPE_VN[data.delivery_type] && <p>{pickup ? 'Thanh toán tại quầy khi nhận món.' : 'Thanh toán khi nhận hàng.'}</p>}
      {data.pay_method === 'ewallet' && !held && <div className="wallet-help">
        <p>Hãy sao chép mã đơn và mở chat để hỏi cách thanh toán qua ví. Chỉ thanh toán khi cửa hàng xác nhận thông tin nhận tiền. Không gửi mã OTP hoặc mật khẩu.</p>
        <Button icon="chat" onClick={() => window.dispatchEvent(new Event('bizops-open-chat'))}>Hỗ trợ thanh toán qua ví</Button>
      </div>}
    </>}
    {!closed && timeline?.steps && <ol className="order-timeline" aria-label="Tiến trình đơn hàng">{timeline.steps.filter(step => labels[step.key]).map(step =>
      <li key={step.key} className={step.done ? 'is-done' : ''} aria-current={step.key === timeline.current ? 'step' : undefined}>
        <span className="dot" aria-hidden="true">{step.done && '✓'}</span>
        <span>{labels[step.key]}{step.done && <span className="sr-only">, đã cập nhật</span>}</span>
      </li>)}</ol>}
    {!closed && !pickup && data.shipment && <p className="purchase-note">{[data.shipment.carrier,
      shipmentStatus === 'done' ? 'Đã giao' : ORDER_STATUS_VN[shipmentStatus],
      data.shipment.ship_fee != null ? `Phí giao ${fmtVND(data.shipment.ship_fee)}` : null].filter(Boolean).join(' · ')}</p>}
  </section>;
}

export default function Lookup(props) {
  const [params] = useSearchParams();
  const location = useLocation();
  const auth = useAuth();
  const initial = params.get('code')?.trim() || '';
  const account = auth.account?.id ?? null;
  const identity = useFormIdentity(auth);
  return <LookupForm {...props} key={JSON.stringify([props.confirmation, initial, identity])}
    initial={initial} account={account} authReady={auth.status !== 'unknown'}
    receiptNeedsRecovery={location.state?.receiptNeedsRecovery === true}/>;
}
function LookupForm({initial, confirmation, toast, account, authReady, receiptNeedsRecovery}) {
  const [code, setCode] = useState(initial);
  const [contact, setContact] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState({});
  const active = useRef(null);
  const verified = useRef(null);
  const [updated, setUpdated] = useState(null);
  const [failed, setFailed] = useState(null);
  const resultPanel = useRef(null);
  const lookupForm = useRef(null);
  const revealResult = useRef(false);
  const token = useMemo(() => authReady && initial ? readOrderReceipt(account, initial) : '', [authReady, account, initial]);
  const manual = useRef(false);
  const title = confirmation ? 'Xác nhận đơn hàng' : 'Tra cứu đơn hàng';
  usePageMeta(title, 'Kiểm tra tình trạng xử lý và thanh toán của đơn hàng BizOps Café.');
  function reset() {
    manual.current = true;
    active.current?.abort();
    verified.current = null;
    setUpdated(null); setFailed(null);
    revealResult.current = false;
    setData(null); setError(''); setBusy(false); setFields({});
  }
  const check = useCallback(async (orderCode, credential, byToken) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const {signal} = controller;
    setError('');
    setBusy(true);
    try {
      const result = await (byToken ? lookupByToken : lookupOrder)(orderCode, credential, signal);
      if (typeof result.code !== 'string' || !result.code || result.code.toUpperCase() !== orderCode.toUpperCase()) {
        throw new Error('Invalid receipt');
      }
      if (!signal.aborted) {
        verified.current = [orderCode, credential, byToken];
        setUpdated(Date.now()); setFailed(null); setData(result);
      }
    } catch (err) {
      if (signal.aborted) return;
      const unverified = [401, 403, 404].includes(err.status) || err.code === 'NOT_FOUND';
      if (unverified) {
        verified.current = null;
        setData(null); setUpdated(null);
      }
      setFailed(prev => retryWindow(prev, err));
      setError(unverified
        ? 'Chưa xác minh được đơn. Hãy kiểm tra mã đơn và thông tin liên hệ.'
        : err.status === 429 ? 'Bạn đã tra cứu nhiều lần. Vui lòng chờ rồi thử lại.'
          : 'Không thể tải trạng thái lúc này. Vui lòng thử lại.');
    } finally { if (!signal.aborted) { active.current = null; setBusy(false); } }
  }, []);
  useEffect(() => {
    if (!token || manual.current) return;
    const timer = setTimeout(() => { if (!manual.current) check(initial,token,true); },0);
    return () => clearTimeout(timer);
  }, [check, initial, token]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!data || !revealResult.current) return;
    revealResult.current = false;
    resultPanel.current?.querySelector('h2')?.focus();
  }, [data]);
  const watch = useOrderWatch({
    enabled: authReady && ongoing(data), busy, updated, failed,
    refresh: () => { if (verified.current && !active.current) check(...verified.current); },
  });
  const refreshToken = () => check(initial, token, true);
  function refresh({ focus = false } = {}) {
    manual.current = true;
    const orderCode = code.trim();
    const credential = contact.includes('@') ? contact.trim().toLowerCase() : normalizePhoneVN(contact);
    const nextFields = {};
    setError('');
    if (!orderCode) nextFields.code = 'Nhập mã đơn hàng.';
    if (!(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential) || isPhoneVN(credential))) {
      nextFields.contact = 'Nhập email hoặc số điện thoại Việt Nam đã dùng khi đặt đơn.';
    }
    setFields(nextFields);
    if (Object.keys(nextFields).length) {
      requestAnimationFrame(() => lookupForm.current?.querySelector('[aria-invalid="true"]')?.focus());
      return;
    }
    revealResult.current = focus;
    check(orderCode, credential, false);
  }
  const tokenReady = token && code === initial && !contact;
  const verifiedToken = tokenReady && verified.current?.[2] && verified.current[1] === token ? token : '';
  return <div className="cf-page order-page purchase-order-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / {title}</nav>
    <header className="shop-page-head"><h1>{title}</h1>
      <p>{confirmation ? data ? 'Lưu mã đơn để theo dõi tiến trình và xem hướng dẫn thanh toán.' : 'Kiểm tra tiến trình xử lý và thanh toán của đơn hàng.' : 'Dùng mã đơn và thông tin liên hệ đã nhập khi đặt món.'}</p>
    </header>
    {confirmation && receiptNeedsRecovery && <p className="purchase-note" role="status">
      Đơn đã được ghi nhận. Hãy lưu mã đơn {initial} để tra cứu bằng thông tin liên hệ nếu bạn tải lại hoặc đóng trang này.
    </p>}
    {!confirmation && <form ref={lookupForm} className="lookup-form" noValidate onSubmit={event => {event.preventDefault(); if (!busy) refresh({focus: true});}}>
      <Field label="Mã đơn hàng" required error={fields.code}><Input maxLength={32} autoCapitalize="characters" autoComplete="off" spellCheck={false} value={code} onChange={e => {reset(); setCode(e.target.value);}}/></Field>
      <Field label="Số điện thoại hoặc email khi đặt" required error={fields.contact}><Input maxLength={160} autoCapitalize="none" spellCheck={false} value={contact} onChange={e => {reset(); setContact(e.target.value);}}/></Field>
      <Button type="submit" loading={busy}>Tra cứu</Button>
    </form>}
    {error && <p className="alert err" role="alert">{error}{data && ' Đang hiển thị lần cập nhật trước.'}</p>}
    {(busy || (confirmation && (!authReady || (token && !data && !error)))) && <p className="purchase-note" role="status">Đang xác minh đơn hàng…</p>}
    {confirmation && authReady && !token && <div className="checkout-recovery">
      <h2>Tra cứu để xác minh đơn</h2>
      <p>Nhập mã đơn và thông tin liên hệ đã dùng khi đặt để xem trạng thái.</p>
    </div>}
    {data && <div ref={resultPanel}><p className="purchase-note" role="status">{watch.label}</p><Order data={data} toast={toast} busy={busy} stale={Boolean(error || failed || !watch.online)} confirmation={confirmation} verifiedToken={verifiedToken} refresh={tokenReady ? refreshToken : () => refresh()}/></div>}
    <div className="order-actions">
      {confirmation && <Link className="ui-btn btn-ghost" to={'/tra-cuu' + (code ? '?code=' + encodeURIComponent(code) : '')}>Tra cứu bằng thông tin liên hệ</Link>}
      {error && !data && tokenReady && <Button variant="ghost" onClick={refreshToken}>Thử lại</Button>}
      <Link className="ui-btn btn-ghost" to="/san-pham">Xem thực đơn</Link>
    </div>
  </div>;
}
