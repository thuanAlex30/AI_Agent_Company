import {Link} from 'react-router-dom';
import {clearCart} from '../store/cart.js';
import {useBasket} from '../hooks/useBasket.js';
import {BasketLines, Totals} from '../components/Basket.jsx';
import {fmtVND} from '../utils/format.js';
import {EmptyState, ErrorState} from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import useStickyCta from '../hooks/useStickyCta.js';

export default function Cart() {
  usePageMeta('Giỏ hàng');
  const basket = useBasket();
  const {target, bar, visible} = useStickyCta(basket.valid);
  const shop = <Link className="ui-btn btn-ghost" to="/san-pham">Xem thực đơn</Link>;
  const pay = <Link className="ui-btn btn-primary" to="/thanh-toan">Thanh toán</Link>;
  const count = basket.items.reduce((total, item) => total + item.qty, 0);
  return <div className="cf-page cart-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / Giỏ hàng</nav>
    <header className="shop-page-head"><h1>Giỏ hàng</h1>
      {count > 0 && <p>{count} món · Kiểm tra số lượng trước khi thanh toán.</p>}
    </header>
    {!basket.items.length ? <EmptyState icon="cart" title="Giỏ đang trống" description="Chọn cà phê, trà hoặc bánh để bắt đầu đặt món." action={shop}/>
      : basket.loading ? <p role="status">Đang tải giỏ…</p>
      : basket.error ? <ErrorState title="Không tải được giỏ hàng" onRetry={basket.retry}/>
      : <div className="cart-layout">
        <section className="cart-panel">
          <BasketLines basket={basket}/>
          <div className="cart-panel-h">{shop}
            <button className="ui-btn btn-ghost" onClick={() => { if (window.confirm('Xóa toàn bộ món trong giỏ?')) clearCart(); }}>Xóa giỏ</button>
          </div>
        </section>
        <aside className="cart-summary" ref={target}>
          <h2>Đơn của bạn</h2>
          <Totals basket={basket}/>
          <div>{basket.valid && pay}</div>
        </aside>
        {basket.valid && visible && <div ref={bar} className="cart-sticky">
          <div className="cart-sticky-inner"><strong>{fmtVND(basket.quote.total)}</strong>{pay}</div>
        </div>}
      </div>}
  </div>;
}
