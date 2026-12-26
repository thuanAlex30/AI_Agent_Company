import {Link} from 'react-router-dom';
import Modal from './ui/Modal.jsx';
import {BasketLines} from './Basket.jsx';
import {useBasket} from '../hooks/useBasket.js';
import {ErrorState} from './ui/States.jsx';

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
    {empty ? <div className="drawer-empty">Giỏ đang trống. <Link onClick={onClose} to="/san-pham">Xem thực đơn</Link></div>
      : basket.loading ? <p role="status">Đang tải giỏ…</p>
      : basket.error ? <ErrorState title="Không tải được giỏ" onRetry={basket.retry}/>
      : <><BasketLines basket={basket} onClose={onClose}/>
        {basket.message && <ErrorState title={basket.message} onRetry={basket.retry}/>}
        {basket.invalid && <Link to="/gio" onClick={onClose}>Kiểm tra mã giảm giá trong giỏ</Link>}</>}
  </Modal>;
}
