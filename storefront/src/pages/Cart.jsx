import {Link} from 'react-router-dom';
import VnpayLink from '../components/VnpayLink.jsx';
import PayosLink from '../components/PayosLink.jsx';
import {clearCart} from '../store/cart.js';
import {useBasket} from '../hooks/useBasket.js';
import {BasketLines, Totals} from '../components/Basket.jsx';
import {fmtVND} from '../utils/format.js';
import {EmptyState, ErrorState} from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import useStickyCta from '../hooks/useStickyCta.js';
import '../styles/checkout-account.css';

export default function Cart() {
  usePageMeta('Giỏ hàng');
  const basket = useBasket();
  const {target, bar, visible} = useStickyCta(basket.valid);
  const shop = <Link className="ui-btn btn-ghost" to="/san-pham">Xem thực đơn</Link>;
  const count = basket.items.reduce((total, item) => total + item.qty, 0);
  return <div className="cf-page cart-page" data-purchase-bar={visible ? '' : undefined}>
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / Giỏ hàng</nav>
    <header className="shop-page-head"><h1>Giỏ hàng</h1>
      {count > 0 && <p>{count} món · Kiểm tra số lượng trước khi thanh toán.</p>}
    </header>
    {!basket.items.length ? <EmptyState icon="cart" title="Giỏ đang trống" description="Chọn cà phê, trà hoặc bánh để bắt đầu đặt món." action={shop}/>
      : basket.loading ? <p role="status">Đang tải giỏ…</p>
      : basket.error ? <ErrorState title="Không tải được giỏ hàng" onRetry={basket.retry}/>
      : <div className="cart-layout">
        <section className="cart-panel" aria-label="Món trong giỏ hàng">
          <BasketLines basket={basket}/>
          <div className="cart-panel-h">{shop}
            <button type="button" className="ui-btn btn-ghost" onClick={() => { if (window.confirm('Xóa toàn bộ món trong giỏ?')) clearCart(); }}>Xóa giỏ</button>
          </div>
        </section>
        <aside className="cart-summary" aria-labelledby="cart-summary-title">
          <h2 className="purchase-summary-heading" id="cart-summary-title">Đơn của bạn</h2>
          <Totals basket={basket}/>
          {!basket.unavailable && <VnpayLink/>}
          {!basket.unavailable && <PayosLink/>}
          {basket.valid && <Link ref={target} className="ui-btn btn-primary" to="/thanh-toan">Thanh toán</Link>}
        </aside>
        {basket.valid && visible && <div ref={bar} className="cart-sticky">
          <div className="cart-sticky-inner"><div><small>Tạm tính</small><strong>{fmtVND(basket.quote.total)}</strong></div>
            <Link className="ui-btn btn-primary" to="/thanh-toan">Thanh toán</Link>
          </div>
        </div>}
      </div>}
  </div>;
}
