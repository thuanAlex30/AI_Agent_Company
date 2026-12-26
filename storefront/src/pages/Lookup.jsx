import {useEffect, useRef, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {lookupByToken, lookupOrder} from '../services/api.js';
import {fmtVND, statusVN, payMethodVN, deliveryTypeVN, normalizePhoneVN} from '../utils/format.js';
import Field, {Input} from '../components/ui/Field.jsx';
import Button from '../components/ui/Button.jsx';
import VietQrBox from '../components/VietQrBox.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

function Order({data, toast}) {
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
  return <section className="lookup-result" aria-live="polite">
    <div className="lookup-result-head"><h2>{data.code}</h2>
      <button className="ui-btn btn-ghost" onClick={() => copy(data.code)}>Sao chép mã</button>
    </div>
    <h3>{title}</h3>
    <p>{deliveryTypeVN(data.delivery_type)} · {payMethodVN(data.pay_method)}</p>
    <div className="line"><span>Tổng đơn</span><strong>{fmtVND(data.amount)}</strong></div>
    {data.paid > 0 && <div className="line"><span>Đã ghi nhận</span><strong>{fmtVND(data.paid)}</strong></div>}
    {held && <p role="status">Đang xử lý {fmtVND(held_amount)}. Vui lòng không chuyển lại khoản này.</p>}
    {waiting && !closed && <p>Vui lòng chờ cửa hàng xác nhận trước khi thanh toán.</p>}
    {!closed && !waiting && !held && paid && <p>Đã thanh toán đủ.</p>}
    {!closed && !waiting && !paid && payment && !held && <p>{statusVN(payment)}</p>}
    {payable && <>
      <div className="line"><span>{held ? 'Còn lại sau đối soát' : 'Còn phải trả'}</span><strong>{fmtVND(remain)}</strong></div>
      {data.pay_method === 'bank' && !held && <VietQrBox vietqr={data.vietqr} code={data.code} amount={remain} onCopy={copy}/>}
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
  const initial = params.get('code')?.trim() || '';
  return <LookupForm {...props} key={initial} initial={initial}/>;
}
function LookupForm({initial, confirmation, toast}) {
  const [code, setCode] = useState(initial);
  const [contact, setContact] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const [token] = useState(() => {
    try {return initial && sessionStorage.getItem('bizops-lookup:' + initial);}
    catch {return '';}
  });
  usePageMeta(confirmation ? 'Xác nhận đơn hàng' : 'Tra cứu đơn hàng');
  function reset() {
    seq.current++;
    setData(null); setError(''); setBusy(false);
  }
  async function check(orderCode, credential, byToken) {
    reset();
    const id = seq.current;
    setBusy(true);
    try {
      const result = await (byToken ? lookupByToken : lookupOrder)(orderCode, credential);
      if (id === seq.current) setData(result);
    } catch (err) {
      if (id === seq.current) setError(err.status === 404 || err.code === 'NOT_FOUND'
        ? 'Chưa xác minh được đơn. Hãy kiểm tra mã đơn và thông tin liên hệ.'
        : 'Không thể kết nối lúc này. Vui lòng thử lại sau.');
    } finally { if (id === seq.current) setBusy(false); }
  }
  useEffect(() => {
    const timer = token && setTimeout(() => check(initial,token,true),0);
    return () => {clearTimeout(timer); seq.current++;};
  }, [initial, token]);
  const refresh = () => check(code.trim(), contact.includes('@') ? contact.trim().toLowerCase() : normalizePhoneVN(contact), false);
  return <div className="cf-page order-page">
    <h1>{confirmation ? 'Xác nhận đơn hàng' : 'Tra cứu đơn hàng'}</h1>
    {confirmation ? <>{!data && !busy && <p>Tra cứu bằng mã đơn và thông tin liên hệ để xác minh đơn hàng.</p>}
      <Link to={'/tra-cuu' + (code ? '?code=' + encodeURIComponent(code) : '')}>Tra cứu đơn</Link></>
      : <form className="lookup-form" onSubmit={e => {e.preventDefault(); refresh();}}>
        <Field label="Mã đơn hàng" required><Input maxLength={32} value={code} onChange={e => {reset(); setCode(e.target.value);}}/></Field>
        <Field label="Số điện thoại hoặc email khi đặt" required><Input value={contact} onChange={e => {reset(); setContact(e.target.value);}}/></Field>
        <Button type="submit" loading={busy} disabled={!code.trim() || !contact.trim() || busy}>Tra cứu</Button>
      </form>}
    {error && <p className="ui-error" role="alert">{error}</p>}
    {busy && <p role="status">Đang xác minh…</p>}
    {data && <Order data={data} toast={toast}/>}
    {token && code === initial && !contact && <Button variant="ghost" disabled={busy} onClick={() => check(initial,token,true)}>Cập nhật trạng thái</Button>}
    <Link className="ui-btn btn-ghost" to="/san-pham">Xem thực đơn</Link>
  </div>;
}
