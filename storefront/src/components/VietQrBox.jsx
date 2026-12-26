import { fmtVND } from '../utils/format.js';

/**
 * [U6] Khối VietQR thật: chỉ render khi backend trả vietqr.configured.
 * COD/ví/đơn chờ duyệt KHÔNG có khối này. Chưa cấu hình tài khoản →
 * hiện hướng dẫn chuyển khoản bằng nội dung mã đơn, không bịa ảnh QR.
 */
export default function VietQrBox({ vietqr, code, amount, onCopy, copied }) {
  if (!vietqr) return null;
  const amt = Number(vietqr.amount ?? amount ?? 0);
  if (!(amt > 0) || amt !== Number(amount) || !vietqr.configured) return null;
  return (
    <div className="paybox vietqr-box">
      <p style={{ marginTop: 0 }}><strong>Quét VietQR để thanh toán</strong></p>
      {vietqr.qr_url ? (
        <img src={vietqr.qr_url} alt={`Mã VietQR thanh toán ${fmtVND(amt)} cho đơn ${code || vietqr.content}`}
          width="220" height="220" loading="lazy" onError={e => {e.currentTarget.hidden = true;}} />
      ) : null}
      <div className="line"><span>Mã ngân hàng</span><strong>{vietqr.bank_bin}</strong></div>
      <div className="line"><span>Số tài khoản</span><strong>{vietqr.account_no}</strong></div>
      {vietqr.account_name ? <div className="line"><span>Chủ tài khoản</span><strong>{vietqr.account_name}</strong></div> : null}
      <div className="line"><span>Số tiền</span><strong>{fmtVND(amt)}</strong></div>
      <div className="line">
        <span>Nội dung chuyển khoản</span>
        <strong>{vietqr.content || code}</strong>
      </div>
      {onCopy ? (
        <button type="button" className="ui-btn btn-ghost ui-btn-sm" onClick={() => onCopy(vietqr.content || code)}>
          {copied ? 'Đã sao chép' : 'Sao chép nội dung'}
        </button>
      ) : null}
      <p style={{ color: 'var(--ink-400)', fontSize: 'var(--fs-sm)' }}>
        Sau khi chuyển khoản, hãy cập nhật trạng thái đơn.
      </p>
    </div>
  );
}
