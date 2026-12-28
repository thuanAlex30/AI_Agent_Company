import { useState } from 'react';
import { fmtVND, wholeVND } from '../utils/format.js';
import Icon from './ui/Icon.jsx';

/**
 * [U6] Khối VietQR thật: chỉ render khi backend trả vietqr.configured.
 * COD/ví/đơn chờ duyệt KHÔNG có khối này. Chưa cấu hình tài khoản →
 * hiện hướng dẫn chuyển khoản bằng nội dung mã đơn, không bịa ảnh QR.
 */
export default function VietQrBox({ vietqr, code, amount, onCopy, copied }) {
  const [failedUrl, setFailedUrl] = useState('');
  if (!vietqr) return null;
  const amt = wholeVND(vietqr.amount ?? amount);
  if (amt == null || amt <= 0n || amt !== wholeVND(amount) || !vietqr.configured) return null;
  const canShowQr = vietqr.qr_url && failedUrl !== vietqr.qr_url;
  const reference = vietqr.content || code;
  return (
    <section className="paybox vietqr-box" aria-label="Hướng dẫn thanh toán VietQR">
      <h3 className="vietqr-heading"><Icon name="qr" size={19} />Thanh toán chuyển khoản</h3>
      <div className="vietqr-content">
        {canShowQr && <img src={vietqr.qr_url} alt={`Mã VietQR thanh toán ${fmtVND(amt)} cho đơn ${code || vietqr.content}`}
          width="220" height="220" loading="lazy" onError={() => setFailedUrl(vietqr.qr_url)} />}
        <div>
          {!canShowQr && <p className="purchase-note" role="status">Nhập thông tin bên dưới trong ứng dụng ngân hàng.</p>}
          <dl className="purchase-details">
            <div><dt>Mã ngân hàng</dt><dd>{vietqr.bank_bin}</dd></div>
            <div><dt>Số tài khoản</dt><dd>{vietqr.account_no}</dd></div>
            {vietqr.account_name && <div><dt>Chủ tài khoản</dt><dd>{vietqr.account_name}</dd></div>}
            <div><dt>Số tiền</dt><dd>{fmtVND(amt)}</dd></div>
            <div><dt>Nội dung chuyển khoản</dt><dd>{reference}</dd></div>
          </dl>
          {onCopy && <div className="purchase-actions">
            <button type="button" className="ui-btn btn-ghost" onClick={() => onCopy(vietqr.account_no)}>
              Sao chép số tài khoản
            </button>
            {reference && (
            <button type="button" className="ui-btn btn-ghost" onClick={() => onCopy(reference)}>
              {copied ? 'Đã sao chép' : 'Sao chép nội dung'}
            </button>
            )}
          </div>}
        </div>
      </div>
      <p className="purchase-note">Sau khi chuyển khoản, hãy cập nhật trạng thái đơn.</p>
    </section>
  );
}
