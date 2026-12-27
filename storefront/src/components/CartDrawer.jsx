import {Link} from 'react-router-dom';
import Modal from './ui/Modal.jsx';
import {BasketLines, Totals} from './Basket.jsx';
import {useBasket} from '../hooks/useBasket.js';
import {EmptyState, ErrorState} from './ui/States.jsx';
import '../styles/checkout-account.css';

export default function CartDrawer({open, onClose}) {
  return open ? <Contents onClose={onClose}/> : null;
}
function Contents({onClose}) {
  const basket = useBasket();
  const empty = !basket.items.length;
  return <Modal open onClose={onClose} title="Giỏ hàng" variant="drawer" labelledBy="cart-drawer-title"
    footer={!empty && <div className="drawer-foot">
      <Link className="ui-btn btn-ghost" to="/gio" onClick={onClose}>Xem giỏ</Link>
      {basket.valid && <Link className="ui-btn btn-primary" to="/thanh-toan" onClick={onClose}>Thanh toán</Link>}
    </div>}>
    {empty ? <EmptyState icon="cart" title="Giỏ đang trống" action={<Link className="ui-btn btn-primary" onClick={onClose} to="/san-pham">Xem thực đơn</Link>}/>
      : basket.loading ? <p className="purchase-note" role="status">Đang tải giỏ…</p>
      : basket.error ? <ErrorState title="Không tải được giỏ" onRetry={basket.retry}/>
      : <><BasketLines basket={basket} onClose={onClose}/>
        <section className="purchase-drawer-summary" aria-labelledby="cart-drawer-summary">
          <h3 className="purchase-summary-heading" id="cart-drawer-summary">Tóm tắt đơn</h3>
          <Totals basket={basket} showCoupon={false} onClose={onClose}/>
          {basket.invalid && <Link className="ui-btn btn-ghost" to="/gio" onClick={onClose}>Kiểm tra mã giảm giá</Link>}
        </section></>}
  </Modal>;
}
