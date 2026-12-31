import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { getProducts } from '../services/api.js';
import { CAFE_CATS } from '../components/CafeHeader.jsx';
import ProductCard from '../components/ProductCard.jsx';
import Button from '../components/ui/Button.jsx';
import { SkeletonCard } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import Modal from '../components/ui/Modal.jsx';
import Icon from '../components/ui/Icon.jsx';
const LIMIT = 24;

const CATEGORIES = [
  { value: '', label: 'Tất cả' },
  ...CAFE_CATS.map(({key, label}) => ({value:key, label})),
];

const SORTS = [
  { value: 'sort', label: 'Nổi bật' },
  { value: 'price_asc', label: 'Giá tăng' },
  { value: 'price_desc', label: 'Giá giảm' },
  { value: 'new', label: 'Mới nhất' },
];

const PRICES = [
  {value:'', label:'Mọi mức giá'},
  {value:'0-30000', label:'Dưới 30.000đ'},
  {value:'30000-50000', label:'Từ 30.000đ đến dưới 50.000đ'},
  {value:'50000-', label:'Từ 50.000đ'},
];
function update(params, name, value) {
  const next = new URLSearchParams(params);
  if (value) next.set(name, value);
  else next.delete(name);
  if (name !== 'page') next.delete('page');
  return next;
}
function PriceFilters({selected, select}) {
  const id = useId();
  return <div className="catfilter-group" role="group" aria-labelledby={id}>
    <h2 className="catfilter-h" id={id}>Khoảng giá</h2>
    <div className="catfilter-opts">{PRICES.map(({value, label}) => (
      <button key={value} type="button" className="catfilter-opt"
        aria-pressed={selected === value} onClick={() => select(value)}>{label}</button>
    ))}</div>
  </div>;
}

export function ProductResults({query, toast, preview, onLoaded, changePage, clear}) {
  const [loaded, setLoaded] = useState(null);
  const [attempt, retry] = useState(0);
  const request = new URLSearchParams(query);
  request.set('limit', preview ? '12' : String(LIMIT));
  const key = request.toString();
  const current = loaded?.key === key && loaded.attempt === attempt;
  const data = current ? loaded.result : null;
  const page = Number(query.get('page') || 1);
  const pages = Math.max(1, Math.ceil((data?.meta.total || 0) / LIMIT));
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    getProducts(key, {signal, cache: attempt === 0}).then(result => {
      if (signal.aborted) return;
      setLoaded({key, attempt, result});
      onLoaded?.(result.items.map(p => p.sku));
    }).catch(() => {if (!signal.aborted) setLoaded({key, attempt, failed:true});});
    return () => controller.abort();
  }, [key, attempt, onLoaded]);
  useEffect(() => {
    if (data && page > pages) changePage?.(pages, true);
  }, [data, page, pages, changePage]);
  if (current && loaded.failed) return <ErrorState title="Chưa tải được thực đơn" description="Kiểm tra kết nối và thử lại." onRetry={() => retry(n => n + 1)}/>;
  if (!data && loaded?.result?.items.length) return <>
    <p className="catalog-result-count" role="status">Đang cập nhật · Tạm hiển thị thực đơn trước</p>
    <div className="commerce-grid catalog-pending" inert="" aria-hidden="true">
      {loaded.result.items.map(p => <ProductCard key={p.sku} p={p} toast={toast} heading={preview ? 'h3' : 'h2'}/>)}
    </div>
  </>;
  if (!data || page > pages) return <div className="commerce-grid" aria-busy="true">
    <p className="sr-only" role="status">Đang tải thực đơn…</p>
    {Array.from({length:6}, (_, n) => <SkeletonCard key={n}/>)}</div>;
  if (!data.items.length) return <EmptyState icon="search" title="Không tìm thấy món phù hợp" description="Thử đổi từ khóa hoặc bỏ bớt bộ lọc."
    action={clear && <Button variant="ghost" onClick={clear}>Xóa bộ lọc</Button>}/>;
  return <>
    {!preview && <p className="catalog-result-count" role="status">{data.meta.total} món{query.get('search') ? ` cho “${query.get('search')}”` : ''}</p>}
    <div className="commerce-grid">{data.items.map((p,i) => <ProductCard key={p.sku} p={p} toast={toast}
      highlight={query.get('search')} priority={i<4} heading={preview ? 'h3' : 'h2'}/>)}</div>
    {preview && data.meta.total > data.items.length && <Link className="ui-btn btn-ghost catalog-more" to={'/san-pham?' + query}>Xem đủ {data.meta.total} món <Icon name="arrowRight" size={15}/></Link>}
    {!preview && pages > 1 && <nav className="pager" aria-label="Trang kết quả">
      <Button variant="ghost" disabled={page === 1} onClick={() => changePage(page-1)}>Trước</Button>
      <span>Trang {page} / {pages}</span>
      <Button variant="ghost" disabled={page === pages} onClick={() => changePage(page+1)}>Sau</Button>
    </nav>}
  </>;
}

export default function Catalog({toast, searchPage=false}) {
  const [params, setParams] = useSearchParams();
  const {key: locationKey} = useLocation();
  const [filterDraft, setFilterDraft] = useState(null);
  const [searchDraft, setSearchDraft] = useState(null);
  const timer = useRef();
  const composing = useRef(false);
  const searchKey = searchPage ? 'q' : 'search';
  const search = (params.get(searchKey) || '').trim().slice(0, 60);
  const draft = searchDraft?.locationKey === locationKey ? searchDraft.value : search;
  const sheet = filterDraft?.locationKey === locationKey ? filterDraft.value : null;
  const page = Number(params.get('page') || 1);
  const valid = Number.isSafeInteger(page) && page > 0 && (!params.has('page') || String(page) === params.get('page'));
  const query = new URLSearchParams();
  for (const [field, options] of [['category', CATEGORIES], ['sort', SORTS], ['price', PRICES]]) {
    const value = params.get(field);
    if (value && options.some(option => option.value === value)) query.set(field, value);
  }
  if (valid && page > 1) query.set('page', String(page));
  if (search) query.set('search', search);
  const activePrice = PRICES.find(price => price.value === query.get('price'));
  const canReset = Boolean(search || activePrice || query.has('category') || query.has('sort'));
  const title = searchPage ? 'Tìm món' : 'Thực đơn';
  usePageMeta(title, 'Tìm cà phê, trà, nước trái cây, bánh, món nhẹ và combo theo tên hoặc mức giá.');
  useEffect(() => {
    if (!valid) setParams(update(params,'page',''),{replace:true});
    return () => clearTimeout(timer.current);
  },[locationKey,params,valid,setParams]);
  useEffect(() => {
    const media = matchMedia('(min-width:1024px)');
    const close = () => setFilterDraft(null);
    media.addEventListener('change',close);
    return () => media.removeEventListener('change',close);
  },[]);
  function apply(next, replace=false) {
    clearTimeout(timer.current);
    setFilterDraft(null);
    setSearchDraft(null);
    setParams(next,{replace});
  }
  function updateDraft(value) {
    setSearchDraft({locationKey,value});
    clearTimeout(timer.current);
    if (!composing.current) timer.current = setTimeout(() => commitSearch(value),320);
  }
  function commitSearch(value) {
    if (composing.current) return;
    const term = value.trim();
    if (term !== search) apply(update(params,searchKey,term),true);
  }
  function stageFilters(value) {
    setFilterDraft({locationKey,value});
  }
  function withDraft() {
    return draft.trim() === search ? params : update(params,searchKey,draft.trim());
  }
  function setFilter(field, value) {
    apply(update(withDraft(),field,value));
  }
  function closeSheet() {
    setFilterDraft(null);
    commitSearch(draft);
  }
  function changePage(n, replace) {
    if (draft.trim() !== search) apply(withDraft(), true);
    else apply(update(params,'page',String(n)),replace);
    if (!replace) document.getElementById('catalog-results')?.scrollIntoView({block:'start'});
  }
  const clear = () => apply(new URLSearchParams());
  return <div className="cf-page catalog-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / <span aria-current="page">{title}</span></nav>
    <header className="shop-page-head cafe-page-head catalog-head">
      <h1>{title}</h1>
      <p>{searchPage ? 'Tìm theo tên, sau đó thu hẹp kết quả theo danh mục và mức giá.' : 'Cà phê, trà, nước trái cây, bánh, món nhẹ và combo cho giờ nghỉ hoặc buổi gặp mặt.'}</p>
    </header>
    <div className="cafe-cats catalog-categories" role="group" aria-label="Danh mục thực đơn">
      {CATEGORIES.map(({value,label}) => <button key={value} type="button"
        aria-pressed={(query.get('category') || '') === value} onClick={() => setFilter('category',value)}>{label}</button>)}
    </div>
    <div className="catalog-tools">
      <form role="search" aria-label="Tìm trong thực đơn" onSubmit={e => {e.preventDefault(); clearTimeout(timer.current); commitSearch(draft);}}>
        <input className="ui-input" type="search" aria-label="Tìm trong thực đơn" placeholder="Tên món, ví dụ cà phê sữa" maxLength={60}
          value={draft}
          onCompositionStart={() => { composing.current = true; clearTimeout(timer.current); }}
          onCompositionEnd={e => { composing.current = false; updateDraft(e.currentTarget.value); }}
          onChange={e => updateDraft(e.target.value)}/>
        <button className="ui-btn btn-ghost catalog-search-button" type="submit" aria-label="Tìm món"><Icon name="search" size={18}/></button>
      </form>
      <button type="button" className="catfilter-toggle" aria-haspopup="dialog" onClick={() => {clearTimeout(timer.current); stageFilters(new URLSearchParams(withDraft()));}}>
        <Icon name="filter" size={16}/> Bộ lọc{activePrice ? ' (1)' : ''}
      </button>
      <label className="catalog-sort-label">
        <span>Sắp xếp</span>
        <select className="ui-input" value={query.get('sort') || 'sort'} onChange={e => setFilter('sort',e.target.value === 'sort' ? '' : e.target.value)}>
          {SORTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </label>
    </div>
    {canReset && <div className="catalog-active" aria-label="Bộ lọc đang áp dụng">
      {activePrice && <button className="catalog-filter-chip" type="button" aria-label={`Bỏ lọc ${activePrice.label}`} onClick={() => setFilter('price','')}>
        {activePrice.label}<Icon name="close" size={14}/>
      </button>}
      <button className="catalog-reset" type="button" onClick={clear}>Đặt lại thực đơn</button>
    </div>}
    <div className="catalog-layout">
      <aside className="catalog-filters" aria-label="Lọc thực đơn">
        <PriceFilters selected={query.get('price') || ''} select={value => setFilter('price',value)}/>
      </aside>
      <div id="catalog-results">
        <ProductResults query={query} toast={toast} changePage={changePage} clear={canReset ? clear : undefined}/>
      </div>
    </div>
    <Modal variant="drawer" open={!!sheet} title="Bộ lọc" onClose={closeSheet}
      footer={<><Button variant="ghost" onClick={() => stageFilters(update(sheet,'price',''))}>Xóa lọc</Button>
        <Button onClick={() => apply(sheet)}>Áp dụng</Button></>}>
      {sheet && <PriceFilters selected={sheet.get('price') || ''} select={value => stageFilters(update(sheet,'price',value))}/>}
    </Modal>
  </div>;
}
