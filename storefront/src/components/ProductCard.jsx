import { memo } from 'react';
import { Link } from 'react-router-dom';
import { addToCart } from '../store/cart.js';
import highlight from '../utils/highlight.js';
import PriceTag from './ui/PriceTag.jsx';
import Badge from './ui/Badge.jsx';
import Button from './ui/Button.jsx';
import ProductArt from './ProductArt.jsx';

function ProductCard({ p, toast, highlight: query }) {
  const out = p.stock === 'out_of_stock';

  return (
    <article className="card pcard">
      <Link to={`/san-pham/${p.slug}`} className="pcard-media" tabIndex={-1} aria-hidden="true">
        <ProductArt p={p} ratio="card" />
      </Link>
      <div className="pbody">
        {/* heading-order (WCAG): trang co <h1> thi tieu de the san pham phai la <h2>,
            khong phai <h3> (nhay cap khong theo thu tu). dung <h2> + CSS de giong hien thi. */}
        <h2 className="pcard-h"><Link to={`/san-pham/${p.slug}`}>{highlight(p.name, query)}</Link></h2>
        <PriceTag price={p.price} originalPrice={p.original_price} />
        <div style={{ margin: 'var(--s-2) 0', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {p.badge ? <Badge tone="err">{p.badge}</Badge> : null}
          {p.is_combo ? <Badge tone="sale">Combo</Badge> : null}
          <Badge tone={out ? 'neutral' : 'ok'}>{out ? 'Hết hàng' : 'Còn hàng'}</Badge>
        </div>
        <div className="row" style={{ marginTop: 'auto' }}>
          <Button
            size="sm"
            disabled={out}
            icon="cart"
            onClick={() => {
              const added = addToCart(p.sku, 1);
              toast && toast.success(added === false ? 'Giỏ đã đủ 20 món khác nhau — xóa bớt trong giỏ trước khi thêm' : `Đã thêm ${p.name}`);
            }}
          >
            {out ? 'Hết hàng' : 'Thêm giỏ'}
          </Button>
          <Link className="ui-btn btn-ghost ui-btn-sm" to={`/san-pham/${p.slug}`}>Chi tiết</Link>
        </div>
      </div>
    </article>
  );
}

// React.memo: danh sach san pham lau khong can render lai khi parent doi
export default memo(ProductCard);