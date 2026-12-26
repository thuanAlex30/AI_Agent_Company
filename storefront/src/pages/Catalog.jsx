import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getProducts } from '../services/api.js';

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
  { value: 'cafe', label: 'Cà phê' },
  { value: 'tra', label: 'Trà' },
  { value: 'banh', label: 'Bánh' },
  { value: 'combo', label: 'Combo' },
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
function Filters({params, apply}) {
  return <div className="catfilters">
    {[[CATEGORIES,'category','Danh mục'],[PRICES,'price','Khoảng giá']].map(([list, field, title]) =>
      <div key={field} className="catfilter-group" role="group" aria-label={title}>
        <h2 className="catfilter-h">{title}</h2>
        <div className="catfilter-opts">{list.map(item => {
          const selected = (params.get(field) || '') === item.value;
          return <button key={item.value} className={'catfilter-opt' + (selected ? ' is-active' : '')}
            aria-pressed={selected} onClick={() => apply(update(params,field,item.value))}>{item.label}</button>;
        })}</div>
      </div>)}
  </div>;
}

export function ProductResults({query, toast, preview, onLoaded, changePage, clear}) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const request = new URLSearchParams(query);
  request.set('limit', preview ? '12' : String(LIMIT));
  const key = request.toString();
  const page = Number(query.get('page') || 1);
  const pages = Math.max(1, Math.ceil((data?.meta.total || 0) / LIMIT));
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    getProducts(key, {signal, cache: attempt === 0}).then(result => {
      if (signal.aborted) return;
      if (!Array.isArray(result.items) || !result.meta || !Number.isSafeInteger(result.meta.total) || result.meta.total < 0) {
        throw new Error('Invalid product catalog');
      }
      setData(result);
      onLoaded?.(result.items.map(p => p.sku));
    }).catch(() => {if (!signal.aborted) setFailed(true);});
    return () => controller.abort();
  }, [key, attempt, onLoaded]);
  useEffect(() => {
    if (data && page > pages) changePage?.(pages, true);
  }, [data, page, pages, changePage]);
  if (failed) return <ErrorState title="Chưa tải được thực đơn" description="Kiểm tra kết nối và thử lại." onRetry={() => {setFailed(false); retry(n => n + 1);}}/>;
  if (!data || page > pages) return <div className="commerce-grid" aria-busy="true">
    <p className="sr-only" role="status">Đang tải thực đơn…</p>
    {[0,1,2,3].map(n => <SkeletonCard key={n}/>)}</div>;
  if (!data.items.length) return <EmptyState icon="search" title="Không tìm thấy món phù hợp" description="Thử đổi từ khóa hoặc bỏ bớt bộ lọc."
    action={clear && <Button variant="ghost" onClick={clear}>Xóa bộ lọc</Button>}/>;
  return <>
    {!preview && <p className="catalog-result-count" role="status">{data.meta.total} món{query.get('search') ? ` cho “${query.get('search')}”` : ''}</p>}
    <div className="commerce-grid">{data.items.map((p,i) => <ProductCard key={p.sku} p={p} toast={toast}
      highlight={query.get('search')} priority={i<4} heading={preview ? 'h3' : 'h2'}/>)}</div>
    {preview && data.meta.total > data.items.length && <Link className="ui-btn btn-ghost" to={'/san-pham?' + query}>Xem đủ {data.meta.total} món →</Link>}
    {!preview && pages > 1 && <nav className="pager" aria-label="Trang kết quả">
      <Button variant="ghost" disabled={page === 1} onClick={() => changePage(page-1)}>Trước</Button>
      <span>Trang {page} / {pages}</span>
      <Button variant="ghost" disabled={page === pages} onClick={() => changePage(page+1)}>Sau</Button>
    </nav>}
  </>;
}

export default function Catalog({toast, searchPage=false}) {
  const [params, setParams] = useSearchParams();
  const [sheet, setSheet] = useState(null);
  const timer = useRef();
  const searchKey = searchPage ? 'q' : 'search';
  const search = (params.get(searchKey) || '').trim().slice(0, 60);
  const [draft,setDraft] = useState(search);
  const page = Number(params.get('page') || 1);
  const valid = Number.isSafeInteger(page) && page > 0 && (!params.has('page') || String(page) === params.get('page'));
  const query = new URLSearchParams();
  for (const [field, options] of [['category', CATEGORIES], ['sort', SORTS], ['price', PRICES]]) {
    const value = params.get(field);
    if (value && options.some(option => option.value === value)) query.set(field, value);
  }
  if (valid && page > 1) query.set('page', String(page));
  if (search) query.set('search', search);
  const filterCount = Number(query.has('category')) + Number(query.has('price'));
  const title = searchPage ? 'Tìm món' : 'Thực đơn';
  usePageMeta(title, 'Xem cà phê, trà, bánh và combo của BizOps Café theo danh mục, giá hoặc tên món.');
  useEffect(() => {
    setDraft(search);
    setSheet(null);
    if (!valid) setParams(update(params,'page',''),{replace:true});
    return () => clearTimeout(timer.current);
  },[params,search,valid,setParams]);
  useEffect(() => {
    const media = matchMedia('(min-width:1024px)');
    const close = () => setSheet(null);
    media.addEventListener('change',close);
    return () => media.removeEventListener('change',close);
  },[]);
  function apply(next, replace=false) {
    clearTimeout(timer.current);
    setSheet(null);
    setParams(next,{replace});
  }
  function changePage(n, replace) {
    apply(update(params,'page',String(n)),replace);
    if (!replace) document.getElementById('catalog-results')?.scrollIntoView({block:'start'});
  }
  const clear = () => apply(new URLSearchParams());
  return <div className="cf-page catalog-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / {title}</nav>
    <header className="shop-page-head catalog-head">
      <h1>{title}</h1>
      <p>{searchPage ? 'Tìm theo tên, sau đó thu hẹp kết quả theo danh mục và mức giá.' : 'Cà phê, trà, bánh và combo cho giờ nghỉ hoặc buổi gặp mặt.'}</p>
    </header>
    <div className="catalog-tools">
      <form role="search" onSubmit={e => {e.preventDefault(); apply(update(params,searchKey,draft.trim()),true);}}>
        <input className="ui-input" type="search" aria-label="Tìm trong thực đơn" placeholder="Tên món, ví dụ cà phê sữa" maxLength={60}
          value={draft} onChange={e => {
            const value = e.target.value;
            setDraft(value);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => apply(update(params,searchKey,value.trim()),true),320);
          }}/>
        <button className="ui-btn btn-ghost catalog-search-button" type="submit" aria-label="Tìm món"><Icon name="search" size={18}/></button>
      </form>
      <button type="button" className="catfilter-toggle" aria-haspopup="dialog" onClick={() => {clearTimeout(timer.current); setSheet(update(params,searchKey,draft.trim()));}}>
        <Icon name="filter" size={16}/> Bộ lọc{filterCount ? ` (${filterCount})` : ''}
      </button>
      <select className="ui-input" aria-label="Sắp xếp" value={query.get('sort') || 'sort'} onChange={e => apply(update(update(params,searchKey,draft.trim()),'sort',e.target.value))}>
        {SORTS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
      {params.size > 0 && <button type="button" className="ui-btn btn-ghost" onClick={clear}>Xóa lọc</button>}
    </div>
    <div className="catalog-layout">
      <aside className="catalog-filters" aria-label="Lọc thực đơn"><Filters params={query} apply={next => {
        next.delete('search');
        if (draft.trim()) next.set(searchKey, draft.trim());
        apply(next);
      }}/></aside>
      <div id="catalog-results">
        <ProductResults key={query.toString()} query={query} toast={toast} changePage={changePage} clear={params.size > 0 ? clear : undefined}/>
      </div>
    </div>
    <Modal variant="drawer" open={!!sheet} title="Bộ lọc" onClose={() => setSheet(null)}
      footer={<><Button variant="ghost" onClick={() => setSheet(new URLSearchParams())}>Xóa lọc</Button>
        <Button onClick={() => apply(sheet)}>Áp dụng</Button></>}>
      {sheet && <Filters params={sheet} apply={setSheet}/>}
    </Modal>
  </div>;
}
