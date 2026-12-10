import { useEffect, useId, useRef, useState } from 'react';
import { errText } from '../hooks/useApi.js';

/* ---------- Page header ---------- */
export function PageHeader({ title, desc, actions }) {
  return (
    <div className="sechd" style={{ marginBottom: 16 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: '1.35rem' }}>{title}</h2>
        {desc && <p style={{ margin: '4px 0 0', color: 'var(--ink-400)', fontSize: '.9rem' }}>{desc}</p>}
      </div>
      {actions && <div className="btn-row">{actions}</div>}
    </div>
  );
}

/* ---------- Section card ---------- */
export function SectionCard({ title, desc, actions, children }) {
  return (
    <section className="card" aria-label={title}>
      <div className="sechd">
        <div>
          <h3 style={{ margin: 0 }}>{title}</h3>
          {desc && <p style={{ margin: '2px 0 0', color: 'var(--ink-400)', fontSize: '.85rem' }}>{desc}</p>}
        </div>
        {actions && <div className="btn-row">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/* ---------- Status badge: nhãn tiếng Việt có dấu + màu (U4/U5-text) ---------- */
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
};
export function StatusBadge({ value, tone }) {
  const v = String(value ?? '—');
  const key = v.toLowerCase();
  const t = tone || TONE[key] || 'neutral';
  const label = LABEL_VI[key] || v;
  return <span className={'badge ' + t}>{label}</span>;
}

/* ---------- Data states ---------- */
export function LoadingState({ label = 'Đang tải dữ liệu…' }) {
  return (
    <div className="state" role="status" aria-live="polite" aria-label={label}>
      <div className="skel" style={{ width: '100%' }} aria-hidden="true"><i /><i style={{ width: '80%' }} /><i style={{ width: '60%' }} /></div>
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({ title = 'Chưa có dữ liệu', hint, action }) {
  return (
    <div className="state">
      <strong>{title}</strong>
      {hint && <span style={{ fontSize: '.9rem' }}>{hint}</span>}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }) {
  const forbidden = error && (error.status === 403);
  return (
    <div className="alert err" role="alert">
      <div style={{ flex: 1 }}>
        <strong>{forbidden ? 'Không có quyền truy cập' : 'Không tải được dữ liệu'}</strong>
        <div>{errText(error)}</div>
        {error && error.code && <div style={{ fontSize: '.8rem', opacity: .8 }}>Mã lỗi: {String(error.code)}</div>}
      </div>
      {onRetry && <button className="btn small ghost" onClick={onRetry}>Thử lại</button>}
    </div>
  );
}

/* ---------- Form field ---------- */
export function FormField({ label, hint, error, children, htmlFor }) {
  return (
    <label className="field" htmlFor={htmlFor}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
      {error && <span className="ferr" role="alert">{error}</span>}
    </label>
  );
}

/* ---------- Data table (cột số căn phải qua align="right") ---------- */
export function DataTable({ caption, columns, rows, keyOf, empty }) {
  if (!rows || !rows.length) {
    return <EmptyState title={empty?.title || 'Chưa có dữ liệu'} hint={empty?.hint} action={empty?.action} />;
  }
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        {caption && <caption>{caption}</caption>}
        <thead><tr>{columns.map((c) => <th key={c.key} scope="col" style={c.align === 'right' ? { textAlign: 'right' } : undefined}>{c.head}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={keyOf ? keyOf(r, i) : (r.id ?? i)}>
              {columns.map((c) => <td key={c.key} style={c.align === 'right' ? { textAlign: 'right' } : undefined}>{c.render ? c.render(r) : r[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Phân trang đơn giản (limit/offset) ---------- */
export function Pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="btn-row" style={{ marginTop: 8 }}>
      <button type="button" className="btn small ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>Trang trước</button>
      <span>Trang {page}/{pages}</span>
      <button type="button" className="btn small ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>Trang sau</button>
    </div>
  );
}

/* ---------- Confirm dialog: focus trap thật, trả focus, khóa khi busy (U5) ---------- */
export function ConfirmDialog({ open, title, body, confirmLabel = 'Xác nhận', onCancel, onConfirm, busy, danger, onClose }) {
  const okRef = useRef(null);
  const cancelRef = useRef(null);
  const dlgRef = useRef(null);
  const prevFocusRef = useRef(null);
  const titleId = useId();
  const close = onClose || onCancel;
  // Callback/busy qua ref: effect chi chay khi mo/dong, khong chay lai moi render
  // (neu phu thuoc callback inline moi, focus bi keo ve nut Xac nhan khi dang go -> space kich hoat nut).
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
      <div ref={dlgRef} className="dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <h2 id={titleId}>{title}</h2>
        <div>{typeof body === 'string' ? <p>{body}</p> : body}</div>
        <div className="dlg-foot">
          <button ref={cancelRef} type="button" className="btn ghost" onClick={close} disabled={busy}>Hủy</button>
          <button ref={okRef} type="button" className={'btn' + (danger ? ' danger' : '')} onClick={onConfirm} disabled={busy}>{busy ? 'Đang gửi…' : confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Mutation hook: chong double-submit (khong thay idempotency backend) ---------- */
export function useMutation(fn) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function run(...args) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await fn(...args);
      return out;
    } catch (e) {
      setError(e);
      throw e;
    } finally {
      setBusy(false);
    }
  }
  return { run, busy, error, setError };
}
