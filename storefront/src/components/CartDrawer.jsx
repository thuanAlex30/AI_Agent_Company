// components/CartDrawer.jsx — Drawer tom tat gio dung chung cho header marketing va header cafe.
//
// Truoc day drawer chi hien SKU + so luong: khach khong biet minh da chon mon gi.
// Gio hien thumbnail, ten mon, so luong va don gia lay tu catalog THAT
// (getProductsBySkus). Tong tien van do server tinh o trang Gio/Checkout:
// o day KHONG tu cong tien de khong bao gio hien con so sai.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Modal from './ui/Modal.jsx';
import ProductMedia from './ProductMedia.jsx';
import QuantityInput from './ui/QuantityInput.jsx';
import Icon from './ui/Icon.jsx';
import { getCart, setQty, cartCount } from '../store/cart.js';
import { getProductsBySkus } from '../services/api.js';
import { fmtVND } from '../utils/format.js';

export default function CartDrawer({ open, onClose }) {
  const [lines, setLines] = useState(() => getCart());
  const [info, setInfo] = useState(new Map());

  useEffect(() => {
    const sync = () => setLines(getCart());
    sync();
    if (!open) return undefined;
    window.addEventListener('bizops-cart', sync);
    return () => window.removeEventListener('bizops-cart', sync);
  }, [open]);

  // Chi goi API khi drawer mo (khong tai catalog o moi trang chi vi co drawer).
  useEffect(() => {
    if (!open || !lines.length) return undefined;
    let alive = true;
    getProductsBySkus(lines.map((l) => l.sku))
      .then((m) => { if (alive) setInfo(m); })
      .catch(() => { /* drawer la phu: loi mang khong duoc lam hong trang */ });
    return () => { alive = false; };
  }, [open, lines]);

  const count = cartCount();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Giỏ hàng"
      variant="drawer"
      labelledBy="cart-drawer-title"
      footer={(
        <div className="drawer-foot">
          <Link className="ui-btn btn-ghost" to="/gio" onClick={onClose}>Xem giỏ đầy đủ</Link>
          <Link className="ui-btn btn-primary" to="/thanh-toan" onClick={onClose}>Thanh toán →</Link>
        </div>
      )}
    >
      {!lines.length ? (
        <div className="drawer-empty">
          <span className="drawer-empty-ico" aria-hidden="true"><Icon name="cart" size={26} /></span>
          <p>Giỏ đang trống.</p>
          <Link className="ui-btn btn-ghost ui-btn-sm" to="/san-pham" onClick={onClose}>Xem thực đơn</Link>
        </div>
      ) : (
        <>
          <p className="drawer-meta">{count} sản phẩm · {lines.length} món</p>
          <ul className="drawer-lines">
            {lines.map((l) => {
              const p = info.get(l.sku);
              return (
                <li key={l.sku} className="drawer-line">
                  <span className="drawer-line-thumb">
                    <ProductMedia p={p || { sku: l.sku }} ratio="thumb" />
                  </span>
                  <span className="drawer-line-body">
                    <Link to={p?.slug ? `/san-pham/${p.slug}` : '/gio'} onClick={onClose} className="drawer-line-name">
                      {p ? p.name : l.sku}
                    </Link>
                    <span className="drawer-line-price">{p ? fmtVND(p.price) : 'Đang tải…'}</span>
                  </span>
                  <span className="drawer-line-right">
                    <QuantityInput value={Number(l.qty)} min={0} max={100} label={`Số lượng ${p ? p.name : l.sku}`} onChange={(v) => setQty(l.sku, v)} />
                    <button type="button" className="icon-btn" aria-label={`Xóa ${p ? p.name : l.sku}`} onClick={() => setQty(l.sku, 0)}>
                      <Icon name="trash" size={15} />
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="drawer-note">Giá và tổng tiền do hệ thống tính ở bước thanh toán.</p>
        </>
      )}
    </Modal>
  );
}
