import {useState} from 'react';
import {Link} from 'react-router-dom';
import {removeRow, setQty, setCoupon, stepQty, useCartGeneration} from '../store/cart.js';
import {fmtVND} from '../utils/format.js';
import ProductMedia from './ProductMedia.jsx';
import Icon from './ui/Icon.jsx';
import QuantityInput from './ui/QuantityInput.jsx';
import {useToast} from './ui/Toast.jsx';

export function BasketLines({basket, onClose}) {
  const toast = useToast();
  const generation = useCartGeneration();
  return <ul className="basket-lines">{basket.rows.map(row => {
    const line = basket.lines?.get(row.sku);
    const max = row.max_quantity ?? 100;
    const out = row.missing || row.stock === 'out_of_stock' || max < 1;
    return <li className="basket-row" key={`${generation}:${row.sku}`}>
      <ProductMedia ratio="thumb" p={row}/>
      <div className="basket-item-name">{row.missing ? row.name : <Link onClick={onClose} to={'/san-pham/' + encodeURIComponent(row.slug || row.sku)}>{row.name}</Link>}
        <small>{row.missing ? 'Ngừng bán' : out ? 'Hết hàng' : line ? fmtVND(line.unit_price) : '—'}</small></div>
      <button type="button" className="icon-btn" aria-label={'Xóa ' + row.name} onClick={() => removeRow(row.sku,toast)}><Icon name="trash"/></button>
      <QuantityInput label={'Số lượng ' + row.name} value={row.qty} max={Math.max(1,max)} disabled={out}
        onChange={qty => setQty(row.sku, qty, max)} onStep={delta => stepQty(row.sku, delta, max)}/>
      <strong>{line ? fmtVND(line.line_total) : '—'}{!out && row.qty >= max && <small>{row.qty > max ? 'Chỉ còn ' + max : 'Đã đạt tối đa'}</small>}</strong>
    </li>;
  })}</ul>;
}

function couponReason(reason = '') {
  if (reason?.startsWith('Hãy đăng nhập')) return reason;
  const minimum = /^Don toi thieu (\d+) d/.exec(reason);
  if (minimum) return 'Mã áp dụng cho đơn từ ' + fmtVND(minimum[1]) + '.';
  if (reason?.includes('het han')) return 'Mã không tồn tại hoặc đã hết hạn.';
  if (reason?.includes('het luot')) return 'Mã đã hết lượt sử dụng.';
  if (reason?.includes('san pham')) return 'Các món trong giỏ chưa đủ điều kiện dùng mã.';
  return 'Kiểm tra hoặc gỡ mã để tiếp tục.';
}
function Coupon({basket}) {
  const {code, quote, invalid, retry} = basket;
  const [draft, setDraft] = useState(code);
  return <>
    <form className="cart-coupon" onSubmit={e => {
      e.preventDefault();
      if (draft.trim() && draft.trim().length <= 40) code === draft.trim() ? retry() : setCoupon(draft);
    }}>
      <input aria-label="Mã giảm giá" className="ui-input" name="coupon" placeholder="Mã giảm giá" maxLength={40} value={draft} autoCapitalize="characters" autoComplete="off" spellCheck={false} aria-invalid={invalid || undefined}
        onChange={e => setDraft(e.target.value.toUpperCase())}/>
      <button type="submit" className="ui-btn btn-subtle" disabled={!draft.trim()}>Áp dụng</button>
    </form>
    {code && <div className="line"><span role="status">{invalid ? 'Mã chưa hợp lệ' : quote ? 'Đã áp dụng' : 'Mã'} · {code}</span>
      <button type="button" className="ui-btn btn-ghost" onClick={() => setCoupon('')}>Gỡ mã</button></div>}
  </>;
}
export function Totals({basket, checkout, showCoupon = true, onClose, detailsId, children, reloadShipping}) {
  const {quote, message, changed, pending, retry, unavailable, invalid} = basket;
  const generation = useCartGeneration();
  return <>
    <div id={detailsId} className="purchase-cost-details">
      {children}
      {showCoupon && <Coupon key={`${generation}:${basket.code}`} basket={basket}/>}
      {quote && <div className="purchase-totals">
        <div className="line"><span>Tiền món</span><span>{fmtVND(quote.subtotal)}</span></div>
        {Number(quote.discount) > 0 && <div className="line"><span>Giảm giá</span><span>−{fmtVND(quote.discount)}</span></div>}
        <div className="line"><span>Phí giao</span><span>{quote.shipping?.code && quote.shipping.fee != null ? fmtVND(quote.shipping.fee) : 'Tính khi chọn giao hàng'}</span></div>
      </div>}
    </div>
    {showCoupon && invalid && <p className="ui-error" role="alert">{couponReason(quote.promo?.reason)}</p>}
    {pending && <p className="purchase-note" role="status">Đang cập nhật giá…</p>}
    {message && <div className="purchase-actions"><p className="ui-error" role="alert">{message}</p>
      {basket.errorCode === 'SHIPPING_UNAVAILABLE' && reloadShipping
        ? <button type="button" className="ui-btn btn-ghost" onClick={reloadShipping}>Tải lại phương thức giao</button>
        : basket.errorCode === 'ZERO_TOTAL'
          ? <Link className="ui-btn btn-ghost" to="/gio" onClick={onClose}>Sửa giỏ hàng</Link>
          : <button type="button" className="ui-btn btn-ghost" onClick={retry}>Thử lại</button>}
    </div>}
    {unavailable && <p role="alert">Vui lòng bỏ món hết hàng hoặc ngừng bán trong <Link to="/gio" onClick={onClose}>giỏ hàng</Link>.</p>}
    {changed && <p role="alert">Giá món đã thay đổi. Vui lòng kiểm tra lại đơn.</p>}
    {quote && <div className="purchase-totals purchase-grand-total">
      <div className="sum-total"><strong>{checkout ? 'Tổng cộng' : 'Tạm tính'}</strong><strong>{fmtVND(quote.total)}</strong></div>
    </div>}
  </>;
}
