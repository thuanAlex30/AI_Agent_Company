import { memo } from 'react';
import { Link } from 'react-router-dom';
import { addToCart, getCart, MAX_QTY, MAX_LINES } from '../store/cart.js';
import highlight from '../utils/highlight.js';
import PriceTag from './ui/PriceTag.jsx';
import Badge from './ui/Badge.jsx';
import Icon from './ui/Icon.jsx';
import ProductMedia from './ProductMedia.jsx';

export function badgeLabel(key) {
  const labels = {'ban-chay':'Bán chạy',moi:'Mới','flash-sale':'Ưu đãi',hot:'Nổi bật'};
  return Object.hasOwn(labels,key) ? labels[key] : '';
}

// Mot hanh dong mua duy nhat, luon hien thi tren moi thiet bi (khong an tren hover).
function ProductCard({ p, toast, highlight: query, priority = false, heading: Heading = 'h2' }) {
  const out = p.stock === 'out_of_stock';
  const max = Math.min(p.max_quantity ?? MAX_QTY, MAX_QTY);
  const url = `/san-pham/${encodeURIComponent(p.slug || p.sku)}`;

  function handleAdd() {
    if (out) return;
    const inCart = getCart().find(item => item.sku === p.sku)?.qty || 0;
    if (inCart >= max) {
      toast.error(`Mỗi đơn có thể chọn tối đa ${max} phần ${p.name}.`);
      return;
    }
    const added = addToCart(p.sku, 1);
    if (added) toast.success(`Đã thêm ${p.name} vào giỏ.`);
    else toast.error(`Giỏ đã đủ ${MAX_LINES} món khác nhau.`);
  }

  return (
    <article className="pcard">
      <Link to={url} className="pcard-media" tabIndex={-1} aria-hidden="true">
        <ProductMedia p={p} ratio="card" priority={priority} />
      </Link>
      {out ? <span className="pcard-soldout">Hết hàng</span> : null}
      <div className="pbody">
        <Heading className="pcard-h"><Link to={url}>{highlight(p.name, query)}</Link></Heading>
        <div className="pcard-price"><PriceTag price={p.price} originalPrice={p.original_price} />
          {p.unit && <span className="pdp-unit">/ {p.unit}</span>}</div>
        {badgeLabel(p.badge) || p.is_combo ? (
          <div className="pcard-meta">
            {badgeLabel(p.badge) ? <Badge tone="neutral">{badgeLabel(p.badge)}</Badge> : null}
            {p.is_combo ? <Badge tone="sale">Combo</Badge> : null}
          </div>
        ) : null}
        <div className="pcard-actions">
          <button
            type="button"
            className="ui-btn btn-primary ui-btn-sm pcard-add"
            disabled={out}
            onClick={handleAdd}
            aria-label={`Thêm ${p.name} vào giỏ`}
          >
            <Icon name="cart" size={15} />
            <span>{out ? 'Hết hàng' : 'Thêm món'}</span>
          </button>
        </div>
      </div>
    </article>
  );
}

export default memo(ProductCard);
