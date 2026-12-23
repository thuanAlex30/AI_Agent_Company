// pages/account/MyOrders.jsx — lich su don + chi tiet don cua CHINH khach dang nhap.
// Khong co du lieu ca nhan nao trong URL: quyen so huu kiem tra o backend
// (WHERE customer_account_id = tai khoan trong token).
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { customerApi } from '../../services/customer.js';
import { fmtVND, statusVN, payMethodVN, deliveryTypeVN } from '../../utils/format.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Badge from '../../components/ui/Badge.jsx';
import Button from '../../components/ui/Button.jsx';
import Field, { Input } from '../../components/ui/Field.jsx';
import { Skeleton } from '../../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../../components/ui/States.jsx';

const TONE = (s) => (s === 'done' || s === 'delivered' ? 'ok' : s === 'cancelled' || s === 'rejected' ? 'err' : 'info');

// Lien ket don mua truoc khi co tai khoan (guest checkout).
// Bang chung quyen so huu: OTP gui toi lien he GAN VOI DON, hoac lookup_token
// (ma in luc dat hang). Chi biet ma don + SDT/email la KHONG du.
function LinkOrderCard({ onLinked }) {
  const [code, setCode] = useState('');
  const [otp, setOtp] = useState('');
  const [stage, setStage] = useState('idle'); // idle | sent | linked
  const [info, setInfo] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function sendOtp(e) {
    e.preventDefault();
    if (!code.trim()) { setErr('Nhập mã đơn cần liên kết'); return; }
    setBusy(true); setErr(''); setInfo('');
    try {
      const d = await customerApi.requestLinkOtp(code.trim());
      if (d.already) { setStage('linked'); setInfo('Đơn này đã nằm trong tài khoản của bạn.'); onLinked && onLinked(); return; }
      if (d.delivered) {
        setStage('sent');
        // Khong tiet lo dia chi cu the: chi noi kenh da gui.
        setInfo(`Đã gửi mã xác minh tới ${d.channel === 'sms' ? 'số điện thoại' : 'email'} đã dùng khi đặt đơn. Mã hết hạn sau ${d.expires_in_minutes || 10} phút.`);
      } else {
        setErr(d.reason === 'not_configured'
          ? 'Cửa hàng chưa cấu hình kênh gửi mã. Vui lòng dùng mã tra cứu trong hoá đơn hoặc liên hệ hỗ trợ.'
          : 'Chưa gửi được mã xác minh. Vui lòng thử lại sau.');
      }
    } catch (ex) { setErr((ex && ex.message) || 'Không gửi được mã xác minh'); }
    finally { setBusy(false); }
  }

  async function confirm(e) {
    e.preventDefault();
    if (!/^\d{6}$/.test(otp.trim())) { setErr('Mã xác minh gồm 6 chữ số'); return; }
    setBusy(true); setErr('');
    try {
      const d = await customerApi.linkOrder({ code: code.trim(), otp: otp.trim() });
      setStage('linked');
      setInfo(`Đã liên kết đơn ${d.code} vào tài khoản.`);
      onLinked && onLinked();
    } catch (ex) { setErr((ex && ex.message) || 'Mã xác minh không đúng hoặc đã hết hạn'); }
    finally { setBusy(false); }
  }

  if (stage === 'linked') {
    return <div className="card"><p style={{ margin: 0 }}>{info}</p></div>;
  }

  return (
    <form className="card" onSubmit={stage === 'sent' ? confirm : sendOtp}>
      <h2 className="page-h1" style={{ fontSize: 'var(--fs-xl)' }}>Liên kết đơn đã mua</h2>
      <p style={{ color: 'var(--ink-400)' }}>
        Nhập mã đơn đã đặt trước đây. Chúng tôi gửi mã xác minh tới email/SĐT dùng khi đặt đơn đó.
      </p>
      <Field label="Mã đơn" required>
        <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="DHW-…" autoComplete="off" disabled={stage === 'sent'} />
      </Field>
      {stage === 'sent' ? (
        <Field label="Mã xác minh (6 số)" required hint="Mã chỉ dùng được một lần">
          <Input value={otp} onChange={(e) => setOtp(e.target.value)} inputMode="numeric" maxLength={6} autoComplete="one-time-code" />
        </Field>
      ) : null}
      {info ? <p style={{ color: 'var(--ink-400)' }}>{info}</p> : null}
      {err ? <p className="form-err" role="alert">{err}</p> : null}
      <div className="row">
        <Button type="submit" loading={busy} disabled={busy}>
          {stage === 'sent' ? 'Xác nhận liên kết' : 'Gửi mã xác minh'}
        </Button>
        {stage === 'sent' ? (
          <Button type="button" variant="ghost" onClick={() => { setStage('idle'); setOtp(''); setInfo(''); setErr(''); }} disabled={busy}>
            Đổi mã đơn
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export default function MyOrders() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  usePageMeta('Đơn hàng của tôi', 'Lịch sử và trạng thái đơn hàng đã đặt bằng tài khoản của bạn.');

  const load = useCallback(() => {
    setErr('');
    customerApi.orders('limit=20')
      .then(setData)
      .catch((e) => setErr((e && e.message) || 'Không tải được đơn hàng'));
  }, []);
  useEffect(load, [load, tick]);

  if (err) return <ErrorState heading="Đơn hàng của tôi" title="Không tải được đơn hàng" description={err} onRetry={() => setTick((t) => t + 1)} />;
  if (!data) return <div className="card"><Skeleton h={24} w="35%" /><Skeleton h={90} style={{ marginTop: 12 }} /></div>;
  if (!data.items.length) {
    return (
      <>
        <EmptyState
          heading="Đơn hàng của tôi"
          icon="receipt"
          title="Chưa có đơn nào"
          description="Đơn đặt khi đang đăng nhập sẽ xuất hiện ở đây. Đơn mua trước đây có thể liên kết bằng mã đơn + mã xác minh gửi tới email/SĐT đã dùng khi đặt."
          action={<Link className="ui-btn btn-primary" to="/san-pham">Xem sản phẩm</Link>}
        />
        <LinkOrderCard onLinked={() => setTick((t) => t + 1)} />
      </>
    );
  }

  return (
    <>
      <div className="sechd">
        <h1 className="page-h1">Đơn hàng của tôi</h1>
        <Link className="ui-btn btn-ghost ui-btn-sm" to="/tai-khoan">Tài khoản</Link>
      </div>
      <div className="order-list">
        {data.items.map((o) => (
          <Link className="order-row" key={o.id} to={`/tai-khoan/don-hang/${encodeURIComponent(o.code)}`}>
            <div style={{ minWidth: 0 }}>
              <strong className="mono">{o.code}</strong>
              <small style={{ display: 'block', color: 'var(--ink-400)' }}>
                {o.order_date || ''} · {o.items_count != null ? o.items_count + ' sản phẩm · ' : ''}{payMethodVN(o.pay_method)}
              </small>
            </div>
            <div className="order-row-right">
              <Badge tone={TONE(o.status)}>{statusVN(o.status)}</Badge>
              <strong>{fmtVND(o.amount)}</strong>
            </div>
          </Link>
        ))}
      </div>
      {data.meta && data.meta.total > data.items.length ? (
        <p style={{ color: 'var(--ink-400)' }}>Hiển thị {data.items.length}/{data.meta.total} đơn gần nhất.</p>
      ) : null}
    </>
  );
}

export function MyOrderDetail() {
  const { code } = useParams();
  const [o, setO] = useState(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  usePageMeta('Chi tiết đơn ' + code, 'Chi tiết đơn hàng của bạn.');

  useEffect(() => {
    setErr('');
    customerApi.order(code)
      .then(setO)
      .catch((e) => setErr((e && e.message) || 'Không tải được đơn'));
  }, [code, tick]);

  if (err) return <ErrorState heading="Chi tiết đơn" title="Không tải được đơn" description={err} onRetry={() => setTick((t) => t + 1)} />;
  if (!o) return <div className="card"><Skeleton h={28} w="40%" /><Skeleton h={140} style={{ marginTop: 12 }} /></div>;

  return (
    <>
      <p className="crumb"><Link to="/tai-khoan">Tài khoản</Link> / <Link to="/tai-khoan/don-hang">Đơn hàng</Link> / {o.code}</p>
      <div className="card">
        <h1 className="page-h1" style={{ fontSize: 'var(--fs-2xl)' }}>{o.code} <Badge tone={TONE(o.status)}>{statusVN(o.status)}</Badge></h1>
        <p style={{ color: 'var(--ink-400)' }}>{o.order_date || ''} · {payMethodVN(o.pay_method)} · {deliveryTypeVN(o.delivery_type)}</p>

        <div className="line"><span>Tạm tính</span><strong>{fmtVND(o.subtotal == null ? o.amount : o.subtotal)}</strong></div>
        {o.discount ? <div className="line"><span>Giảm giá {o.promo_code ? '(' + o.promo_code + ')' : ''}</span><strong>-{fmtVND(o.discount)}</strong></div> : null}
        {o.ship_fee ? <div className="line"><span>Phí vận chuyển{o.shipping_method ? ' (' + o.shipping_method + ')' : ''}</span><strong>{fmtVND(o.ship_fee)}</strong></div> : null}
        <div className="line"><span>Tổng đơn</span><strong>{fmtVND(o.amount)}</strong></div>
        <div className="line"><span>Đã thanh toán</span><strong>{fmtVND(o.paid)}</strong></div>
        <div className="line"><span>Còn lại</span><strong>{fmtVND(o.remain)}</strong></div>

        <h2 className="ck-h" style={{ marginTop: 'var(--s-4)' }}>Sản phẩm</h2>
        {o.items.map((i) => (
          <div className="line" key={i.sku + i.price}>
            <span>{i.name} × {i.qty}</span>
            <span>{fmtVND(i.price * i.qty)}</span>
          </div>
        ))}

        {o.shipment ? (
          <>
            <h2 className="ck-h" style={{ marginTop: 'var(--s-4)' }}>Vận chuyển</h2>
            <p>{o.shipment.carrier || 'Shop tự giao'} · {statusVN(o.shipment.status)}
              {o.shipment.tracking_code ? <> · mã vận đơn <strong>{o.shipment.tracking_code}</strong></> : null}</p>
          </>
        ) : null}
        {o.note ? <p><strong>Ghi chú:</strong> {o.note}</p> : null}

        {/* Tien do don: API don cua khach tra ve status/fulfillment_status/
            payment_status (su that backend). Khong dung timeline tu ve o day;
            timeline day du theo tung buoc nam o trang tra cuu cong khai. */}
        <h2 className="ck-h" style={{ marginTop: 'var(--s-4)' }}>Trạng thái xử lý</h2>
        <div className="acc-row"><span>Đơn hàng</span><span><Badge tone={TONE(o.status)}>{statusVN(o.status)}</Badge></span></div>
        {o.fulfillment_status ? (
          <div className="acc-row"><span>Giao hàng</span><span>{statusVN(o.fulfillment_status)}</span></div>
        ) : null}
        {o.payment_status ? (
          <div className="acc-row"><span>Thanh toán</span><span>{statusVN(o.payment_status)}</span></div>
        ) : null}
        <div className="acc-row">
          <span>Tra cứu chi tiết</span>
          <Link className="ui-btn btn-ghost ui-btn-sm" to={`/tra-cuu?code=${encodeURIComponent(o.code)}`}>Xem tiến trình đầy đủ →</Link>
        </div>

        <div className="row" style={{ marginTop: 'var(--s-3)' }}>
          <Link className="ui-btn btn-ghost" to="/ho-tro">Cần hỗ trợ?</Link>
        </div>
      </div>
    </>
  );
}
