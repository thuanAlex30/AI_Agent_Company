import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { errText } from '../hooks/useApi.js';
import { Icon } from './icons.jsx';

/* =========================================================================
   BizOps Design System 2.0 — shared primitives.
   Mọi tab dùng chung các thành phần này để giao diện nhất quán tuyệt đối.
   ========================================================================= */

/* ---------- Page header (editorial) ---------- */
export function PageHeader({ title, desc, actions, eyebrow, meta }) {
  return (
    <header className="page-head">
      <div className="page-head-main">
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h2 className="page-title">{title}</h2>
        {desc && <p className="page-desc">{desc}</p>}
        {meta && <div className="page-meta">{meta}</div>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/* ---------- Section card ---------- */
export function SectionCard({ title, desc, actions, children, className = '', dense }) {
  return (
    <section className={'panel' + (dense ? ' panel-dense' : '') + (className ? ' ' + className : '')} aria-label={title}>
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
  info: 'info', low: 'info', easy: 'info', spec: 'info', unpaid: 'info', current: 'info', held: 'warn', refund_queued: 'warn',
};
const LABEL_VI = {
  overdue: 'Quá hạn', cancelled: 'Đã hủy', canceled: 'Đã hủy', refunded: 'Đã hoàn tiền',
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
};
export function StatusBadge({ value, tone, dot = true }) {
  const v = String(value ?? '—');
  const key = v.toLowerCase();
  const t = tone || TONE[key] || 'neutral';
  const label = LABEL_VI[key] || v;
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
    <div className="state" role="status" aria-live="polite" aria-label={label}>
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
      {onRetry && <button className="btn small ghost" onClick={onRetry}><Icon name="refresh" size={14} />Thử lại</button>}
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
  return (
    <label className="field" htmlFor={htmlFor}>
      <span className="field-label">{label}</span>
      {children}
      {hint && <small className="field-hint">{hint}</small>}
      {error && <span className="ferr" role="alert">{error}</span>}
    </label>
  );
}

/* ---------- Data table / enterprise data grid ---------- */
export function DataTable({ caption, columns, rows, keyOf, empty, sticky = true, onRowClick }) {
  if (!rows || !rows.length) {
    return <EmptyState title={empty?.title || 'Chưa có dữ liệu'} hint={empty?.hint} action={empty?.action} />;
  }
  return (
    <div className="tbl-wrap">
      <table className={'tbl' + (sticky ? ' tbl-sticky' : '')}>
        {caption && <caption>{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={[c.align === 'right' ? 'num' : '', c.width ? 'col-fixed' : ''].filter(Boolean).join(' ') || undefined} style={c.width ? { width: c.width } : undefined}>
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={keyOf ? keyOf(r, i) : (r.id ?? i)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={onRowClick ? 'clickable' : undefined}>
              {columns.map((c) => (
                <td key={c.key} className={c.align === 'right' ? 'num' : undefined}>{c.render ? c.render(r) : r[c.key]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Pager ---------- */
export function Pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <span className="pager-info">Trang {page} / {pages} · {total} dòng</span>
      <div className="pager-btns">
        <button type="button" className="btn small ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>Trang trước</button>
        <button type="button" className="btn small ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>Trang sau</button>
      </div>
    </div>
  );
}

/* ---------- Confirm dialog ---------- */
export function ConfirmDialog({ open, title, body, confirmLabel = 'Xác nhận', onCancel, onConfirm, busy, danger, onClose }) {
  const okRef = useRef(null);
  const cancelRef = useRef(null);
  const dlgRef = useRef(null);
  const prevFocusRef = useRef(null);
  const titleId = useId();
  const close = onClose || onCancel;
  const closeRef = useRef(close); closeRef.current = close;
  const busyRef = useRef(busy); busyRef.current = busy;
  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement;
    const target = danger ? cancelRef.current : okRef.current;
    if (target) target.focus(); else dlgRef.current?.focus();
    function onKey(e) {
      if (e.key === 'Escape') { if (!busyRef.current) closeRef.current?.(); return; }
      if (e.key !== 'Tab' || !dlgRef.current) return;
      const focusables = dlgRef.current.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
      if (!focusables.length) return;
      const first = focusables[0]; const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      const prev = prevFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;
  return (
    <div className="dlg-scrim" onClick={(e) => { if (e.target === e.currentTarget && !busy) close?.(); }}>
      <div ref={dlgRef} className={'dlg' + (danger ? ' dlg-danger' : '')} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="dlg-head">
          <span className={'dlg-icon ' + (danger ? 'danger' : 'primary')}><Icon name={danger ? 'alert' : 'shield'} size={18} /></span>
          <h2 id={titleId}>{title}</h2>
        </div>
        <div className="dlg-body">{typeof body === 'string' ? <p>{body}</p> : body}</div>
        <div className="dlg-foot">
          <button ref={cancelRef} type="button" className="btn ghost" onClick={close} disabled={busy}>Hủy</button>
          <button ref={okRef} type="button" className={'btn' + (danger ? ' danger' : '')} onClick={onConfirm} disabled={busy}>
            {busy ? 'Đang gửi…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Drawer (chi tiết ngữ cảnh) ---------- */
export function Drawer({ open, title, onClose, children, footer }) {
  const titleId = useId();
  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) { if (e.key === 'Escape') onClose?.(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="drawer-scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="drawer-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="close" size={16} /></button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </aside>
    </div>
  );
}

/* ---------- Tabs (trong trang) ---------- */
export function Tabs({ items, value, onChange, ariaLabel = 'Chọn mục' }) {
  return (
    <div className="tabset" role="tablist" aria-label={ariaLabel}>
      {items.map((it) => (
        <button key={it.id} type="button" role="tab" aria-selected={value === it.id} className={'tab' + (value === it.id ? ' active' : '')} onClick={() => onChange(it.id)}>
          {it.icon && <Icon name={it.icon} size={15} />}
          {it.label}
          {it.count != null && <span className="tab-count">{it.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ---------- KPI ---------- */
export function KpiHero({ label, value, delta, hint, tone = 'brand', icon = 'chart', footer }) {
  return (
    <article className={'kpi-hero kpi-' + tone}>
      <div className="kpi-hero-top">
        <span className="kpi-label">{label}</span>
        <span className="kpi-icon"><Icon name={icon} size={17} /></span>
      </div>
      <div className="kpi-hero-value">{value}</div>
      <div className="kpi-hero-foot">
        {delta != null && <span className={'delta ' + (Number(delta) >= 0 ? 'up' : 'down')}><Icon name={Number(delta) >= 0 ? 'arrowUp' : 'arrowDown'} size={12} />{Math.abs(Number(delta))}%</span>}
        {hint && <span className="kpi-hint">{hint}</span>}
        {footer}
      </div>
    </article>
  );
}

export function KpiCard({ label, value, hint, tone = 'neutral', icon }) {
  return (
    <article className={'kpi kpi-' + tone}>
      <div className="kpi-top">
        <span className="kpi-label">{label}</span>
        {icon && <span className="kpi-icon"><Icon name={icon} size={15} /></span>}
      </div>
      <div className="kpi-value">{value}</div>
      {hint && <div className="kpi-hint">{hint}</div>}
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

/* ---------- Mutation hook ---------- */
export function useMutation(fn) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function run(...args) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      return await fn(...args);
    } catch (e) {
      setError(e);
      throw e;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, setError };
}
