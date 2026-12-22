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
import { Skeleton } from '../../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../../components/ui/States.jsx';

const TONE = (s) => (s === 'done' || s === 'delivered' ? 'ok' : s === 'cancelled' || s === 'rejected' ? 'err' : 'info');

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
      <EmptyState
        heading="Đơn hàng của tôi"
        icon="receipt"
        title="Chưa có đơn nào"
        description="Đơn đặt khi đang đăng nhập sẽ xuất hiện ở đây. Đơn mua trước đây có thể liên kết bằng mã đơn + thông tin xác minh."
        action={<Link className="ui-btn btn-primary" to="/san-pham">Xem sản phẩm</Link>}
      />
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
            <div>
              <strong>{o.code}</strong>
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

        <div className="row" style={{ marginTop: 'var(--s-3)' }}>
          <Link className="ui-btn btn-ghost" to={`/tra-cuu?code=${encodeURIComponent(o.code)}`}>Tra cứu công khai</Link>
          <Link className="ui-btn btn-ghost" to="/ho-tro">Cần hỗ trợ?</Link>
        </div>
      </div>
    </>
  );
}
