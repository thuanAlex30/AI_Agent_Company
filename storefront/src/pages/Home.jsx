import {useEffect, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {getProducts} from '../services/api.js';
import {CAFE_HERO} from '../utils/cafePhotos.js';
import {CAFE_CATS} from '../components/CafeHeader.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import {Offers} from './Promos.jsx';
import {ProductResults} from './Catalog.jsx';
import Icon from '../components/ui/Icon.jsx';
import PriceTag from '../components/ui/PriceTag.jsx';
import ProductMedia from '../components/ProductMedia.jsx';

const CATEGORY_PHOTOS = {
  cafe: 'photo-1509042239860-f550ce710b93.jpg',
  tra: 'photo-1544787219-7f47ccb76574.jpg',
  banh: 'photo-1555507036-ab1f4038808a.jpg',
  combo: 'photo-1528735602780-2552fd46c7af.jpg',
};

function Combo({exclude}) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let live = true;
    getProducts('category=combo&limit=12').then(d => {
      if (live && Array.isArray(d?.items)) setItems(d.items);
    }).catch(() => {});
    return () => {live = false;};
  }, []);
  const combo = items.find(p => p.is_combo && p.stock !== 'out_of_stock' && !exclude.includes(p.sku));
  return combo ? <section className="cafe-feature" aria-labelledby="cafe-combo-title">
    <ProductMedia p={combo} ratio="wide"/>
    <div className="cafe-feature-copy">
      <h2 id="cafe-combo-title">{combo.name}</h2>
      {combo.description && <p>{combo.description}</p>}
      <PriceTag price={combo.price} originalPrice={combo.original_price}/>
      <Link className="ui-btn btn-primary" to={'/san-pham/' + encodeURIComponent(combo.slug || combo.sku)}>
        Xem combo <Icon name="arrowRight" size={16}/>
      </Link>
    </div>
  </section> : null;
}
export default function Home({toast}) {
  usePageMeta('BizOps Café', 'Khám phá thực đơn cà phê, trà, bánh và trải nghiệm luồng đặt món của BizOps Café.');
  const [params, setParams] = useSearchParams();
  const category = CAFE_CATS.find(c => c.key === params.get('category'))?.key || '';
  const [shown, setShown] = useState(null);
  return <>
    <section className="cafe-hero" aria-labelledby="cafe-hero-title">
      <div className="cafe-hero-inner">
        <div className="cafe-hero-copy">
          <span className="cafe-hero-label">BizOps Café</span>
          <h1 id="cafe-hero-title">Một chút <em>thảnh thơi.</em></h1>
          <p>Cà phê, trà và bánh cho giờ nghỉ. Thử đặt món giao tận nơi hoặc nhận tại quán.</p>
          <div className="cafe-hero-actions">
            <Link className="ui-btn btn-primary" to="/san-pham">Xem thực đơn <Icon name="arrowRight" size={16}/></Link>
            <Link className="ui-btn cafe-hero-secondary" to="/tra-cuu">Tra cứu đơn</Link>
          </div>
          <small className="cafe-hero-note">Trải nghiệm đặt món mô phỏng</small>
        </div>
        <div className="cafe-hero-image" aria-hidden="true">
          <img src={CAFE_HERO} alt="" fetchpriority="high" onError={e => {e.currentTarget.hidden = true;}}/>
        </div>
      </div>
    </section>
    <section className="cafe-categories" aria-labelledby="cafe-categories-title">
      <div className="cafe-categories-inner">
        <h2 id="cafe-categories-title">Chọn món theo gu</h2>
        <ul className="cafe-category-list">
          {CAFE_CATS.map(({key, label, to}) => <li key={key}>
            <Link className="cafe-category" to={to}>
              <span className="cafe-category-photo"><img src={'/media/cafe/' + CATEGORY_PHOTOS[key]} alt="" loading="lazy" decoding="async" onError={e => {e.currentTarget.hidden = true;}}/></span>
              <span>{label}</span><Icon name="arrowRight" size={18}/>
            </Link>
          </li>)}
        </ul>
      </div>
    </section>
    <section className="cf-page cafe-menu-preview" id="menu" aria-labelledby="cafe-menu-title">
      <div className="sechd"><h2 id="cafe-menu-title">Món trong thực đơn</h2><Link to={'/san-pham' + (category ? '?category=' + encodeURIComponent(category) : '')}>Toàn bộ thực đơn <Icon name="arrowRight" size={15}/></Link></div>
      <div className="cafe-cats" role="group" aria-label="Danh mục">
        {[{key:'',label:'Tất cả'},...CAFE_CATS].map(c => <button key={c.key} aria-pressed={category === c.key}
          onClick={() => {if (c.key !== category) {setShown(null); setParams(c.key ? {category:c.key} : {});}}}>{c.label}</button>)}
      </div>
      <ProductResults key={category} toast={toast} query={new URLSearchParams(category ? {category} : {})} preview onLoaded={setShown}/>
      {shown && !category && <Combo exclude={shown}/>}
      <Offers compact toast={toast}/>
    </section>
    <section className="cafe-teabreak" aria-labelledby="cafe-teabreak-title">
      <div className="cafe-teabreak-inner">
        <div><h2 id="cafe-teabreak-title">Teabreak văn phòng</h2><p>Chọn gói bánh và đồ uống cho buổi gặp mặt sắp tới.</p></div>
        <Link className="ui-btn btn-primary" to="/dich-vu">Xem các gói <Icon name="arrowRight" size={16}/></Link>
      </div>
    </section>
  </>;
}
