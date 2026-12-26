// pages/account/MyOrders.jsx — lich su don + chi tiet don cua CHINH khach dang nhap.
// Khong co du lieu ca nhan nao trong URL: quyen so huu kiem tra o backend
// (WHERE customer_account_id = tai khoan trong token).
import { useEffect, useState } from 'react';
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
    return <p className="acc-note">{info}</p>;
  }

  return (
    <form className="acc-link-form" onSubmit={stage === 'sent' ? confirm : sendOtp}>
      <h2 className="acc-section-h">Liên kết đơn đã mua</h2>
      <p className="acc-note">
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

  const [offset, setOffset] = useState(0);
  useEffect(() => {
    let live = true;
    setErr(''); setData(null);
    customerApi.orders('limit=20&offset=' + offset).then(result => {
      if (!live) return;
      if (!result.items.length && offset) setOffset(0);
      else setData(result);
    }).catch(e => { if (live) setErr(e.message || 'Không tải được đơn hàng'); });
    return () => {live = false;};
  }, [tick,offset]);

  if (err) return <div className="cf-page cafe-scope"><ErrorState heading="Đơn hàng của tôi" title="Không tải được đơn hàng" description={err} onRetry={() => setTick((t) => t + 1)} /></div>;
  if (!data) return <div className="cf-page cafe-scope"><div className="skel-stack"><Skeleton h={24} w="35%" /><Skeleton h={90} style={{ marginTop: 12 }} /></div></div>;
  if (!data.items.length) {
    return (
      <div className="cf-page cafe-scope">
        <EmptyState
          heading="Đơn hàng của tôi"
          icon="receipt"
          title="Chưa có đơn nào"
          description="Đơn đặt khi đang đăng nhập sẽ xuất hiện ở đây. Đơn mua trước đây có thể liên kết bằng mã đơn + mã xác minh gửi tới email/SĐT đã dùng khi đặt."
          action={<Link className="ui-btn btn-primary" to="/san-pham">Xem sản phẩm</Link>}
        />
        <LinkOrderCard onLinked={() => setTick((t) => t + 1)} />
      </div>
    );
  }

  return (
    <div className="cf-page cafe-scope">
      <header className="cat-head">
        <div className="cat-head-copy">
          <h1 className="page-h1">Đơn hàng của tôi</h1>
          <p className="cat-head-meta">
            {data.meta && data.meta.total ? `${data.meta.total} đơn` : 'Lịch sử đơn đã đặt bằng tài khoản của bạn'}
            {data.meta && data.meta.total > data.items.length ? ` · ${offset+1}–${offset+data.items.length}` : ''}
          </p>
        </div>
        <Link className="ui-btn btn-ghost ui-btn-sm" to="/tai-khoan">Tài khoản</Link>
      </header>
      <div className="order-list">
        {data.items.map((o) => (
          <Link className="order-row" key={o.id} to={`/tai-khoan/don-hang/${encodeURIComponent(o.code)}`}>
            <div style={{ minWidth: 0 }}>
              <strong className="mono">{o.code}</strong>
              <small style={{ display: 'block', color: 'var(--ink-400)' }}>
                {o.order_date ? new Date(o.order_date).toLocaleDateString('vi-VN') : ''} · {o.items_count != null ? o.items_count + ' sản phẩm · ' : ''}{payMethodVN(o.pay_method)}
              </small>
            </div>
            <div className="order-row-right">
              <Badge tone={TONE(o.status)}>{statusVN(o.status)}</Badge>
              <strong>{fmtVND(o.amount)}</strong>
            </div>
          </Link>
        ))}
      </div>
      {data.meta?.total > 20 && <nav className="pager" aria-label="Lịch sử đơn hàng">
        <Button variant="ghost" disabled={!offset} onClick={() => setOffset(offset-20)}>Trang trước</Button>
        <Button disabled={offset + data.items.length >= data.meta.total} onClick={() => setOffset(offset+20)}>Trang sau</Button>
      </nav>}
      <LinkOrderCard onLinked={() => {setOffset(0); setTick(t=>t+1);}} />
    </div>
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
    let live = true;
    setO(null);
    customerApi.order(code).then(value => { if (live) setO(value); })
      .catch(e => { if (live) setErr(e.message || 'Không tải được đơn'); });
    return () => {live = false;};
  }, [code, tick]);

  if (err) return <div className="cf-page cafe-scope"><ErrorState heading="Chi tiết đơn" title="Không tải được đơn" description={err} onRetry={() => setTick((t) => t + 1)} /></div>;
  if (!o) return <div className="cf-page cafe-scope"><div className="skel-stack"><Skeleton h={28} w="40%" /><Skeleton h={140} style={{ marginTop: 12 }} /></div></div>;

  return (
    <div className="cf-page cafe-scope">
      <p className="crumb"><Link to="/tai-khoan">Tài khoản</Link> / <Link to="/tai-khoan/don-hang">Đơn hàng</Link> / {o.code}</p>
      <article className="order-sheet">
        <header className="order-sheet-head">
          <h1 className="order-sheet-code">{o.code}</h1>
          <Badge tone={TONE(o.status)}>{statusVN(o.status)}</Badge>
        </header>
        <p className="order-sheet-meta">{o.order_date ? new Date(o.order_date).toLocaleDateString('vi-VN') : ''} · {payMethodVN(o.pay_method)} · {deliveryTypeVN(o.delivery_type)}</p>

        <dl className="order-sheet-figures">
          <div><dt>Tạm tính</dt><dd>{fmtVND(o.subtotal == null ? o.amount : o.subtotal)}</dd></div>
          {o.discount ? <div><dt>Giảm giá{o.promo_code ? ' (' + o.promo_code + ')' : ''}</dt><dd>−{fmtVND(o.discount)}</dd></div> : null}
          {o.ship_fee ? <div><dt>Phí vận chuyển{o.shipping_method ? ' (' + o.shipping_method + ')' : ''}</dt><dd>{fmtVND(o.ship_fee)}</dd></div> : null}
          <div className="is-strong"><dt>Tổng đơn</dt><dd>{fmtVND(o.amount)}</dd></div>
          <div><dt>Đã thanh toán</dt><dd>{fmtVND(o.paid)}</dd></div>
          {o.held_amount > 0 && <div><dt>Đã nhận chờ đối soát</dt><dd>{fmtVND(o.held_amount)}</dd></div>}
          <div><dt>Còn lại</dt><dd className={o.remain > 0 ? 'is-due' : ''}>{fmtVND(o.remain)}</dd></div>
        </dl>

        <h2 className="acc-section-h">Sản phẩm</h2>
        <ul className="order-sheet-items">
          {o.items.map((i) => (
            <li key={i.sku + i.price}>
              <span>{i.name} <span className="order-sheet-qty">× {i.qty}</span></span>
              <span className="order-sheet-amt">{fmtVND(i.price * i.qty)}</span>
            </li>
          ))}
        </ul>

        {o.shipment ? (
          <>
            <h2 className="acc-section-h">Vận chuyển</h2>
            <p className="acc-note">{o.shipment.carrier || 'Shop tự giao'} · {statusVN(o.shipment.status)}
              {o.shipment.tracking_code ? <> · mã vận đơn <strong>{o.shipment.tracking_code}</strong></> : null}</p>
          </>
        ) : null}
        {o.note ? <p className="acc-note"><strong>Ghi chú:</strong> {o.note}</p> : null}

        {/* Tien do don: API don cua khach tra ve status/fulfillment_status/
            payment_status (su that backend). Khong dung timeline tu ve o day;
            timeline day du theo tung buoc nam o trang tra cuu cong khai. */}
        <h2 className="acc-section-h">Trạng thái xử lý</h2>
        <div className="acc-row"><span>Đơn hàng</span><span><Badge tone={TONE(o.status)}>{statusVN(o.status)}</Badge></span></div>
        {o.fulfillment_status ? (
          <div className="acc-row"><span>{o.delivery_type === 'pickup' ? 'Nhận tại quán' : 'Giao hàng'}</span><span>{statusVN(o.fulfillment_status)}</span></div>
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
      </article>
    </div>
  );
}
