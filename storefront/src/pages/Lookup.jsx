import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { lookupByToken, lookupOrder } from '../services/api.js';
import { fmtVND, statusVN, payMethodVN, deliveryTypeVN, normalizePhoneVN } from '../utils/format.js';
import Field, { Input } from '../components/ui/Field.jsx';
import Button from '../components/ui/Button.jsx';
import Badge from '../components/ui/Badge.jsx';
import Icon from '../components/ui/Icon.jsx';
import VietQrBox from '../components/VietQrBox.jsx';
import { ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const STEPS = [
  { key: 'received', label: 'Đã đặt' },
  { key: 'approved', label: 'Đã xác nhận' },
  { key: 'making', label: 'Đang chuẩn bị' },
  { key: 'shipping', label: 'Đang giao' },
  { key: 'done', label: 'Hoàn tất' },
];

const STATUS_VN = {
  pending: 'Chờ duyệt', pending_approval: 'Đang chờ duyệt', approved: 'Đã duyệt',
  in_progress: 'Đang chuẩn bị', paid: 'Đã thanh toán', partial: 'Đã thanh toán một phần',
  done: 'Hoàn tất', cancelled: 'Đã hủy', rejected: 'Đã bị từ chối', refunded: 'Đã hoàn tiền',
};

export default function Lookup({ toast }) {
  const [sp] = useSearchParams();
  const [code, setCode] = useState(sp.get('code') || '');
  const [contact, setContact] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const reqRef = useRef(0); // chong stale response ghi de ket qua moi

  usePageMeta('Tra cứu đơn hàng', 'Tra cứu đơn bằng mã đơn và SĐT/email đã dùng khi đặt — bảo mật 2 yếu tố.');

  // Token tra cuu chi doc tu sessionStorage (khong nam trong URL)
  useEffect(() => {
    const c = sp.get('code');
    if (!c) return;
    setCode(c);
    let tok = '';
    try { tok = sessionStorage.getItem('bizops-lookup:' + c) || ''; } catch {}
    if (!tok) return;
    const seq = ++reqRef.current;
    setBusy(true); setData(null); setNotFound(false);
    // Token het han / khong hop le: khong im lang, khong giu du lieu cu.
    // (van dung thong bao chung de khong tiet lo su ton tai cua don).
    lookupByToken(c, tok)
      .then((d) => { if (seq === reqRef.current) setData(d); })
      .catch(() => { if (seq === reqRef.current) { setData(null); setNotFound(true); } })
      .finally(() => { if (seq === reqRef.current) setBusy(false); });
  }, [sp]);

  async function submit(e) {
    e && e.preventDefault();
    if (!code.trim() || !contact.trim()) {
      toast && toast.info('Nhập đủ mã đơn + SĐT/email');
      return;
    }
    const seq = ++reqRef.current;
    setBusy(true); setData(null); setNotFound(false);
    try {
      const d = await lookupOrder(code.trim(), normalizePhoneVN(contact.trim()));
      if (seq !== reqRef.current) return; // response cu khong ghi de ket qua moi
      setData(d);
    } catch (ex) {
      if (seq !== reqRef.current) return;
      // Khong tiet lo don ton tai hay khong — thong bao chung
      setNotFound(true);
      toast && toast.error('Không tìm thấy đơn (kiểm tra mã + SĐT/email)');
    } finally {
      if (seq === reqRef.current) setBusy(false);
    }
  }

  const cur = data?.timeline?.current;
  // Backend tra ve `timeline.steps[{key, done}]` la su that nghiep vu (giao hang
  // va thanh toan la hai truc doc lap). Dung dung co `done` do, khong tu suy ra
  // tu mot chi so `current` o frontend.
  const doneMap = new Map((data?.timeline?.steps || []).map((s) => [s.key, !!s.done]));
  const curIdx = STEPS.findIndex((s) => s.key === cur);

  return (
    <div className="cf-page cafe-scope">
      <div className="sechd">
        <h1 className="cart-head-h">Tra cứu đơn</h1>
        <span className="cart-head-meta">Bảo mật 2 yếu tố</span>
      </div>

      <div className="lookup-plane">
        <div className="lookup-intro">
          <p className="lookup-lead">
            Nhập mã đơn kèm SĐT hoặc email đã dùng khi đặt. Chúng tôi đối chiếu cả hai yếu tố
            trước khi hiển thị bất kỳ thông tin nào.
          </p>
          <ul className="lookup-facts">
            <li><Icon name="shield" size={15} /> Không tiết lộ đơn có tồn tại hay không</li>
            <li><Icon name="clock" size={15} /> Trạng thái cập nhật theo thời gian thực</li>
            <li><Icon name="wallet" size={15} /> Thanh toán còn thiếu hiện ngay tại đây</li>
          </ul>
        </div>

        <form className="lookup-form" onSubmit={submit}>
          <Field label="Mã đơn" required hint="Ví dụ: DHW-2026-000123">
            <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="DHW-…" autoComplete="off" />
          </Field>
          <Field label="SĐT hoặc email đã đặt" required hint="Phải khớp với thông tin trong đơn">
            <Input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="09xxxxxxxx hoặc email" autoComplete="off" />
          </Field>
          <Button type="submit" loading={busy} disabled={busy} icon="search">
            {busy ? 'Đang tra cứu…' : 'Tra cứu'}
          </Button>
          <small style={{ color: 'var(--ink-400)' }}>
            Sai 1 trong 2 yếu tố đều trả “không tìm thấy” — không tiết lộ đơn có tồn tại hay không.
          </small>
        </form>
      </div>

      {notFound && !data ? (
        <ErrorState
          title="Không tìm thấy đơn"
          description="Kiểm tra lại mã đơn và SĐT/email đã dùng khi đặt."
          onRetry={() => setNotFound(false)}
          retryLabel="Tra cứu lại"
        />
      ) : null}

      {data ? (
        <div className="lookup-result">
          {/* heading-order (WCAG): trang co <h1> nen tieu de don phai la <h2> */}
          <div className="lookup-result-head">
            <h2 className="lookup-code">{data.code}</h2>
            <Badge tone={data.status === 'done' ? 'ok' : data.status === 'cancelled' ? 'err' : 'info'}>
              {STATUS_VN[data.status] || data.status}
            </Badge>
          </div>

          <dl className="lookup-figures">
            <div><dt>Tổng đơn</dt><dd>{fmtVND(data.amount)}</dd></div>
            <div><dt>Đã thanh toán</dt><dd>{fmtVND(data.paid)}</dd></div>
            <div><dt>Còn lại</dt><dd className={data.remain > 0 ? 'is-due' : ''}>{fmtVND(data.remain)}</dd></div>
            {data.order_date ? <div><dt>Ngày đặt</dt><dd>{data.order_date}</dd></div> : null}
          </dl>

          {(data.pay_method || data.delivery_type) ? (
            <p className="lookup-meta">
              {data.pay_method ? <>Thanh toán: <strong>{payMethodVN(data.pay_method)}</strong></> : null}
              {data.pay_method && data.delivery_type ? ' · ' : ''}
              {data.delivery_type ? <>Nhận hàng: <strong>{deliveryTypeVN(data.delivery_type)}</strong></> : null}
            </p>
          ) : null}
          {data.awaiting_approval ? (
            <div className="alert" role="status">Đơn hàng đang chờ duyệt, chưa cần thanh toán. Shop sẽ thông báo khi đơn được duyệt.</div>
          ) : data.remain > 0 ? (
            <>
              <div className="alert">Còn {fmtVND(data.remain)} cần thanh toán.</div>
              {data.pay_method === 'bank' ? <VietQrBox vietqr={data.vietqr} code={data.code} amount={data.remain} /> : null}
              {data.pay_method === 'cash' ? <div className="alert">COD: shipper thu tiền mặt khi giao.</div> : null}
            </>
          ) : (
            <div className="alert ok">Đã thanh toán đủ. Đơn đi làm/giao ngay.</div>
          )}

          {data.timeline?.cancelled ? (
            <div className="alert">Đơn {STATUS_VN[data.timeline.current] || statusVN(data.timeline.current)}.</div>
          ) : (
            <ol className="order-timeline">
              {STEPS.map((s, i) => {
                const done = doneMap.size ? doneMap.get(s.key) : i <= curIdx;
                const isCurrent = s.key === cur && !done;
                return (
                  <li key={s.key} className={done ? 'is-done' : isCurrent ? 'is-current' : ''}>
                    <span className="dot" aria-hidden="true">{done ? <Icon name="check" size={12} /> : null}</span>
                    <span>
                      <strong>{s.label}</strong>
                      <small>{done ? 'Đã hoàn tất' : isCurrent ? 'Đang thực hiện' : 'Chưa tới bước này'}</small>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}

          {data.timeline?.awaiting_payment ? (
            <div className="alert" role="status">Đơn đã giao nhưng chưa thanh toán đủ.</div>
          ) : null}

          {data.shipment ? (
            <p>Vận chuyển: {data.shipment.carrier || 'shop tự giao'} · {statusVN(data.shipment.status)} · phí {fmtVND(data.shipment.ship_fee)}</p>
          ) : null}

          <Link className="ui-btn btn-ghost" to="/ho-tro">Cần hỗ trợ đơn này?</Link>
        </div>
      ) : null}
    </div>
  );
}
