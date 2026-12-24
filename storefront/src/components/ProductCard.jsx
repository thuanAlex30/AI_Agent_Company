import { memo } from 'react';
import { Link } from 'react-router-dom';
import { addToCart } from '../store/cart.js';
import highlight from '../utils/highlight.js';
import PriceTag from './ui/PriceTag.jsx';
import Badge from './ui/Badge.jsx';
import Icon from './ui/Icon.jsx';
import ProductMedia from './ProductMedia.jsx';

// Mot hanh dong mua duy nhat, luon hien thi tren moi thiet bi (khong an tren hover).
function ProductCard({ p, toast, highlight: query, priority = false }) {
  const out = p.stock === 'out_of_stock';

  function handleAdd() {
    const added = addToCart(p.sku, 1);
    toast && toast.success(added === false
      ? 'Giỏ đã đủ 20 món khác nhau — xóa bớt trong giỏ trước khi thêm'
      : `Đã thêm ${p.name}`);
  }

  return (
    <article className="pcard">
      <Link to={`/san-pham/${p.slug}`} className="pcard-media" tabIndex={-1} aria-hidden="true">
        <ProductMedia p={p} ratio="card" priority={priority} />
      </Link>
      {out ? <span className="pcard-soldout">Hết hàng</span> : null}
      <div className="pbody">
        {/* heading-order (WCAG): trang co <h1> thi tieu de the san pham la <h2>. */}
        <h2 className="pcard-h"><Link to={`/san-pham/${p.slug}`}>{highlight(p.name, query)}</Link></h2>
        <PriceTag price={p.price} originalPrice={p.original_price} />
        {p.badge || p.is_combo ? (
          <div className="pcard-meta">
            {p.badge ? <Badge tone="err">{p.badge}</Badge> : null}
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
            <span>{out ? 'Hết hàng' : 'Thêm vào giỏ'}</span>
          </button>
        </div>
      </div>
    </article>
  );
}

export default memo(ProductCard);
