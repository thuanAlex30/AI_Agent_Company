import useOrderWatch, {ongoing, retryWindow} from '../../hooks/useOrderWatch.js';
// pages/account/MyOrders.jsx — lich su don + chi tiet don cua CHINH khach dang nhap.
// Khong co du lieu ca nhan nao trong URL: quyen so huu kiem tra o backend
// (WHERE customer_account_id = tai khoan trong token).
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { customerApi } from '../../services/customer.js';
import { DELIVERY_TYPE_VN, fmtVND, lineAmount, ORDER_STATUS_VN, PAY_METHOD_VN, paymentStatusVN } from '../../utils/format.js';
import { useAuth } from '../../store/auth.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Badge from '../../components/ui/Badge.jsx';
import Button from '../../components/ui/Button.jsx';
import Field, { Input } from '../../components/ui/Field.jsx';
import { Skeleton } from '../../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../../components/ui/States.jsx';
import '../../styles/checkout-account.css';

const PAGE_SIZE = 20;
const ORDER_DATE = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
const TONE = status => ['done', 'delivered', 'paid'].includes(status) ? 'ok'
  : ['cancelled', 'rejected', 'failed'].includes(status) ? 'err' : 'info';

function statusLabel(status, pickup) {
  if (pickup && status === 'delivered') return 'Đã nhận tại quán';
  return ORDER_STATUS_VN[status] || 'Chưa có cập nhật';
}

function orderMetadata(order) {
  const date = new Date(order.order_date || order.created_at || NaN);
  const pickup = order.delivery_type === 'pickup';
  const payment = pickup && order.pay_method === 'cash' ? 'Thanh toán tại quầy' : PAY_METHOD_VN[order.pay_method];
  return [Number.isNaN(date.getTime()) ? null : ORDER_DATE.format(date), DELIVERY_TYPE_VN[order.delivery_type], payment]
    .filter(Boolean).join(' · ');
}

function refreshError(error) {
  if (error.status === 404) return 'Không tìm thấy đơn trong tài khoản của bạn.';
  if (error.status === 429) return 'Bạn đã yêu cầu cập nhật nhiều lần. Vui lòng chờ rồi thử lại.';
  return 'Vui lòng thử lại sau.';
}

// Lien ket don mua truoc khi co tai khoan (guest checkout).
// Bang chung quyen so huu: OTP gui toi lien he GAN VOI DON, hoac lookup_token
// (ma in luc dat hang). Chi biet ma don + SDT/email la KHONG du.
function LinkOrderCard({ onLinked }) {
  const [code, setCode] = useState('');
  const [otp, setOtp] = useState('');
  const [stage, setStage] = useState('idle'); // idle | sent | linked
  const [info, setInfo] = useState('');
  const [err, setErr] = useState('');
  const [fieldError, setFieldError] = useState('');
  const [busy, setBusy] = useState(false);
  const linkForm = useRef(null);

  async function sendOtp(e) {
    e.preventDefault();
    if (busy) return;
    if (!code.trim()) { setFieldError('Nhập mã đơn cần liên kết.'); e.currentTarget.elements.orderCode.focus(); return; }
    setBusy(true); setErr(''); setInfo('');
    try {
      const d = await customerApi.requestLinkOtp(code.trim());
      if (d.already) { setStage('linked'); setInfo('Đơn này đã nằm trong tài khoản của bạn.'); onLinked && onLinked(); return; }
      if (d.delivered || d.delivery === 'unknown') {
        setStage('sent');
        // Khong tiet lo dia chi cu the: chi noi kenh da gui.
        setInfo(d.delivery === 'unknown'
          ? 'Chưa xác nhận được việc gửi mã. Nếu đã nhận mã qua email hoặc SMS, bạn vẫn có thể nhập tại đây.'
          : `Đã gửi mã xác minh tới ${d.channel === 'sms' ? 'số điện thoại' : 'email'} đã dùng khi đặt đơn.${d.expires_in_minutes ? ` Mã hết hạn sau ${d.expires_in_minutes} phút.` : ''}`);
        requestAnimationFrame(() => linkForm.current?.elements.otp?.focus());
      } else {
        setErr(d.reason === 'not_configured'
          ? 'Cửa hàng chưa cấu hình kênh gửi mã. Vui lòng liên hệ hỗ trợ để được hướng dẫn.'
          : 'Chưa gửi được mã xác minh. Vui lòng thử lại sau.');
      }
    } catch (ex) { setErr((ex && ex.message) || 'Không gửi được mã xác minh'); }
    finally { setBusy(false); }
  }

  async function confirm(e) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(otp.trim())) { setFieldError('Mã xác minh gồm 6 chữ số.'); e.currentTarget.elements.otp.focus(); return; }
    setBusy(true); setErr('');
    try {
      const d = await customerApi.linkOrder({ code: code.trim(), otp: otp.trim() });
      setStage('linked');
      setInfo(`Đã liên kết đơn ${d.code} vào tài khoản.`);
      onLinked && onLinked();
    } catch (ex) {
      setErr(ex.status === 401 ? 'Mã hoặc phiên đăng nhập đã hết hạn. Hãy kiểm tra phiên và yêu cầu mã mới.'
        : ex.status === 404 ? 'Mã xác minh không đúng hoặc đã hết hạn.' : ex.message || 'Chưa thể liên kết đơn.');
    }
    finally { setBusy(false); }
  }

  if (stage === 'linked') {
    return <p className="alert ok" role="status">{info}</p>;
  }

  return (
    <form ref={linkForm} className="acc-link-form" onSubmit={stage === 'sent' ? confirm : sendOtp} noValidate>
      <h2 className="acc-section-h">Liên kết đơn đã mua</h2>
      <p className="acc-note">
        Nhập mã đơn đã đặt trước đây. Chúng tôi gửi mã xác minh tới email/SĐT dùng khi đặt đơn đó.
      </p>
      <Field label="Mã đơn" required error={stage === 'idle' ? fieldError : undefined}>
        <Input name="orderCode" maxLength={32} value={code} onChange={(e) => {setCode(e.target.value); setFieldError('');}} autoCapitalize="characters" spellCheck={false} autoComplete="off" readOnly={busy || stage === 'sent'} />
      </Field>
      {stage === 'sent' ? (
        <Field label="Mã xác minh (6 số)" required error={fieldError} hint="Mã chỉ dùng được một lần">
          <Input name="otp" value={otp} onChange={(e) => {setOtp(e.target.value); setFieldError('');}} inputMode="numeric" maxLength={6} autoComplete="one-time-code" readOnly={busy} />
        </Field>
      ) : null}
      {info ? <p className="purchase-note" role="status">{info}</p> : null}
      {err ? <p className="ui-error" role="alert">{err}</p> : null}
      <div className="purchase-actions">
        <Button type="submit" loading={busy} disabled={busy}>
          {stage === 'sent' ? 'Xác nhận liên kết' : 'Gửi mã xác minh'}
        </Button>
        {stage === 'sent' ? (
          <Button type="button" variant="ghost" disabled={busy} onClick={event => {
            setOtp(''); setFieldError(''); sendOtp(event);
          }}>Gửi lại mã</Button>
        ) : null}
        {stage === 'sent' ? (
          <Button type="button" variant="ghost" onClick={() => { setStage('idle'); setOtp(''); setInfo(''); setErr(''); setFieldError(''); }} disabled={busy}>
            Đổi mã đơn
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export default function MyOrders() {
  const { account } = useAuth();
  return <OrderHistory key={account?.id}/>;
}

function OrderHistory() {
  const [result, setResult] = useState({});
  const [tick, setTick] = useState(0);
  usePageMeta('Đơn hàng của tôi', 'Lịch sử và trạng thái đơn hàng đã đặt bằng tài khoản của bạn.');

  const [offset, setOffset] = useState(0);
  const busy = result.offset !== offset || result.tick !== tick;
  const data = result.offset === offset ? result.data : undefined;
  const error = busy ? undefined : result.error;
  const refresh = () => setTick(t => t + 1);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    customerApi.orders(`limit=${PAGE_SIZE}&offset=${offset}`, controller.signal).then(data => {
      if (!live) return;
      if (!data.items.length && offset) setOffset(0);
      else setResult({offset, tick, data, updated: Date.now()});
    }).catch(e => {
      if (live) setResult(previous => ({offset, tick, data: previous.offset === offset && ![401, 403, 404].includes(e.status) ? previous.data : undefined, error: refreshError(e), updated: previous.updated, failed: retryWindow(previous.failed,e)}));
    });
    return () => {live = false; controller.abort();};
  }, [offset, tick]);
  const watch = useOrderWatch({enabled: data?.items?.some(ongoing), busy, updated: result.updated, failed: result.failed, refresh});

  return (
    <div className="cf-page cafe-scope purchase-account-page">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/tai-khoan">Tài khoản</Link> / Đơn hàng</nav>
      <header className="cat-head">
        <div className="cat-head-copy">
          <h1 className="page-h1">Đơn hàng của tôi</h1>
          {data?.meta?.total > 0 && <p className="cat-head-meta">{data.meta.total} đơn
            {data.meta.total > data.items.length ? ` · ${offset+1}–${offset+data.items.length}` : ''}
          </p>}
        </div>
        <Button variant="ghost" icon="refresh" loading={busy && Boolean(data)} disabled={busy} onClick={refresh}>Cập nhật đơn hàng</Button>
      </header>
      {data && <p className="purchase-note" role="status">{watch.label}</p>}
      {error && (data ? <p className="alert err" role="alert">Chưa cập nhật được đơn hàng. Đang hiển thị lần tải trước. {error}</p>
        : <ErrorState title="Không tải được đơn hàng" description={error} onRetry={refresh}/>)}
      {busy && <div role="status"><span className="sr-only">Đang tải đơn hàng…</span>{!data && <Skeleton h={90}/>}</div>}
      {data && !data.items.length && <EmptyState icon="receipt" title="Chưa có đơn nào"
        description="Đơn đặt khi đang đăng nhập sẽ xuất hiện ở đây."
        action={<Link className="ui-btn btn-primary" to="/san-pham">Xem thực đơn</Link>}/>}
      {data?.items.length > 0 && <ul className="order-list purchase-order-list">
        {data.items.map((o) => (
          <li key={o.id}><Link className="order-row" to={`/tai-khoan/don-hang/${encodeURIComponent(o.code)}`}>
            <div className="purchase-order-row-copy">
              <strong className="mono">{o.code}</strong>
              <small>{orderMetadata(o)}</small>
            </div>
            <div className="order-row-right">
              {o.status && <Badge tone={TONE(o.status)}>{statusLabel(o.status, o.delivery_type === 'pickup')}</Badge>}
              <strong>{fmtVND(o.amount)}</strong>
            </div>
          </Link></li>
        ))}
      </ul>}
      {(offset > 0 || data?.meta?.total > PAGE_SIZE) && <nav className="pager" aria-label="Các trang lịch sử đơn hàng">
        <Button variant="ghost" disabled={!offset || busy} onClick={() => setOffset(n => Math.max(0, n - PAGE_SIZE))}>Trang trước</Button>
        <Button disabled={busy || !data || offset + data.items.length >= data.meta.total} onClick={() => setOffset(n => n + PAGE_SIZE)}>Trang sau</Button>
      </nav>}
      <LinkOrderCard onLinked={() => {setOffset(0); setTick(t=>t+1);}} />
    </div>
  );
}

export function MyOrderDetail() {
  const { code } = useParams();
  const { account } = useAuth();
  return <OrderDetail key={JSON.stringify([account?.id, code])} code={code}/>;
}

function OrderDetail({code}) {
  const [result, setResult] = useState({});
  const [tick, setTick] = useState(0);
  usePageMeta('Chi tiết đơn hàng', 'Chi tiết đơn hàng của bạn.');
  const busy = result.tick !== tick;
  const o = result.data;
  const error = busy ? '' : result.error;
  const refresh = () => setTick(t => t + 1);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    customerApi.order(code, controller.signal).then(data => { if (live) setResult({tick, data, updated: Date.now()}); })
      .catch(e => {
        if (live) setResult(previous => ({tick, data: [401, 403, 404].includes(e.status) ? undefined : previous.data, error: refreshError(e), updated: previous.updated, failed: retryWindow(previous.failed,e)}));
      });
    return () => {live = false; controller.abort();};
  }, [code, tick]);
  const watch = useOrderWatch({enabled: ongoing(o), busy, updated: result.updated, failed: result.failed, refresh});

  const pickup = o?.delivery_type === 'pickup';

  return (
    <div className="cf-page cafe-scope purchase-account-page">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/tai-khoan">Tài khoản</Link> / <Link to="/tai-khoan/don-hang">Đơn hàng</Link>{o && <> / {o.code}</>}</nav>
      <header className="cat-head shop-page-head">
        <div className="cat-head-copy"><h1 className="page-h1">Chi tiết đơn hàng</h1>{o && <p>{orderMetadata(o)}</p>}</div>
        {o && <Button variant="ghost" icon="refresh" loading={busy} onClick={refresh}>Cập nhật trạng thái</Button>}
      </header>
      {busy && <div role="status"><span className="sr-only">Đang tải chi tiết đơn hàng…</span>{!o && <Skeleton h={140}/>}</div>}
      {o && <p className="purchase-note" role="status">{watch.label}</p>}
      {error && (o ? <p className="alert err" role="alert">Chưa cập nhật được trạng thái. Đang hiển thị lần tải trước. {error}</p>
        : <ErrorState title="Không tải được đơn hàng" description={error} onRetry={refresh}/>)}
      {o && <article className="order-sheet" aria-labelledby="account-order-code" aria-busy={busy}>
        <h2 className="order-sheet-code" id="account-order-code">{o.code}</h2>

        <dl className="purchase-details order-status-details" aria-label="Trạng thái xử lý">
          {o.status && <div><dt>Đơn hàng</dt><dd><Badge tone={TONE(o.status)}>{statusLabel(o.status, pickup)}</Badge></dd></div>}
          {o.fulfillment_status && <div><dt>{pickup ? 'Nhận tại quán' : 'Giao nhận'}</dt><dd>{statusLabel(o.fulfillment_status, pickup)}</dd></div>}
          <div><dt>Thanh toán</dt><dd>{paymentStatusVN(o.payment_status)}</dd></div>
          {o.refund_queued > 0 && <div><dt>Đang chờ hoàn</dt><dd>{fmtVND(o.refund_queued)}</dd></div>}
        </dl>

        <dl className="order-sheet-figures">
          {o.subtotal != null && <div><dt>Tạm tính</dt><dd>{fmtVND(o.subtotal)}</dd></div>}
          {o.discount ? <div><dt>Giảm giá{o.promo_code ? ' (' + o.promo_code + ')' : ''}</dt><dd>−{fmtVND(o.discount)}</dd></div> : null}
          {o.ship_fee ? <div><dt>Phí vận chuyển{o.shipping_method ? ' (' + o.shipping_method + ')' : ''}</dt><dd>{fmtVND(o.ship_fee)}</dd></div> : null}
          <div className="is-strong"><dt>Tổng đơn</dt><dd>{fmtVND(o.amount)}</dd></div>
          {o.paid != null && <div><dt>Đã ghi nhận</dt><dd>{fmtVND(o.paid)}</dd></div>}
          {o.held_amount > 0 && <div><dt>Đang đối soát</dt><dd>{fmtVND(o.held_amount)}</dd></div>}
          {o.remain != null && !o.remain_reason && <div><dt>{o.held_amount > 0 ? 'Còn lại sau đối soát' : 'Còn lại'}</dt><dd className={o.remain > 0 ? 'is-due' : ''}>{fmtVND(o.remain)}</dd></div>}
        </dl>
        {o.remain_reason && <p className="purchase-note">{o.remain_reason}</p>}

        <h2 className="acc-section-h">Sản phẩm</h2>
        <ul className="order-sheet-items">
          {o.items.map((i, index) => (
            <li key={`${i.sku}-${index}`}>
              <span>{i.name} <span className="order-sheet-qty">× {i.qty}</span></span>
              <span className="order-sheet-amt">{fmtVND(lineAmount(i.price, i.qty))}</span>
            </li>
          ))}
        </ul>

        {!pickup && o.shipment ? (
          <>
            <h2 className="acc-section-h">Vận chuyển</h2>
            <dl className="purchase-details">
              {o.shipment.carrier && <div><dt>Đơn vị vận chuyển</dt><dd>{o.shipment.carrier}</dd></div>}
              {o.shipment.status && <div><dt>Trạng thái vận đơn</dt><dd>{o.shipment.status === 'done' ? 'Đã giao' : statusLabel(o.shipment.status)}</dd></div>}
              {o.shipment.tracking_code && <div><dt>Mã vận đơn</dt><dd className="mono">{o.shipment.tracking_code}</dd></div>}
            </dl>
          </>
        ) : null}
        {o.note ? <p className="acc-note"><strong>Ghi chú:</strong> {o.note}</p> : null}

        <div className="purchase-actions">
          <Link className="ui-btn btn-ghost" to={`/tra-cuu?code=${encodeURIComponent(o.code)}`}>Tra cứu tiến trình</Link>
          <Link className="ui-btn btn-ghost" to="/ho-tro">Cần hỗ trợ?</Link>
        </div>
      </article>}
    </div>
  );
}
