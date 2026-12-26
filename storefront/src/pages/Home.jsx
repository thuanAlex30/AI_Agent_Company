import {useEffect, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {getProducts} from '../services/api.js';
import {CAFE_HERO} from '../utils/cafePhotos.js';
import {CAFE_CATS} from '../components/CafeHeader.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import {Offers} from './Promos.jsx';
import {ProductResults} from './Catalog.jsx';
import Icon from '../components/ui/Icon.jsx';

function Combo({exclude}) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let live = true;
    getProducts('category=combo&limit=12').then(d => {if (live) setItems(d.items);}).catch(() => {});
    return () => {live = false;};
  }, []);
  const combo = items.find(p => p.is_combo && p.stock !== 'out_of_stock' && !exclude.includes(p.sku));
  return combo ? <section className="cafe-feature"><h2>{combo.name}</h2>
    <Link className="ui-btn btn-primary" to={'/san-pham/' + encodeURIComponent(combo.slug || combo.sku)}>Xem combo →</Link></section> : null;
}
export default function Home({toast}) {
  usePageMeta('BizOps Café', 'Chọn cà phê, trà và bánh. Đặt giao tận nơi hoặc nhận tại quán.');
  const [params, setParams] = useSearchParams();
  const category = params.get('category') || '';
  const [shown, setShown] = useState(null);
  return <>
    <section className="cafe-hero">
      <img src={CAFE_HERO} alt="" fetchpriority="high" onError={e => {e.currentTarget.hidden = true;}}/>
      <div className="cafe-hero-copy"><h1>Một chút<br/>thảnh thơi.</h1>
        <p>Cà phê, trà và bánh cho giờ nghỉ của bạn. Đặt giao tận nơi hoặc nhận tại quán.</p>
        <div className="cafe-hero-actions">
          <Link className="ui-btn btn-primary" to="/san-pham">Xem thực đơn <Icon name="arrowRight" size={16}/></Link>
          <Link className="ui-btn cafe-hero-secondary" to="/tra-cuu">Tra cứu đơn</Link>
        </div>
      </div>
    </section>
    <section className="cf-page cafe-menu-preview" id="menu" aria-labelledby="cafe-menu-title">
      <div className="sechd"><h2 id="cafe-menu-title">Chọn món theo gu</h2><Link to={'/san-pham' + (category ? '?category=' + encodeURIComponent(category) : '')}>Toàn bộ thực đơn <Icon name="arrowRight" size={15}/></Link></div>
      <div className="cafe-cats" role="group" aria-label="Danh mục">
        {[{key:'',label:'Tất cả'},...CAFE_CATS].map(c => <button key={c.key} aria-pressed={category === c.key}
          onClick={e => {e.currentTarget.scrollIntoView({block:'nearest',inline:'nearest'}); if (c.key !== category) setShown(null); setParams(c.key ? {category:c.key} : {});}}>{c.label}</button>)}
      </div>
      <ProductResults key={category} toast={toast} query={new URLSearchParams(category ? {category} : {})} preview onLoaded={setShown}/>
      {shown && !category && <Combo exclude={shown}/>}
      <Offers compact toast={toast}/>
    </section>
    <section className="cafe-teabreak"><div><h2>Teabreak văn phòng</h2><p>Chọn gói bánh và đồ uống cho buổi gặp mặt sắp tới.</p></div>
      <Link className="ui-btn btn-primary" to="/dich-vu">Xem các gói →</Link></section>
  </>;
}
