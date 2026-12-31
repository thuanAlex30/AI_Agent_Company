import {Link} from 'react-router-dom';
import {useCreatePayos, usePayosMode} from '../hooks/usePayos.js';
import {PAYOS_PATH} from '../services/payos.js';
import {fmtVND} from '../utils/format.js';
import Button from './ui/Button.jsx';
import Icon from './ui/Icon.jsx';
import '../styles/payos.css';

export default function PayosLink() {
  const mode = usePayosMode();
  if (mode !== 'local') return null;
  return <div className="payos-entry payos-entry--trial">
    <Link className="ui-btn btn-ghost" to={PAYOS_PATH} data-testid="payos-trial-link">
      <Icon name="wallet" size={18}/> Thử thanh toán payOS
    </Link>
    <small>Phiên mô phỏng · Không trừ tiền hoặc đặt đơn.</small>
  </div>;
}

export function PayosOrderAction({code, amount, token, disabled}) {
  const mode = usePayosMode(Boolean(token));
  const {start, busy, error} = useCreatePayos({token});
  if (mode !== 'live' || !token || !Number.isSafeInteger(amount) || amount < 1) return null;
  return <div className="payos-entry payos-entry--order">
    <div>
      <strong>Chuyển khoản qua payOS</strong>
      <p>Quét VietQR trên trang payOS để thanh toán cho đơn này.</p>
    </div>
    <Button icon="wallet" loading={busy} disabled={disabled}
      onClick={() => start({code, expectedTotal: amount})} data-testid="payos-live-create">
      Thanh toán {fmtVND(amount)} qua payOS
    </Button>
    {error && <p className="alert err" role="alert">{error}</p>}
  </div>;
}
