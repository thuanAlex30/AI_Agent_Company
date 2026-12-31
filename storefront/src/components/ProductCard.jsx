import { memo } from 'react';
import { Link } from 'react-router-dom';
import { addToCart, getCart, getCartGeneration, MAX_QTY, MAX_LINES } from '../store/cart.js';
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
  const max = Math.min(p.max_quantity ?? MAX_QTY, MAX_QTY);
  const out = p.stock === 'out_of_stock' || max < 1;
  const url = `/san-pham/${encodeURIComponent(p.slug || p.sku)}`;
  const badge = badgeLabel(p.badge);

  async function handleAdd() {
    if (out) return;
    const generation = getCartGeneration();
    const added = await addToCart(p.sku, 1, undefined, max);
    if (generation !== getCartGeneration()) return;
    if (added) {
      toast.success(`Đã thêm ${p.name} vào giỏ.`);
      return;
    }
    const inCart = getCart().find(item => item.sku === p.sku)?.qty || 0;
    if (inCart >= max) {
      toast.error(`Mỗi đơn có thể chọn tối đa ${max} phần ${p.name}.`);
      return;
    }
    toast.error(`Giỏ đã đủ ${MAX_LINES} món khác nhau.`);
  }

  return (
    <article className={'pcard' + (out ? ' is-sold-out' : '')}>
      <Link to={url} className="pcard-media" tabIndex={-1} aria-hidden="true">
        <ProductMedia p={p} ratio="card" priority={priority} decorative />
      </Link>
      {(badge || p.is_combo) && <div className="pcard-meta">
        {badge && <Badge tone="neutral">{badge}</Badge>}
        {p.is_combo && <Badge tone="sale">Combo</Badge>}
      </div>}
      <div className="pbody">
        <Heading className="pcard-h"><Link to={url}>{highlight(p.name, query)}</Link></Heading>
        <div className="pcard-price"><PriceTag price={p.price} originalPrice={p.original_price} />
          {p.unit && <span className="pdp-unit">/ {p.unit}</span>}</div>
        <div className="pcard-actions">
          <button
            type="button"
            className="ui-btn btn-ghost ui-btn-sm pcard-add"
            disabled={out}
            onClick={handleAdd}
            aria-label={out ? `${p.name} đã hết hàng` : `Thêm ${p.name} vào giỏ`}
          >
            {!out && <Icon name="plus" size={17} />}
            <span>{out ? 'Hết hàng' : 'Thêm món'}</span>
          </button>
        </div>
      </div>
    </article>
  );
}

export default memo(ProductCard);
