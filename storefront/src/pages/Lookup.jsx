import {useCallback, useEffect, useRef, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {lookupByToken, lookupOrder} from '../services/api.js';
import {fmtVND, statusVN, payMethodVN, deliveryTypeVN, normalizePhoneVN, isPhoneVN} from '../utils/format.js';
import Field, {Input} from '../components/ui/Field.jsx';
import Button from '../components/ui/Button.jsx';
import VietQrBox from '../components/VietQrBox.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import {readOrderReceipt} from '../services/checkout.js';
import {useAuth} from '../store/auth.js';

function Order({data, toast, refresh, busy}) {
  const {timeline, payment_status, fulfillment_status, status, remain, held_amount, remain_reason} = data;
  const pickup = data.delivery_type === 'pickup';
  const states = [fulfillment_status, status, payment_status, timeline?.current, timeline?.payment_status];
  const terminal = ['refunded','rejected','cancelled','closed'].find(s => states.includes(s));
  const closed = terminal || timeline?.cancelled || remain_reason;
  const waiting = data.awaiting_approval || states.includes('pending_approval') || states.includes('draft');
  const held = Number(held_amount) > 0;
  const payment = payment_status || timeline?.payment_status || (status === 'paid' ? 'paid' : null);
  const paid = payment === 'paid' && remain != null && Number(remain) === 0;
  const title = terminal ? statusVN(terminal) : timeline?.cancelled ? 'Đã hủy' : remain_reason || (waiting ? 'Đang chờ duyệt'
    : held ? 'Đang đối soát thanh toán' : timeline?.complete ? 'Hoàn tất'
    : timeline?.delivered ? (pickup ? 'Đã nhận tại quán' : 'Đã giao') : statusVN(fulfillment_status || status));
  const payable = !closed && !waiting && remain > 0 && payment !== 'paid';
  const labels = {received:'Đã đặt', approved:'Đã duyệt', making:'Chuẩn bị',
    shipping:pickup ? (timeline?.delivered ? 'Đã nhận tại quán' : 'Nhận tại quán') :
      (timeline?.delivered ? 'Đã giao' : data.shipment?.status === 'failed' ? 'Giao chưa thành công' : 'Giao hàng'),
    done:'Hoàn tất'};
  async function copy(value) {
    try {await navigator.clipboard.writeText(value); toast.success('Đã sao chép');}
    catch {toast.info('Hãy chọn và sao chép mã trực tiếp.');}
  }
  return <section className="lookup-result" aria-labelledby="order-code">
    <div className="lookup-result-head"><h2 id="order-code">{data.code}</h2>
      <button type="button" className="ui-btn btn-ghost" onClick={() => copy(data.code)}>Sao chép mã</button>
    </div>
    <div className="order-status-head">
      <div><h3>{title}</h3><p>{deliveryTypeVN(data.delivery_type)} · {payMethodVN(data.pay_method)}</p></div>
      <Button variant="ghost" icon="refresh" disabled={busy} onClick={refresh}>Cập nhật trạng thái</Button>
    </div>
    <div className="line"><span>Tổng đơn</span><strong>{fmtVND(data.amount)}</strong></div>
    {data.paid > 0 && <div className="line"><span>Đã ghi nhận</span><strong>{fmtVND(data.paid)}</strong></div>}
    {held && <p role="status">Đang xử lý {fmtVND(held_amount)}. Vui lòng không chuyển lại khoản này.</p>}
    {waiting && !closed && <p>Vui lòng chờ cửa hàng xác nhận trước khi thanh toán.</p>}
    {!closed && !waiting && !held && paid && <p>Đã thanh toán đủ.</p>}
    {!closed && !waiting && !paid && payment && !held && <p>{statusVN(payment)}</p>}
    {payable && <>
      <div className="line"><span>{held ? 'Còn lại sau đối soát' : 'Còn phải trả'}</span><strong>{fmtVND(remain)}</strong></div>
      {data.pay_method === 'bank' && !held && (data.vietqr?.configured && Number(data.vietqr.amount ?? remain) === Number(remain)
        ? <VietQrBox vietqr={data.vietqr} code={data.code} amount={remain} onCopy={copy}/>
        : <p>Chưa có thông tin chuyển khoản cho đơn này. Hãy cập nhật trạng thái hoặc liên hệ hỗ trợ.</p>)}
      {data.pay_method === 'cash' && !held && !timeline?.delivered && <p>{pickup ? 'Thanh toán tại quầy khi nhận món.' : 'Thanh toán khi nhận hàng.'}</p>}
    </>}
    {!closed && timeline?.steps && <ol className="order-timeline">{timeline.steps.map(step =>
      <li key={step.key} className={step.done ? 'is-done' : ''} aria-current={step.key === timeline.current ? 'step' : undefined}>
        <span className="dot">{step.done && '✓'}</span><span>{labels[step.key] || 'Đang xử lý'}</span>
      </li>)}</ol>}
    {!closed && !pickup && data.shipment && <p>{data.shipment.carrier} · {statusVN(data.shipment.status)} · Phí giao {fmtVND(data.shipment.ship_fee)}</p>}
  </section>;
}

export default function Lookup(props) {
  const [params] = useSearchParams();
  const auth = useAuth();
  const initial = params.get('code')?.trim() || '';
  const account = auth.account?.id ?? null;
  return <LookupForm {...props} key={JSON.stringify([initial, auth.status, account])}
    initial={initial} account={account} authReady={auth.status !== 'unknown'}/>;
}
function LookupForm({initial, confirmation, toast, account, authReady}) {
  const [code, setCode] = useState(initial);
  const [contact, setContact] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(null);
  const [token] = useState(() => authReady && initial ? readOrderReceipt(account, initial) : '');
  const title = confirmation ? 'Xác nhận đơn hàng' : 'Tra cứu đơn hàng';
  usePageMeta(title, 'Kiểm tra tình trạng xử lý và thanh toán của đơn hàng BizOps Café.');
  function reset() {
    active.current?.abort();
    setData(null); setError(''); setBusy(false);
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
      if (result.code !== orderCode && result.code?.toUpperCase() !== orderCode.toUpperCase()) throw new Error('Invalid receipt');
      if (!signal.aborted) setData(result);
    } catch (err) {
      if (signal.aborted) return;
      setData(null);
      setError(err.status === 404 || err.code === 'NOT_FOUND'
        ? 'Chưa xác minh được đơn. Hãy kiểm tra mã đơn và thông tin liên hệ.'
        : err.status === 429 ? 'Bạn đã tra cứu nhiều lần. Vui lòng chờ rồi thử lại.'
          : 'Không thể tải trạng thái lúc này. Vui lòng thử lại.');
    } finally { if (!signal.aborted) setBusy(false); }
  }, []);
  useEffect(() => {
    const timer = token && setTimeout(() => check(initial,token,true),0);
    return () => {clearTimeout(timer); active.current?.abort();};
  }, [check, initial, token]);
  const refreshToken = () => check(initial, token, true);
  function refresh() {
    const credential = contact.includes('@') ? contact.trim().toLowerCase() : normalizePhoneVN(contact);
    if (!(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential) || isPhoneVN(credential))) {
      setError('Hãy nhập địa chỉ email hoặc số điện thoại Việt Nam đã dùng khi đặt đơn.');
      return;
    }
    check(code.trim(), credential, false);
  }
  const tokenReady = token && code === initial && !contact;
  return <div className="cf-page order-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / {title}</nav>
    <header className="shop-page-head"><h1>{title}</h1>
      <p>{confirmation ? 'Lưu mã đơn để theo dõi tiến trình và xem hướng dẫn thanh toán.' : 'Dùng mã đơn và thông tin liên hệ đã nhập khi đặt món.'}</p>
    </header>
    {!confirmation && <form className="lookup-form" onSubmit={e => {e.preventDefault(); refresh();}}>
      <Field label="Mã đơn hàng" required><Input maxLength={32} autoCapitalize="characters" value={code} onChange={e => {reset(); setCode(e.target.value);}}/></Field>
      <Field label="Số điện thoại hoặc email khi đặt" required><Input maxLength={160} autoCapitalize="none" spellCheck={false} value={contact} onChange={e => {reset(); setContact(e.target.value);}}/></Field>
      <Button type="submit" loading={busy} disabled={!code.trim() || !contact.trim() || busy}>Tra cứu</Button>
    </form>}
    {error && <p className="ui-error" role="alert">{error}</p>}
    {(busy || (confirmation && !authReady)) && <p role="status">Đang xác minh đơn hàng…</p>}
    {data && <Order data={data} toast={toast} busy={busy} refresh={tokenReady ? refreshToken : refresh}/>}
    <div className="order-actions">
      {confirmation && <Link className="ui-btn btn-ghost" to={'/tra-cuu' + (code ? '?code=' + encodeURIComponent(code) : '')}>Tra cứu bằng thông tin liên hệ</Link>}
      {error && tokenReady && <Button variant="ghost" onClick={refreshToken}>Thử lại</Button>}
      <Link className="ui-btn btn-ghost" to="/san-pham">Xem thực đơn</Link>
    </div>
  </div>;
}
