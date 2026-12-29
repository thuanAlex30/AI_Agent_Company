import { useActiveMarker } from '../hooks/useActiveMarker.js';
import { AnalyticsChart } from './AnalyticsChart.jsx';
import { RecordIntent, useWorkspaceValue } from '../hooks/useWorkspaceValue.js';
import { useContext, cloneElement, isValidElement, useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { errText } from '../hooks/useApi.js';
import { filterRows, useSearch } from '../hooks/useSearch.js';
import { Icon } from './icons.jsx';
import '../styles/records.css';

/* =========================================================================
   BizOps Design System 2.0 — shared primitives.
   Mọi tab dùng chung các thành phần này để giao diện nhất quán tuyệt đối.
   ========================================================================= */

/* ---------- Page navigation ---------- */
export function jumpToSection(id) {
  const target = document.getElementById(id);
  if (!target) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'start', behavior: reduced ? 'instant' : 'smooth' });
  if (!reduced) target.animate?.([
    { outline: '2px solid var(--accent)', outlineOffset: '3px' },
    { outline: '2px solid transparent', outlineOffset: '3px' },
  ], { duration: 850, easing: 'ease-in' });
}

export function SectionLinks({ links }) {
  const visible = links.filter(Boolean);
  if (visible.length < 2) return null;
  return <nav className="source-links section-links" aria-label="Đi tới mục">
    <select aria-label="Đi tới mục trong trang" value="" onChange={event => jumpToSection(event.target.value)}>
      <option value="" disabled>Đi tới mục trong trang ({visible.length})</option>
      {visible.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
    {visible.map(([id, label]) => <button type="button" key={id} aria-controls={id}
      onClick={() => jumpToSection(id)}>{label}<Icon name="arrowDown" size={13} /></button>)}
  </nav>;
}

export function RefreshButton({ onRefresh, busy, disabled }) {
  return <button type="button" className="btn small ghost refresh-button"
    onClick={onRefresh} disabled={disabled || busy} aria-busy={busy || undefined}>
    <Icon name="refresh" size={14} />
    <span>{busy ? 'Đang tải…' : 'Tải lại'}</span>
  </button>;
}

export function PageHeader({ shortcuts, title, desc, actions, eyebrow, meta, updatedAt, stale, exec = false }) {
  return (
    <>
      <header className={'page-head' + (exec ? ' is-exec' : '')}>
        <div className="page-head-main">
          {eyebrow && <div className="eyebrow">{eyebrow}</div>}
          <h1 className="page-title">{title}</h1>
          {desc && <p className="page-desc">{desc}</p>}
          {meta && <div className="page-meta">{meta}</div>}
          {updatedAt != null && <small className="muted page-freshness" data-stale={stale || undefined}><Icon name="clock" size={13} />{stale ? 'Dữ liệu cũ · ' : 'Lần tải gần nhất · '}<time dateTime={new Date(updatedAt).toISOString()}>{new Date(updatedAt).toLocaleTimeString('vi-VN')}</time></small>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {shortcuts && <SectionLinks links={shortcuts} />}
    </>
  );
}

/* ---------- Section card ---------- */
export function SectionCard({ id, command, title, desc, actions, children, className = '', dense }) {
  return (
    <section id={id} data-command={command} tabIndex={id || command ? -1 : undefined} className={'panel' + (dense ? ' panel-dense' : '') + (className ? ' ' + className : '')} aria-label={title}>
      {(title || actions) && (
        <div className="panel-head">
          <div className="panel-head-text">
            {title && <h3 className="panel-title">{title}</h3>}
            {desc && <p className="panel-desc">{desc}</p>}
          </div>
          {actions && <div className="panel-actions">{actions}</div>}
        </div>
      )}
      <div className="panel-body">{children}</div>
    </section>
  );
}

/* ---------- Status badge ---------- */
const TONE = {
  ok: 'ok', success: 'ok', done: 'ok', pass: 'ok', resolved: 'ok', approved: 'ok', active: 'ok', matched: 'ok', present: 'ok', delivered: 'ok', signed: 'ok', won: 'ok', paid: 'ok',
  warn: 'warn', pending: 'warn', processing: 'warn', fixing: 'warn', shipping: 'warn', normal: 'warn', medium: 'warn', in_progress: 'warn', pending_approval: 'warn', open: 'warn', draft: 'warn', partial: 'warn', idea: 'info',
  err: 'err', bad: 'err', fail: 'err', failed: 'err', rejected: 'err', urgent: 'err', critical: 'err', high: 'err', p1: 'err', overdue: 'err', cancelled: 'err', canceled: 'err', refunded: 'err', lost: 'err',
  verified: 'ok', retrying: 'warn', verification_pending: 'warn', human_takeover: 'warn', degraded: 'warn', unavailable: 'err',
  info: 'info', low: 'info', easy: 'info', spec: 'info', unpaid: 'info', current: 'info', held: 'warn', refund_queued: 'warn',
};
const LABEL_VI = {
  overdue: 'Quá hạn', cancelled: 'Đã hủy', canceled: 'Đã hủy', refunded: 'Đã ghi nhận hoàn',
  open: 'Đang mở', unpaid: 'Chưa thanh toán', draft: 'Bản nháp', partial: 'Thanh toán một phần',
  pending: 'Đang chờ', approved: 'Đã duyệt', rejected: 'Đã từ chối', done: 'Hoàn thành',
  paid: 'Đã thanh toán', delivered: 'Đã giao', shipping: 'Đang giao', in_progress: 'Đang thực hiện',
  pending_approval: 'Chờ phê duyệt', matched: 'Đã đối soát', unmatched: 'Chưa đối soát',
  held: 'Đang giữ chờ phân bổ', refund_queued: 'Chờ hoàn tiền', allocated: 'Đã phân bổ',
  active: 'Đang hoạt động', inactive: 'Ngừng hoạt động', present: 'Có mặt', absent: 'Vắng',
  late: 'Đi muộn', leave: 'Nghỉ phép', pass: 'Đạt', fail: 'Không đạt', won: 'Đã thắng', lost: 'Đã mất',
  new: 'Mới', contacted: 'Đã liên hệ', qualified: 'Đủ tiêu chuẩn', negotiation: 'Đang đàm phán',
  low: 'Thấp', medium: 'Trung bình', high: 'Cao', critical: 'Nghiêm trọng', urgent: 'Khẩn cấp', normal: 'Bình thường',
  idea: 'Ý tưởng', spec: 'Đặc tả', fixing: 'Đang sửa', resolved: 'Đã xử lý', processing: 'Đang xử lý',
  current: 'Còn hạn', probation: 'Thử việc', off: 'Đã nghỉ', closed: 'Đã đóng', cancelled_debt: 'Đã hủy',
  manager: 'Cấp quản lý', director: 'Cấp giám đốc', ceo: 'Cấp CEO', cfo: 'Cấp CFO',
  overdue_30: 'Quá hạn 31–60 ngày', overdue_60: 'Quá hạn 61–90 ngày', overdue_90: 'Quá hạn trên 90 ngày',
  building: 'Đang phát triển', testing: 'Đang kiểm thử', released: 'Đã phát hành', assigned: 'Đã giao', blocked: 'Bị chặn',
  received: 'Đã nhận hàng', sent: 'Đã gửi', queued: 'Trong hàng đợi', running: 'Đang chạy', stale: 'Tín hiệu cũ',
  fact: 'Đã xác minh', strong_inference: 'Suy luận mạnh', weak_inference: 'Suy luận yếu', hypothesis: 'Giả thuyết',
  online: 'Trực tuyến', offline: 'Ngoại tuyến', degraded: 'Suy giảm', disabled: 'Đã tắt',
  completed: 'Đã hoàn thành', failed: 'Thất bại', executed: 'Đã thực thi', denied: 'Bị từ chối',
  verified: 'Đã xác minh', verification_pending: 'Chờ xác minh', retrying: 'Đang thử lại',
  human_takeover: 'Người tiếp quản', unavailable: 'Không khả dụng',
  sql: 'Lead đủ điều kiện bán hàng', mql: 'Lead đủ điều kiện tiếp thị',
  escalated: 'Đã chuyển cấp', unknown: 'Chưa xác định', not_registered: 'Chưa đăng ký',
};
export function statusLabel(value) {
  const key = String(value ?? '—').toLowerCase();
  return Object.hasOwn(LABEL_VI, key) ? LABEL_VI[key] : String(value ?? '—');
}
export function StatusBadge({ value, tone, dot = true }) {
  const v = String(value ?? '—');
  const key = v.toLowerCase();
  const t = tone || TONE[key] || 'neutral';
  const label = statusLabel(v);
  return (
    <span className={'badge ' + t}>
      {dot && <i className="badge-dot" aria-hidden="true" />}
      {label}
    </span>
  );
}

/* ---------- Data states ---------- */
export function Skeleton({ rows = 3, width = '100%' }) {
  return (
    <div className="skel" style={{ width }} aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => <i key={i} style={{ width: `${100 - i * 14}%` }} />)}
    </div>
  );
}

export function LoadingState({ label = 'Đang tải dữ liệu…' }) {
  return (
    <div className="state state-loading" role="status" aria-live="polite" aria-label={label}>
      <Skeleton rows={4} />
      <span className="state-label">{label}</span>
    </div>
  );
}

export function EmptyState({ title = 'Chưa có dữ liệu', hint, action, icon = 'info' }) {
  return (
    <div className="state state-empty">
      <span className="state-icon"><Icon name={icon} size={20} /></span>
      <strong>{title}</strong>
      {hint && <span className="state-hint">{hint}</span>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  const forbidden = error && (error.status === 403);
  return (
    <div className="alert err alert-block" role="alert">
      <span className="alert-icon"><Icon name={forbidden ? 'lock' : 'alert'} size={18} /></span>
      <div className="alert-body">
        <strong>{forbidden ? 'Không có quyền truy cập' : 'Không tải được dữ liệu'}</strong>
        <div>{errText(error)}</div>
        {error && error.code && <div className="alert-code">Mã lỗi: {String(error.code)}</div>}
      </div>
      {onRetry && <button type="button" className="btn small ghost" onClick={onRetry}><Icon name="refresh" size={14} />Thử lại</button>}
    </div>
  );
}

export function Alert({ kind = 'info', title, children, action }) {
  return (
    <div className={'alert ' + kind} role={kind === 'err' ? 'alert' : 'status'}>
      <span className="alert-icon"><Icon name={kind === 'err' ? 'alert' : kind === 'ok' ? 'check' : kind === 'warn' ? 'alert' : 'info'} size={18} /></span>
      <div className="alert-body">
        {title && <strong>{title}</strong>}
        {children}
      </div>
      {action}
    </div>
  );
}

/* ---------- Form field ---------- */
export function FormField({ label, hint, error, children, htmlFor }) {
  const fieldId = useId();
  const isControl = isValidElement(children) && ['input', 'select', 'textarea'].includes(children.type);
  const inputId = isControl ? (htmlFor || children.props.id || fieldId) : htmlFor;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const description = isControl && [children.props['aria-describedby'], hintId, errorId].filter(Boolean).join(' ');
  return (
    <label className="field" htmlFor={inputId}>
      <span className="field-label">{label}{isControl && children.props.required && <span className="field-required" aria-hidden="true"> *</span>}</span>
      {isControl ? cloneElement(children, {
        id: inputId,
        'aria-describedby': description || undefined,
        'aria-invalid': error ? true : children.props['aria-invalid'],
      }) : children}
      {hint && <small id={hintId} className="field-hint">{hint}</small>}
      {error && <span id={errorId} className="ferr" role="alert">{error}</span>}
    </label>
  );
}

/* ---------- Data table / enterprise data grid ---------- */
/* Bảng dùng chung: tự lọc theo ô tìm nhanh (SearchContext), sắp xếp theo cột,
   ẩn/hiện cột, và hiển thị số dòng. API cũ vẫn tương thích 100%. */
function sortValue(row, col) {
  if (col.sortValue) return col.sortValue(row);
  const v = row[col.key];
  if (v == null || v === '') return null;
  if (col.type === 'date' || /(_at|_date|_due)$/.test(col.key)) {
    const stamp = Date.parse(v);
    return Number.isFinite(stamp) ? stamp : null;
  }
  if (typeof v === 'number' || typeof v === 'bigint') return v;
  if (/^-?[0-9]+$/.test(String(v).trim())) return BigInt(v);
  const n = Number(v);
  if (v !== '' && Number.isFinite(n) && String(v).trim() !== '') return n;
  return String(v).toLowerCase();
}

const columnCollator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
const actionColumn = (column) => ['action', 'act', 'actions'].includes(column.key);
const sortableColumn = (column) => !actionColumn(column) && column.sortable !== false;
const facets = new Set(['status', 'stage', 'level', 'priority', 'fulfillment_status', 'payment_status', 'dept_code']);
const facetValue = (row, col) => String((col.filterValue ? col.filterValue(row) : row[col.key]) ?? '') || 'Chưa xác định';
const cell = (row, col) => col.render ? col.render(row) : row[col.key];

export function DataTable({ entity, breakdown, caption, columns, rows, keyOf, empty, sticky = true, onRowClick, searchable = true, sortable = true, pageInfo, pageSize: defaultSize = 50, highlightKey, detailTitle, renderDetail }) {
  const query = useSearch();
  const [size, setSize] = useState(null);
  const pageSize = defaultSize && (size || defaultSize);
  const viewKey = breakdown && 'table:' + breakdown.title;
  const [filters, setFilters] = useWorkspaceValue(viewKey, {});
  const [detailKey, setDetailKey] = useState(null);
  const intent = useContext(RecordIntent);
  const [handled, setHandled] = useState(null);
  const [sort, setSort] = useWorkspaceValue(viewKey && viewKey + ':sort', null); // { key, dir: 'asc' | 'desc' }
  const [hidden, setHidden] = useState(() => new Set());
  const [wideTable, setWideTable] = useWorkspaceValue(viewKey && viewKey + ':wide', false);
  const [compact, setCompact] = useState(false);
  const [colsOpen, setColsOpen] = useState(false);
  const [page, setPage] = useWorkspaceValue(viewKey && viewKey + ':page', 1);
  const [selected, setSelected] = useState(null);
  // Dong vua cap nhat (tu realtime): nhay sang 1 lan, tu tat sau 1.6s.
  // KHONG reload trang, KHONG doi page/filter nen nguoi dung khong mat vi tri.
  const [flash, setFlash] = useState(null);
  const colsRef = useRef(null);
  const colsBtnRef = useRef(null);
  const viewportRef = useRef(null);
  const tableRef = useRef(null);
  const [overflow, setOverflow] = useState({ inline: false, block: false });
  // id duy nhất: một trang có thể có nhiều bảng cùng lúc.
  const colsPopId = useId();
  const scrollHintId = useId();

  const indices = useMemo(() => new Map((rows || []).map((r, i) => [r, i])), [rows]);
  const rowKeyOf = useCallback(r => keyOf?.(r, indices.get(r)) ?? r.id ?? r.code ?? r.sku ?? r, [keyOf, indices]);

  // Dong vua cap nhat: nhay 1 lan roi tu tat. Day la dong bo voi timer ngoai,
  // khong phai cong thuc render, nen set state trong effect la dung o day.
  useEffect(() => {
    if (highlightKey == null) return undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFlash(String(highlightKey));
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [highlightKey]);

  useEffect(() => {
    if (!colsOpen) return undefined;
    // Mo bang ban phim (trigger dang focus) => dua focus vao muc dau tien de
    // Tab/Shift+Tab khong bi nhay ra ngoai popover. Mo bang chuot thi giu nguyen.
    if (document.activeElement === colsBtnRef.current) {
      colsRef.current?.querySelector('input:not(:disabled), button:not([aria-expanded])')?.focus();
    }
    function onDoc(e) { if (colsRef.current && !colsRef.current.contains(e.target)) setColsOpen(false); }
    function onKey(e) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setColsOpen(false);
      colsBtnRef.current?.focus();
    }
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [colsOpen]);

  const all = useMemo(() => rows || [], [rows]);
  const hasRows = all.length > 0;
  useEffect(() => {
    const viewport = viewportRef.current;
    const table = tableRef.current;
    if (!hasRows || !viewport || !table || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const inline = viewport.scrollWidth > viewport.clientWidth;
      const block = viewport.scrollHeight > viewport.clientHeight;
      setOverflow((current) => current.inline === inline && current.block === block ? current : { inline, block });
    });
    observer.observe(viewport);
    observer.observe(table);
    return () => observer.disconnect();
  }, [hasRows]);

  const choices = useMemo(() => columns.filter(c => !hidden.has(c.key) && (facets.has(c.key) || c.filterValue || c.key === breakdown?.key)).map(col => {
    const values = new Set(all.map(row => facetValue(row, col)).filter(Boolean));
    // Keep a selected value accessible even when a live refresh removes its last match.
    if (filters[col.key]) values.add(filters[col.key]);
    return { col, values: [...values].sort(columnCollator.compare) };
  }).filter(({ col, values }) => values.length > 1 || filters[col.key] || col.key === breakdown?.key), [columns, all, filters, hidden, breakdown]);
  const filtering = choices.some(({ col }) => filters[col.key]);
  const matches = useMemo(() => searchable ? filterRows(all, query, columns.filter(c => !hidden.has(c.key) && !actionColumn(c)).map(c => facets.has(c.key) && !c.searchValue ? { ...c, searchValue: row => { const v = facetValue(row, c); return v + ' ' + (LABEL_VI[v.toLowerCase()] || ''); } } : c)) : all, [searchable, all, query, columns, hidden]);
  const filtered = useMemo(() => {
    if (!filtering) return matches;
    return matches.filter(row => choices.every(({ col }) => !filters[col.key] || filters[col.key] === facetValue(row, col)));
  }, [matches, filtering, choices, filters]);
  const dimension = choices.find(c => c.col.key === breakdown?.key)?.col;
  const groups = useMemo(() => {
    if (!dimension) return [];
    const counts = new Map();
    for (const row of matches) {
      if (choices.some(({ col }) => col !== dimension && filters[col.key] && filters[col.key] !== facetValue(row, col))) continue;
      const key = facetValue(row, dimension) || 'Chưa xác định';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([id, value]) => ({
      id, value, label: LABEL_VI[id.toLowerCase()] || id,
      tone: breakdown.tone?.(id) ?? TONE[id.toLowerCase()],
    }));
  }, [matches, dimension, choices, filters, breakdown]);
  function applyFacet(key, value) {
    setFilters(old => ({ ...old, [key]: value }));
    setPage(1);
  }
  if (detailTitle && entity && intent?.entity === entity && intent !== handled) {
    const linked = all.find(row => row.id != null && String(row.id) === intent.id);
    if (linked) {
      setHandled(intent);
      setDetailKey(rowKeyOf(linked));
    }
  }
  useEffect(() => {
    if (intent && handled === intent) intent.consume?.();
  }, [handled, intent]);
  const detailRow = detailKey == null ? null : all.find((r, i) => rowKeyOf(r, i) === detailKey);
  if (detailKey != null && !detailRow) setDetailKey(null);
  // Từ khóa tìm nhanh đổi -> quay về trang 1 (điều chỉnh state ngay trong render,
  // theo khuyến nghị của React, thay vì setState trong effect gây render dây chuyền).
  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) { setPrevQuery(query); setPage(1); }
  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return filtered;
    const arr = [...filtered];
    arr.sort((a, b) => {
      const va = sortValue(a, col); const vb = sortValue(b, col);
      if (va == null || vb == null) return Number(va == null) - Number(vb == null);
      const cmp = ['number','bigint'].includes(typeof va) && ['number','bigint'].includes(typeof vb)
        ? (va < vb ? -1 : va > vb ? 1 : 0) : columnCollator.compare(String(va), String(vb));
      return sort.dir === 'asc' ? cmp : -cmp;
    });
    return arr;
  }, [filtered, sort, columns]);

  const visibleCols = columns.filter((c) => actionColumn(c) || !hidden.has(c.key));
  const dataColumns = visibleCols.filter((c) => !actionColumn(c)).length;
  // Phân trang phía client cho tập dữ liệu đã tải; reset về trang 1 khi lọc/sắp xếp đổi.
  const totalPages = pageSize ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const safePage = Math.min(page, totalPages);
  const paged = pageSize ? sorted.slice((safePage - 1) * pageSize, safePage * pageSize) : sorted;
  const canSort = sortable && columns.some(sortableColumn);
  const toggleSort = (c) => {
    if (!canSort || !sortableColumn(c)) return;
    setPage(1);
    setSort((s) => (!s || s.key !== c.key ? { key: c.key, dir: 'asc' } : s.dir === 'asc' ? { key: c.key, dir: 'desc' } : null));
  };

  if (!hasRows) {
    if (isValidElement(empty)) return empty;
    return <EmptyState title={typeof empty === 'string' ? empty : empty?.title || 'Chưa có dữ liệu'} hint={empty?.hint} action={empty?.action} icon={empty?.icon} />;
  }

  return (
    <div className={compact ? "tbl-block tbl-compact" : "tbl-block"}
      data-layout={wideTable ? 'table' : 'auto'}>
        {dimension && groups.length > 0 && <AnalyticsChart title={breakdown.title}
          description={breakdown.description || 'Trong danh sách đã tải · Chọn nhóm để lọc bảng'}
          type={groups.length > 6 ? 'bar' : (breakdown.type || 'distribution')}
          unit={breakdown.unit || 'bản ghi'} items={groups}
          updatedAt={breakdown.updatedAt} stale={breakdown.stale}
          selected={filters[dimension.key] || null}
          onSelect={({ id }) => applyFacet(dimension.key, filters[dimension.key] === id ? '' : id)} />}
        {filtering && <div className="active-filters" role="group" aria-label="Bộ lọc đang áp dụng">
          {choices.map(({ col }) => filters[col.key] && <button type="button" key={col.key}
            className="btn small ghost" onClick={() => applyFacet(col.key, '')}>
            {col.head} · {LABEL_VI[filters[col.key].toLowerCase()] || filters[col.key]} <span aria-hidden="true">×</span>
          </button>)}
        </div>}
        <div className="tbl-tools">
          <span className="tbl-count" aria-live="polite">
            {filtering || (searchable && query.trim()) ? <>{sorted.length} / {all.length} dòng{searchable && query.trim() ? ' khớp “' + query.trim() + '”' : ''}</> : <>{all.length} dòng</>}
            {pageInfo ? ' · ' + pageInfo : ''}
          </span>
          {choices.map(({ col, values }) => (
            <select key={col.key} className="record-select" aria-label={'Lọc theo ' + col.head} value={filters[col.key] || ''}
              onChange={e => { setFilters({ ...filters, [col.key]: e.target.value }); setPage(1); }}>
              <option value="">{col.head} · Tất cả</option>
              {values.map(v => <option key={v} value={v}>{LABEL_VI[v.toLowerCase()] || v}</option>)}
            </select>
          ))}
          {filtering && <button className="btn small ghost" type="button" onClick={() => { setFilters({}); setPage(1); }}>Xóa bộ lọc</button>}
          {!!defaultSize && all.length > Math.min(20, defaultSize) && (
            <select className="record-select" aria-label="Số dòng mỗi trang" value={pageSize} onChange={e => { setSize(Number(e.target.value)); setPage(1); }}>
              {[...new Set([20, 50, 100, defaultSize])].sort((a,b) => a-b).map(n => <option key={n} value={n}>{n} dòng / trang</option>)}
            </select>
          )}
          <div className="tbl-layout-tools">
            {!wideTable && canSort && <select aria-label="Sắp xếp bản ghi" className="record-select"
              value={sort ? JSON.stringify([sort.key, sort.dir]) : ''}
              onChange={event => {
                const [key, dir] = event.target.value ? JSON.parse(event.target.value) : [];
                setSort(dir ? { key, dir } : null);
                setPage(1);
                viewportRef.current?.scrollTo?.({ top: 0 });
              }}>
              <option value="">Sắp xếp mặc định</option>
              {visibleCols.filter(sortableColumn).flatMap(c => ['asc', 'desc'].map(dir =>
                <option key={c.key + dir} value={JSON.stringify([c.key, dir])}>
                  {c.head || c.label || c.key} · {dir === 'asc' ? 'Tăng dần' : 'Giảm dần'}
                </option>))}
            </select>}
            <button type="button" className="btn ghost small" onClick={() => setWideTable(v => !v)}>
              {wideTable ? 'Dạng thẻ' : 'Dạng bảng'}
            </button>
          </div>
          {overflow.inline && <div className="tbl-scroll-hint" role="group" aria-label="Cuộn cột">
            <span id={scrollHintId}>Cuộn ngang</span>
            {[-1, 1].map(direction => (
              <button key={direction} type="button" className="btn small ghost"
                aria-label={direction < 0 ? 'Xem cột bên trái' : 'Xem cột bên phải'}
                onClick={() => {
                  const region = viewportRef.current;
                  region.scrollBy({ left: direction * Math.floor(region.clientWidth * 0.8) });
                }}>
                <Icon name="chevronRight" size={16} />
              </button>
            ))}
          </div>}
          {columns.length > 2 && <div className="pop-wrap" ref={colsRef} onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setColsOpen(false);
          }}>
            <button ref={colsBtnRef} type="button" className="btn small ghost" aria-expanded={colsOpen} aria-controls={colsOpen ? colsPopId : undefined} onClick={() => setColsOpen((v) => !v)}>
              <Icon name="filter" size={13} />Cột ({visibleCols.length}/{columns.length})
            </button>
            {colsOpen && (
              <div id={colsPopId} className="popover popover-cols" role="group" aria-label="Ẩn hiện cột">
                <label className="popover-check"><input type="checkbox" checked={compact} onChange={e => setCompact(e.target.checked)} />Dòng thu gọn</label>
                <div className="popover-head">Hiển thị cột</div>
                {columns.map((c) => (
                  <label key={c.key} className="popover-check">
                    <input type="checkbox" disabled={actionColumn(c) || (dataColumns <= 1 && !hidden.has(c.key))} checked={!hidden.has(c.key)} onChange={() => {
                      setHidden((current) => {
                        const next = new Set(current);
                        if (next.has(c.key)) next.delete(c.key);
                        else next.add(c.key);
                        return next;
                      });
                      if (!hidden.has(c.key) && filters[c.key]) applyFacet(c.key, '');
                      if (sort?.key === c.key && !hidden.has(c.key)) {
                        setSort(null);
                        setPage(1);
                      }
                    }} />
                    <span>{c.head || (actionColumn(c) ? 'Thao tác' : c.key)}</span>
                  </label>
                ))}
              </div>
            )}
          </div>}
        </div>
      <div ref={viewportRef} className={'tbl-wrap' + (sticky ? ' tbl-wrap-sticky' : '')}
        tabIndex={overflow.inline || overflow.block ? 0 : undefined}
        role="region" aria-label={caption || 'Bảng dữ liệu'} aria-describedby={overflow.inline ? scrollHintId : undefined}>
        <table ref={tableRef} className={'tbl' + (sticky ? ' tbl-sticky' : '')}>
          {caption && <caption>{caption}</caption>}
          <thead>
            <tr>
              {visibleCols.map((c) => {
                const active = sort && sort.key === c.key;
                const thSortable = canSort && sortableColumn(c);
                return (
                  <th key={c.key} scope="col" aria-label={c.head || c.label || (actionColumn(c) ? 'Thao tác' : c.key)}
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={[c.align === 'right' ? 'num' : '', c.width ? 'col-fixed' : '', thSortable ? 'th-sortable' : ''].filter(Boolean).join(' ') || undefined}
                    style={c.width ? { width: c.width } : undefined}>
                    {thSortable ? (
                      <button type="button" className={'th-btn' + (active ? ' active' : '')} onClick={() => toggleSort(c)}>
                        {c.head || c.label || c.key}
                        <Icon name={active ? (sort.dir === 'asc' ? 'arrowUp' : 'arrowDown') : 'chevronDown'} size={11} className={'th-sort-icon' + (active ? ' active' : '')} />
                      </button>
                    ) : c.head || c.label || (actionColumn(c) ? 'Thao tác' : c.key)}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {paged.map((r, i) => {
              const k = rowKeyOf(r, (safePage - 1) * (pageSize || 0) + i);
              const isSelected = detailKey === k || (selected != null && k === selected);
              const isFlash = flash != null && String(k) === flash;
              return (
                <tr
                  key={typeof k === 'object' ? 'row-' + indices.get(r) : k}
                  tabIndex={onRowClick ? 0 : undefined}
                  onKeyDown={onRowClick ? (e) => {
                    if (e.target === e.currentTarget && ['Enter', ' '].includes(e.key)) {
                      e.preventDefault();
                      e.currentTarget.click();
                    }
                  } : undefined}
                  onClick={onRowClick ? (e) => {
                    if (e.target.closest('a, button, label, input, select, textarea, [role="button"]')) return;
                    setSelected(k);
                    onRowClick(r);
                  } : undefined}
                  className={[onRowClick ? 'clickable' : '', isSelected ? 'selected' : '', isFlash ? 'updated' : ''].filter(Boolean).join(' ') || undefined}
                  aria-selected={onRowClick ? isSelected : undefined}
                >
                  {visibleCols.map((c, j) => (
                    <td key={c.key} data-field={c.head || c.label || (actionColumn(c) ? 'Thao tác' : c.key)}
                      className={c.align === 'right' ? 'num' : actionColumn(c) ? 'tbl-actions' : undefined}>
                      <div className="cell-content">
                        {detailTitle && j === 0 && <button type="button" className="record-open" aria-haspopup="dialog"
                          aria-label={detailTitle + ' · dòng ' + ((safePage - 1) * (pageSize || 0) + i + 1)} onClick={() => setDetailKey(k)}>
                          <Icon name="arrowRight" size={14} />
                        </button>}
                        {cell(r, c)}
                      </div>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!sorted.length && (
          <div className="tbl-no-match">
            <EmptyState title="Không có dòng khớp" hint={filtering ? 'Thử thay đổi bộ lọc hoặc xóa từ khóa tìm kiếm.' : `Không tìm thấy “${query.trim()}”. Xóa từ khóa ở ô tìm nhanh để xem lại toàn bộ.`} />
          </div>
        )}
      {!!pageSize && sorted.length > pageSize && (
        <Pager page={safePage} pageSize={pageSize} total={sorted.length} onPage={setPage} />
      )}
      {detailTitle && detailRow && <Drawer open title={detailTitle} onClose={() => setDetailKey(null)}>
        <div className="record-summary">
          <strong>{visibleCols.filter(c => ['code', 'ref_code', 'sku', 'name', 'id'].includes(c.key)).map(c => detailRow[c.key]).find(v => v != null) ?? detailTitle}</strong>
          {detailRow.status && visibleCols.some(c => c.key === 'status') && <StatusBadge value={detailRow.status} />}
        </div>
        <dl className="record-fields">
          {visibleCols.filter(c => !actionColumn(c)).map(c => (
            <div key={c.key}><dt>{c.head || c.label || c.key}</dt><dd>{c.detail?.(detailRow) ?? cell(detailRow, c) ?? '—'}</dd></div>
          ))}
        </dl>
        {renderDetail?.(detailRow)}
        {columns.some(c => c.detailAction) && <div className="btn-row record-actions">
          {columns.filter(c => c.detailAction).map(c => <span key={c.key}>{c.detailAction(detailRow, () => setDetailKey(null))}</span>)}
        </div>}
      </Drawer>}
    </div>
  );
}

/* ---------- Pager ---------- */
export function Pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <span className="pager-info" aria-live="polite">Trang {page} / {pages} · {total} dòng</span>
      <div className="pager-btns">
        <button type="button" className="btn small ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>Trang trước</button>
        <button type="button" className="btn small ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>Trang sau</button>
      </div>
    </div>
  );
}

const DIALOG_CONTROLS = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function trapDialogTab(event, dialog) {
  if (event.key !== 'Tab' || !dialog) return;
  const controls = dialog.querySelectorAll(DIALOG_CONTROLS);
  const first = controls[0];
  const last = controls[controls.length - 1];
  const current = document.activeElement;
  if ((event.shiftKey && current === first) || (!event.shiftKey && current === last) || current === dialog || !controls.length) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

// Portals are direct children of body. Restore only state this layer owns.
function isolateDialog(panel) {
  const layer = panel?.parentElement;
  if (!layer) return () => {};
  const siblings = Array.from(document.body.children).filter(el =>
    el !== layer && !el.inert && !el.hasAttribute('inert') && !['SCRIPT','STYLE','LINK'].includes(el.tagName));
  const overflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  siblings.forEach(el => { el.inert = true; });
  return () => {
    siblings.forEach(el => { el.inert = false; });
    document.body.style.overflow = overflow;
  };
}

/* ---------- Confirm dialog ---------- */
export function ConfirmDialog({ open, title, body, confirmLabel = 'Xác nhận', onCancel, onConfirm, busy, danger, onClose, disabled = false }) {
  const okRef = useRef(null);
  const cancelRef = useRef(null);
  const dlgRef = useRef(null);
  const prevFocusRef = useRef(null);
  const titleId = useId();
  const close = onClose || onCancel;
  // Callback/trạng thái mới nhất cho trình xử lý phím gắn 1 lần: chỉ GHI ref trong effect
  // (ghi lúc render sẽ sai khi React render đồng thời).
  const closeRef = useRef(close);
  const busyRef = useRef(busy);
  useEffect(() => { closeRef.current = close; busyRef.current = busy; }, [close, busy]);
  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement;
    const target = danger ? cancelRef.current : okRef.current;
    (target?.disabled ? dlgRef.current : target || dlgRef.current)?.focus({ preventScroll: true });
    const release = isolateDialog(dlgRef.current);
    return () => {
      release();
      const prev = prevFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (open && document.activeElement === document.body) {
      dlgRef.current?.focus({ preventScroll: true });
    }
  }, [open, busy, disabled]);
  if (!open) return null;
  return createPortal(
    <div className="dlg-scrim" onClick={(e) => { if (e.target === e.currentTarget && !busy) close?.(); }}>
      <div ref={dlgRef} className={'dlg' + (danger ? ' dlg-danger' : '')} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy || undefined} tabIndex={-1} onKeyDown={(event) => {
        if (event.defaultPrevented || event.isComposing || event.nativeEvent.isComposing || event.target.closest('[role="dialog"]') !== event.currentTarget) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          if (!busyRef.current) closeRef.current?.();
        }
        trapDialogTab(event, event.currentTarget);
      }}>
        <div className="dlg-head">
          <span className={'dlg-icon ' + (danger ? 'danger' : 'primary')}><Icon name={danger ? 'alert' : 'shield'} size={18} /></span>
          <h2 id={titleId}>{title}</h2>
        </div>
        <div className="dlg-body">{typeof body === 'string' ? <p>{body}</p> : body}</div>
        <div className="dlg-foot">
          <button ref={cancelRef} type="button" className="btn ghost" onClick={close} disabled={busy}>Hủy</button>
          <button ref={okRef} type="button" className={'btn' + (danger ? ' danger' : '')} onClick={onConfirm} disabled={busy || disabled} aria-busy={busy || undefined}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---------- Drawer (chi tiết ngữ cảnh) ---------- */
export function Drawer({ open, title, onClose, children, footer }) {
  const titleId = useId();
  const panelRef = useRef(null);
  const prevFocusRef = useRef(null);
  // Giữ callback mới nhất trong ref nhưng chỉ GHI trong effect (không ghi ref lúc render).
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open) return undefined;
    prevFocusRef.current = document.activeElement;
    const panel = panelRef.current;
    (panel?.querySelector(DIALOG_CONTROLS) || panel)?.focus({ preventScroll: true });
    const release = isolateDialog(panel);
    return () => {
      release();
      const prev = prevFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="drawer-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <aside ref={panelRef} className="drawer" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={(event) => {
        if (event.defaultPrevented || event.isComposing || event.nativeEvent.isComposing || event.target.closest('[role="dialog"]') !== event.currentTarget) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          closeRef.current?.();
        }
        trapDialogTab(event, event.currentTarget);
      }}>
        <header className="drawer-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="close" size={16} /></button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </aside>
    </div>,
    document.body,
  );
}

/* ---------- Tabs (trong trang) ----------
   Theo mẫu WAI-ARIA tabs: chỉ tab đang chọn nằm trong tab order (roving tabindex),
   ←/→/Home/End di chuyển và kích hoạt tab — người dùng bàn phím không phải Tab qua từng tab. */
export function Tabs({ items, value, onChange, ariaLabel = 'Chọn mục', panelId }) {
  const instanceId = useId();
  const tabList = useActiveMarker(value);
  const previousTab = useRef(value);
  useLayoutEffect(() => {
    const changed = previousTab.current !== value;
    previousTab.current = value;
    if (!changed || !panelId || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const panel = document.getElementById(panelId);
    const motion = panel?.animate?.([
      { opacity: .48, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' },
    ], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
    return () => motion?.cancel();
  }, [value, panelId]);
  const tabId = (id) => `${panelId || instanceId}-tab-${id}`;
  function onKeyDown(e) {
    const i = items.findIndex((it) => it.id === value);
    if (i < 0) return;
    let next = null;
    if (e.key === 'ArrowRight') next = (i + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next == null) return;
    e.preventDefault();
    onChange(items[next].id);
    // Chuyển focus theo tab vừa kích hoạt (component render lại ngay sau đó).
    requestAnimationFrame(() => document.getElementById(tabId(items[next].id))?.focus());
  }
  return (
    <div ref={tabList} className="tabset" role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}>
      {items.map((it) => (
        <button
          key={it.id}
          id={tabId(it.id)}
          type="button"
          role="tab"
          aria-selected={value === it.id}
          aria-controls={panelId}
          tabIndex={value === it.id ? 0 : -1}
          className={'tab' + (value === it.id ? ' active' : '')}
          onClick={() => onChange(it.id)}
        >
          {value === it.id && <span aria-hidden="true" className="tab-marker" />}
          {it.icon && <Icon name={it.icon} size={15} />}
          {it.label}
          {it.count != null && <span className="tab-count">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------- KPI ---------- */

/**
 * Đếm số 0 -> giá trị khi KPI xuất hiện LẦN ĐẦU (mount).
 *
 * Ràng buộc THẬT (đã gặp lỗi): con số phải đúng ngay trong DOM, hiệu ứng chỉ là
 * trang trí. Vì vậy:
 *   - DOM luôn chứa giá trị cuối (sr-only) => test/assistive tech đọc đúng số,
 *     không phụ thuộc rAF có chạy hay không (jsdom, tab bị ẩn, máy chậm);
 *   - số đang đếm là aria-hidden (trang trí), kèm timeout chốt về giá trị cuối;
 *   - prefers-reduced-motion -> không đếm, render thẳng;
 *   - giá trị đổi do realtime/refetch -> cập nhật ngay, không đếm lại (không nhấp nháy).
 */
export function CountUp({ value, format = (v) => v, duration = 620 }) {
  const target = Number(value);
  const valid = Number.isFinite(target);

  // Quyet dinh 1 lan luc mount (khong doc ref trong render): luu thanh state.
  const [canAnimate] = useState(() => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return false;
    const reduce = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return !reduce;
  });
  const [done, setDone] = useState(() => !canAnimate);
  const [shown, setShown] = useState(0);
  const mountTargetRef = useRef(valid ? target : 0);

  useEffect(() => {
    if (!valid || done) return undefined;
    const to = mountTargetRef.current;
    if (to === 0) { setDone(true); return undefined; }

    const start = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    // Chot gia tri cuoi: neu khung hinh bi bo (tab an / jsdom) thi DOM van phai dung so.
    const settle = setTimeout(() => { setShown(to); setDone(true); }, duration + 120);
    let raf = 0;
    const tick = (now) => {
      const p = Math.min(1, (now - start) / duration);
      setShown(to * (1 - Math.pow(1 - p, 3))); // easeOutCubic: nhanh roi cham dan
      if (p < 1) raf = requestAnimationFrame(tick);
      else { setShown(to); setDone(true); clearTimeout(settle); }
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); clearTimeout(settle); };
  }, [duration, valid, done]);

  if (!valid) return <>{value}</>;
  const finalText = format(target);
  if (done) return <>{finalText}</>;
  return (
    <>
      <span aria-hidden="true">{format(shown)}</span>
      <span className="sr-only">{finalText}</span>
    </>
  );
}

export function KpiHero({ label, value, delta, hint, tone = 'brand', icon = 'chart', footer, count, format }) {
  return (
    <article className={'kpi-hero kpi-' + tone}>
      <div className="kpi-hero-top">
        <span className="kpi-label">{label}</span>
        <span className="kpi-icon"><Icon name={icon} size={17} /></span>
      </div>
      <div className="kpi-hero-value">
        {/* Chỉ đếm khi caller truyền `count` (số thật); mặc định render nguyên `value`. */}
          {count == null ? (value ?? 'Chưa có dữ liệu') : <CountUp value={count} format={format || ((v) => Math.round(v).toLocaleString('vi-VN'))} />}
      </div>
      <div className="kpi-hero-foot">
        {delta != null && <span className={'delta ' + (Number(delta) >= 0 ? 'up' : 'down')}><Icon name={Number(delta) >= 0 ? 'arrowUp' : 'arrowDown'} size={12} />{Math.abs(Number(delta))}%</span>}
        {hint && <span className="kpi-hint">{hint}</span>}
        {footer}
      </div>
    </article>
  );
}

export function KpiCard({ label, value, hint, tone = 'neutral', icon, onDetails }) {
  return (
    <article className={'kpi kpi-' + tone} data-long={String(value ?? '').length >= 13 || undefined}>
      <div className="kpi-top">
        <span className="kpi-label">{label}</span>
        {icon && <span className="kpi-icon"><Icon name={icon} size={15} /></span>}
      </div>
      <div className="kpi-value" style={typeof value === 'string' && /\d/.test(value)
        ? { '--metric-width': Math.max(1, value.length) } : undefined}>{value ?? 'Chưa có dữ liệu'}</div>
      {hint && <div className="kpi-hint">{hint}</div>}
      {onDetails && <button type="button" className="btn ghost small" aria-label={'Xem bản ghi · ' + label} aria-haspopup="dialog" onClick={onDetails}>Xem bản ghi</button>}
    </article>
  );
}

/* ---------- Sparkline (SVG thuần, không thư viện) ---------- */
export function Sparkline({ points = [], width = 120, height = 32, tone = 'accent' }) {
  const d = useMemo(() => {
    const nums = points.map(Number).filter((n) => Number.isFinite(n));
    if (nums.length < 2) return '';
    const min = Math.min(...nums); const max = Math.max(...nums);
    const span = max - min || 1;
    return nums.map((n, i) => {
      const x = (i / (nums.length - 1)) * width;
      const y = height - ((n - min) / span) * (height - 4) - 2;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
  }, [points, width, height]);
  if (!d) return null;
  return (
    <svg className={'spark spark-' + tone} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ---------- Bar list (phân bố dữ liệu thật) ---------- */
export function BarList({ items, valueFmt = (v) => v, tone = 'accent' }) {
  const max = Math.max(1, ...items.map((i) => Number(i.value) || 0));
  if (!items.length) return <EmptyState title="Chưa có số liệu" hint="Biểu đồ sẽ hiện khi API trả dữ liệu." />;
  return (
    <ul className={'barlist barlist-' + tone}>
      {items.map((it) => (
        <li key={it.label}>
          <span className="barlist-label" title={it.label}>{it.label}</span>
          <span className="barlist-track"><span className="barlist-fill" style={{ width: `${Math.max(2, (Number(it.value) || 0) / max * 100)}%` }} /></span>
          <span className="barlist-value">{valueFmt(it.value)}</span>
        </li>
      ))}
    </ul>
  );
}

/* ---------- Activity timeline ---------- */
export function Timeline({ items }) {
  if (!items.length) return <EmptyState title="Chưa có hoạt động" hint="Sự kiện nghiệp vụ sẽ xuất hiện tại đây." icon="clock" />;
  return (
    <ol className="timeline">
      {items.map((it, i) => (
        <li key={it.key ?? i} className={'timeline-item tone-' + (it.tone || 'neutral')}>
          <span className="timeline-dot" aria-hidden="true" />
          <div className="timeline-content">
            <div className="timeline-title">{it.title}</div>
            {it.desc && <div className="timeline-desc">{it.desc}</div>}
            {it.meta && <div className="timeline-meta">{it.meta}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ---------- Mutation hook ----------
   Chống gửi lặp bằng KHÓA REF, không bằng state `busy`: hai cú click trong cùng
   một tick đều đọc `busy === false` (setState chưa áp dụng) và sẽ gửi 2 request.
   Ref đổi giá trị đồng bộ nên chỉ request đầu tiên đi qua. `busy` vẫn được giữ
   để giao diện hiển thị trạng thái đang chạy. */
export function useMutation(fn) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const lockRef = useRef(false);
  const aliveRef = useRef(true);
  // Dat lai true trong effect: StrictMode chay setup -> cleanup -> setup, neu
  // cleanup gan false ma setup khong gan lai true thi busy se khong bao gio tat.
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);

  const run = useCallback(async (...args) => {
    if (lockRef.current) return undefined;
    lockRef.current = true;
    setBusy(true);
    setError(null);
    try {
      return await fn(...args);
    } catch (e) {
      if (aliveRef.current) setError(e);
      throw e;
    } finally {
      lockRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  }, [fn]);

  return { run, busy, error, setError };
}
