// pages/DemoFb.jsx — Khu demo F&B: cua hang BizOps Café + nhan ro day la du lieu minh hoa.
//
// Noi dung thuong mai nam o Home.jsx (dung chung cho ca cua hang that), con trang
// nay chi them lop nhan "demo" de khong lan at dinh vi BizOps AI. Khong nhan ban
// mot ban giao dien thu hai.
import { Link } from 'react-router-dom';
import Home from './Home.jsx';

export default function DemoFb({ toast }) {
  return (
    <>
      <p className="crumb"><Link to="/">BizOps AI</Link> / BizOps Café</p>
      <div className="alert" role="note" style={{ marginBottom: 'var(--s-4)', display: 'flex', gap: 'var(--s-2)', alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>Khu demo F&amp;B — dữ liệu minh hoạ.</strong>
        <span>Luồng đặt món → tồn kho → công nợ → tra cứu chạy thật trên hệ thống BizOps AI, nhưng mặt hàng và đơn là dữ liệu demo, không phải cửa hàng thương mại đang hoạt động.</span>
        <Link className="ui-btn btn-ghost ui-btn-sm" to="/">Về trang BizOps AI →</Link>
      </div>
      <Home
        toast={toast}
        pageTitle="BizOps Café (demo F&B)"
        pageDesc="Cà phê, trà, bánh và combo trong khu demo F&B của BizOps AI. Dữ liệu minh hoạ, luồng đặt hàng thật."
      />
    </>
  );
}
