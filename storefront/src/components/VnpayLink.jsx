import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';

export default function VnpayLink() {
  const [mode,setMode] = useState('');
  useEffect(()=>{
    const controller = new AbortController();
    fetch('/api/public/vnpay/config',{signal:controller.signal,cache:'no-store'})
      .then(r=>r.ok ? r.json() : null).then(r=>setMode(r?.data?.mode || '')).catch(()=>{});
    return ()=>controller.abort();
  },[]);
  if (!['local','sandbox'].includes(mode)) return null;
  return <div className="vn-link">
    <Link className="ui-btn btn-ghost" to="/thanh-toan/vnpay">Thử thanh toán VNPAY</Link>
    <small>{mode==='local'?'Mô phỏng nội bộ':'VNPAY Sandbox'} · Không trừ tiền, không đặt hàng.</small>
  </div>;
}
