// NotificationCenter.jsx — chuong thong bao + dropdown gan day.
//
// Du lieu den tu useNotifications (realtime SSE + API lich su). KHONG tu goi API
// rieng: 1 nguon su that, tranh 2 ket noi / 2 lan tai.
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

/** Thoi gian tuong doi tieng Viet; cap nhat lai moi 60s khi dang mo. */
export function relTime(iso, now = Date.now()) {
  if (!iso) return '';
  const t = new Date(String(iso).replace(' ', 'T')).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return 'vừa xong';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' phút trước';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' giờ trước';
  const d = Math.floor(h / 24);
  if (d < 30) return d + ' ngày trước';
  return new Date(t).toLocaleDateString('vi-VN');
}

const CATEGORY_ICON = {
  approval: 'approvals', order: 'sales', inventory: 'ops',
  hr: 'hr', cskh: 'cskh', system: 'spark',
};
const PRIORITY_LABEL = { low: 'Thấp', normal: 'Bình thường', high: 'Cao', urgent: 'Khẩn cấp' };
const PRIORITY_TONE = { low: 'info', normal: 'neutral', high: 'warn', urgent: 'err' };

export function categoryIcon(category) { return CATEGORY_ICON[category] || 'bell'; }
export function priorityLabel(p) { return PRIORITY_LABEL[p] || PRIORITY_LABEL.normal; }
export function priorityTone(p) { return PRIORITY_TONE[p] || 'neutral'; }

/**
 * 1 dong thong bao (dung chung dropdown + trang day du).
 * Toan bo noi dung do React escape => khong co XSS tu title/body.
 */
export function NotificationRow({ n, onOpen, onRead, onRemove, compact, flash }) {
  const unread = !n.read_at;
  // `flash` = moc thoi gian su kien moi nhat cua dong nay. Dong MOI duoc them vao
  // list da co key rieng => animation tu chay 1 lan, khong can setTimeout.
  return (
    <li className={'notif-row' + (unread ? ' unread' : '') + (compact ? ' compact' : '') + (flash ? ' fresh' : '')}>
      <button
        type="button"
        className="notif-row-main"
        onClick={() => onOpen && onOpen(n)}
        aria-label={(unread ? 'Chưa đọc: ' : '') + n.title}
      >
        <span className={'notif-row-icon tone-' + priorityTone(n.priority)} aria-hidden="true">
          <Icon name={categoryIcon(n.category)} size={14} />
        </span>
        <span className="notif-row-text">
          <b>{n.title}</b>
          {n.body && <em>{n.body}</em>}
          <span className="notif-row-meta">
            <span>{relTime(n.created_at)}</span>
            {n.priority && n.priority !== 'normal' && (
              <span className={'badge mini ' + priorityTone(n.priority)}>{priorityLabel(n.priority)}</span>
            )}
          </span>
        </span>
        {unread && <span className="notif-row-dot" aria-hidden="true" />}
      </button>
      <span className="notif-row-actions">
        {unread && onRead && (
          <button type="button" className="icon-btn tiny" aria-label="Đánh dấu đã đọc" title="Đánh dấu đã đọc" onClick={() => onRead(n.id)}>
            <Icon name="check" size={13} />
          </button>
        )}
        {onRemove && (
          <button type="button" className="icon-btn tiny" aria-label="Xóa thông báo" title="Xóa thông báo" onClick={() => onRemove(n.id)}>
            <Icon name="close" size={12} />
          </button>
        )}
      </span>
    </li>
  );
}

/**
 * Chuong tren header: badge so chua doc + dropdown.
 * @param {object} props.notif  ket qua useNotifications
 */
export function NotificationBell({ notif, onNavigate, onOpenAll }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const unread = notif ? notif.unread : 0;
  const items = notif ? notif.items : [];
  const state = notif ? notif.state : 'idle';

  useEffect(() => {
    if (!open) return undefined;
    function onDoc(e) { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); }
    function onKey(e) { if (e.key === 'Escape') setOpen(false); }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  function openItem(n) {
    setOpen(false);
    if (!n.read_at) notif.markRead(n.id);
    onNavigate && onNavigate(n.link || '/notifications');
  }

  return (
    <div className="pop-wrap" ref={wrapRef}>
      <button
        type="button"
        className={'icon-btn notif-btn' + (unread > 0 ? ' has-unread' : '')}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={unread ? `Thông báo (${unread} chưa đọc)` : 'Thông báo'}
        title={state === 'retrying' ? 'Đang kết nối lại…' : 'Thông báo'}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="notif-dot" aria-hidden="true">{unread > 9 ? '9+' : unread}</span>}
        {state === 'retrying' && <span className="notif-retry" aria-hidden="true" />}
      </button>
      {open && (
        <div className="popover popover-notif" role="menu" aria-label="Thông báo gần đây">
          <div className="popover-head notif-head">
            <span><b>Thông báo</b><em>{unread ? unread + ' chưa đọc' : 'Đã đọc hết'}</em></span>
            {unread > 0 && (
              <button type="button" className="btn small ghost" onClick={() => notif.markAllRead()}>Đọc tất cả</button>
            )}
          </div>
          {state === 'retrying' && <div className="notif-banner warn"><Icon name="refresh" size={13} />Mất kết nối tạm thời, đang tự kết nối lại…</div>}
          {!items.length ? (
            <div className="popover-empty"><Icon name="bell" size={18} /><span>Không có thông báo</span></div>
          ) : (
            <ul className="notif-list">
              {items.slice(0, 6).map((n) => (
                <NotificationRow key={n.id} n={n} onOpen={openItem}
                  onRead={(id) => notif.markRead(id)} compact />
              ))}
            </ul>
          )}
          <button type="button" className="popover-item notif-more" role="menuitem"
            onClick={() => { setOpen(false); onOpenAll ? onOpenAll() : onNavigate && onNavigate('/notifications'); }}>
            <Icon name="arrowRight" size={14} />Xem tất cả thông báo
          </button>
        </div>
      )}
    </div>
  );
}
