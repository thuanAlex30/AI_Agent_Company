import { useState } from 'react';
import { fmtVND } from '../utils/format.js';
import Icon from './ui/Icon.jsx';

/**
 * [U6] Khối VietQR thật: chỉ render khi backend trả vietqr.configured.
 * COD/ví/đơn chờ duyệt KHÔNG có khối này. Chưa cấu hình tài khoản →
 * hiện hướng dẫn chuyển khoản bằng nội dung mã đơn, không bịa ảnh QR.
 */
export default function VietQrBox({ vietqr, code, amount, onCopy, copied }) {
  const [failedUrl, setFailedUrl] = useState('');
  if (!vietqr) return null;
  const amt = Number(vietqr.amount ?? amount ?? 0);
  if (!(amt > 0) || amt !== Number(amount) || !vietqr.configured) return null;
  const canShowQr = vietqr.qr_url && failedUrl !== vietqr.qr_url;
  const reference = vietqr.content || code;
  return (
    <section className="paybox vietqr-box" aria-label="Hướng dẫn thanh toán VietQR">
      <p className="vietqr-heading"><Icon name="qr" size={19} /><strong>Thanh toán chuyển khoản</strong></p>
      <div className="vietqr-content">
      {canShowQr ? (
        <img src={vietqr.qr_url} alt={`Mã VietQR thanh toán ${fmtVND(amt)} cho đơn ${code || vietqr.content}`}
          width="220" height="220" loading="lazy" onError={() => setFailedUrl(vietqr.qr_url)} />
      ) : <p role="status">Mã QR chưa hiển thị. Dùng thông tin chuyển khoản bên dưới.</p>}
      <div>
      <div className="line"><span>Mã ngân hàng</span><strong>{vietqr.bank_bin}</strong></div>
      <div className="line"><span>Số tài khoản</span><strong>{vietqr.account_no}</strong></div>
      {vietqr.account_name ? <div className="line"><span>Chủ tài khoản</span><strong>{vietqr.account_name}</strong></div> : null}
      <div className="line"><span>Số tiền</span><strong>{fmtVND(amt)}</strong></div>
      <div className="line">
        <span>Nội dung chuyển khoản</span>
        <strong>{reference}</strong>
      </div>
      {onCopy && reference ? (
        <button type="button" className="ui-btn btn-ghost ui-btn-sm" onClick={() => onCopy(reference)}>
          {copied ? 'Đã sao chép' : 'Sao chép nội dung'}
        </button>
      ) : null}
      </div>
      </div>
      <p style={{ color: 'var(--ink-400)', fontSize: 'var(--fs-sm)' }}>
        Sau khi chuyển khoản, hãy cập nhật trạng thái đơn.
      </p>
    </section>
  );
}
