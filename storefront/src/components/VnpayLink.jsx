import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';

import {usePayosMode} from '../hooks/usePayos.js';
import {PaymentBrand} from './Payment.jsx';
import Icon from './ui/Icon.jsx';

export default function TrialPayments() {
  const payos = usePayosMode();
  const [mode,setMode] = useState('');
  useEffect(()=>{
    const controller = new AbortController();
    fetch('/api/public/vnpay/config',{signal:controller.signal,cache:'no-store'})
      .then(r=>r.ok ? r.json() : null).then(r=>setMode(r?.data?.mode || '')).catch(()=>{});
    return ()=>controller.abort();
  },[]);
  const vn = ['local','sandbox'].includes(mode);
  if (!vn && payos!=='local') return null;
  return <section className="gateway-choice" aria-label="Thanh toán thử">
    <strong>Thử cổng thanh toán</strong>
    <div>
      {vn && <Link to="/thanh-toan/vnpay" aria-label="Thử thanh toán VNPAY"><PaymentBrand vn/><Icon name="chevronRight" size={16}/></Link>}
      {payos==='local' && <Link data-testid="payos-trial-link" to="/thanh-toan/payos" aria-label="Thử thanh toán payOS"><PaymentBrand/><Icon name="chevronRight" size={16}/></Link>}
    </div>
    <small><Icon name="info" size={15}/>Không trừ tiền, không tạo đơn hàng.</small>
  </section>;
}
