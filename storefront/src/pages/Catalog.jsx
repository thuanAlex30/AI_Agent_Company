import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getProducts } from '../services/api.js';
import { norm } from '../utils/format.js';
import ProductCard from '../components/ProductCard.jsx';
import Button from '../components/ui/Button.jsx';
import Badge from '../components/ui/Badge.jsx';
import Icon from '../components/ui/Icon.jsx';
import { SkeletonCard } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const LIMIT = 12;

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

// Khoang gia loc o client tren trang hien tai (API chua ho tro tham so gia).
const PRICE_BANDS = [
  { value: '', label: 'Mọi giá' },
  { value: '0-30000', label: 'Dưới 30.000đ' },
  { value: '30000-50000', label: '30.000–50.000đ' },
  { value: '50000-', label: 'Trên 50.000đ' },
];

function inBand(price, band) {
  if (!band) return true;
  const [lo, hi] = band.split('-');
  const p = Number(price) || 0;
  if (lo && p < Number(lo)) return false;
  if (hi && p >= Number(hi)) return false;
  return true;
}

export default function Catalog({ toast }) {
  const [sp, setSp] = useSearchParams();
  const [items, setItems] = useState(null);
  const [meta, setMeta] = useState({ total: 0 });
  const [err, setErr] = useState('');
  const [q, setQ] = useState(sp.get('search') || '');
  const [band, setBand] = useState(sp.get('price') || '');
  const [reloadKey, setReloadKey] = useState(0);
  // Bo loc tren mobile bi an theo CSS -> can nut mo, neu khong khach khong loc duoc.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const timer = useRef(null);

  const category = sp.get('category') || '';
  const sort = sp.get('sort') || 'sort';
  const search = sp.get('search') || '';
  const page = Math.max(1, Number(sp.get('page') || 1));

  usePageMeta('Thực đơn & sản phẩm', 'Danh sách sản phẩm BizOps AI — lọc theo danh mục, giá và sắp xếp.');

  function set(k, v) {
    const n = new URLSearchParams(sp);
    if (!v) n.delete(k); else n.set(k, v);
    if (k !== 'page') n.delete('page');
    setSp(n, { replace: k === 'search' });
  }

  // debounce 300ms — gõ không dấu vẫn ra (server norm)
  function onQ(v) {
    setQ(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => set('search', v.trim()), 300);
  }

  useEffect(() => { setQ(sp.get('search') || ''); }, [sp]);

  useEffect(() => {
    let alive = true;
    setItems(null); setErr('');
    const query = new URLSearchParams({
      page: String(page),
      limit: String(LIMIT),
      ...(category ? { category } : {}),
      ...(sort ? { sort } : {}),
      ...(search ? { search } : {}),
    }).toString();
    getProducts(query)
      .then((d) => { if (alive) { setItems(d.items); setMeta(d.meta || { total: 0 }); } })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [category, sort, search, page, reloadKey]);

  const totalPages = Math.max(1, Math.ceil((meta.total || 0) / LIMIT));
  const hasFilter = search || category || band || sort !== 'sort';
  const visible = (items || []).filter((p) => inBand(p.price, band));

  function clearAll() {
    setQ('');
    setBand('');
    setSp({});
  }

  const filters = (
    <>
      <div className="card">
        <h2 className="ck-h" style={{ marginTop: 0 }}>Tìm món</h2>
        <div style={{ position: 'relative' }}>
          <input
            aria-label="Tìm món"
            placeholder="Tìm không dấu: ca phe…"
            value={q}
            onChange={(e) => onQ(e.target.value)}
            style={{ paddingLeft: 36 }}
          />
          <Icon name="search" size={16} style={{ position: 'absolute', left: 12, top: 14, color: 'var(--ink-400)' }} />
        </div>

        <h2 className="ck-h">Danh mục</h2>
        <div className="chip-row" style={{ flexWrap: 'wrap' }}>
          {CATEGORIES.map((c) => (
            <button
              key={c.value || 'all'}
              type="button"
              className={'chip' + (category === c.value ? ' is-active' : '')}
              aria-pressed={category === c.value}
              onClick={() => set('category', c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>

        <h2 className="ck-h">Khoảng giá</h2>
        <div className="chip-row" style={{ flexWrap: 'wrap' }}>
          {PRICE_BANDS.map((b) => (
            <button
              key={b.value || 'any'}
              type="button"
              className={'chip' + (band === b.value ? ' is-active' : '')}
              aria-pressed={band === b.value}
              onClick={() => { setBand(b.value); set('price', b.value); }}
            >
              {b.label}
            </button>
          ))}
        </div>

        <h2 className="ck-h">Sắp xếp</h2>
        <div className="chip-row" style={{ flexWrap: 'wrap' }}>
          {SORTS.map((s) => (
            <button
              key={s.value}
              type="button"
              className={'chip' + (sort === s.value ? ' is-active' : '')}
              aria-pressed={sort === s.value}
              onClick={() => set('sort', s.value)}
            >
              {s.label}
            </button>
          ))}
        </div>

        {hasFilter ? (
          <Button variant="ghost" size="sm" icon="close" onClick={clearAll}>Xóa lọc</Button>
        ) : null}
      </div>
    </>
  );

  return (
    <>
      <p className="crumb"><a href="/demo-fb">Cửa hàng</a> / Sản phẩm</p>

      <div className="sechd">
        <div>
          <h1 className="page-h1">Sản phẩm</h1>
          <p style={{ margin: 0, color: 'var(--ink-400)', fontSize: 'var(--fs-sm)' }}>
            {meta.total || 0} sản phẩm{band ? ` · đang lọc ${PRICE_BANDS.find((b) => b.value === band)?.label}` : ''}
          </p>
        </div>
        <div className="chip-row" style={{ margin: 0 }}>
          <button
            type="button"
            className={'chip catalog-filter-toggle' + (filtersOpen ? ' is-active' : '')}
            aria-expanded={filtersOpen}
            aria-controls="catalog-filters"
            onClick={() => setFiltersOpen((v) => !v)}
          >
            <Icon name="filter" size={14} /> Lọc
          </button>
          {SORTS.slice(0, 2).map((s) => (
            <button
              key={s.value}
              type="button"
              className={'chip' + (sort === s.value ? ' is-active' : '')}
              aria-pressed={sort === s.value}
              onClick={() => set('sort', s.value)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="catalog-layout">
        {/* Bo loc ben trai tren desktop */}
        <aside id="catalog-filters" className={'catalog-filters' + (filtersOpen ? ' is-open' : '')} aria-label="Bộ lọc">
          {filters}
        </aside>

        <div>
          {err ? (
            <ErrorState title="Không tải được sản phẩm" description={err} onRetry={() => setReloadKey((k) => k + 1)} />
          ) : null}

          {!items && !err ? (
            <div className="commerce-grid">{[1, 2, 3, 4].map((i) => <SkeletonCard key={i} />)}</div>
          ) : null}

          {items && items.length === 0 ? (
            <EmptyState
              icon="search"
              title={`Không thấy món “${search}”`}
              description={`Thử “${norm(search) || 'ca phe'}” hoặc xem tất cả món.`}
              action={<Button variant="ghost" icon="refresh" onClick={clearAll}>Xem tất cả</Button>}
            />
          ) : null}

          {items && items.length > 0 && visible.length === 0 ? (
            <EmptyState
              icon="filter"
              title="Không có món trong khoảng giá này"
              description="Chọn khoảng giá khác hoặc bỏ lọc."
              action={<Button variant="ghost" icon="refresh" onClick={() => { setBand(''); set('price', ''); }}>Bỏ lọc giá</Button>}
            />
          ) : null}

          {visible.length > 0 ? (
            <div className="commerce-grid">
              {visible.map((p) => <ProductCard key={p.sku} p={p} toast={toast} />)}
            </div>
          ) : null}

          <div className="pager">
            <span>Trang {page}/{totalPages} · tổng {meta.total} món</span>
            <div className="row">
              {page > 1 ? <Button size="sm" variant="ghost" icon="chevronLeft" onClick={() => set('page', page - 1)}>Trước</Button> : null}
              {page < totalPages ? <Button size="sm" variant="ghost" iconRight="chevronRight" onClick={() => set('page', page + 1)}>Sau</Button> : null}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
