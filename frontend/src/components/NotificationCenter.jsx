// NotificationCenter.jsx — chuong thong bao + dropdown gan day.
//
// Du lieu den tu useNotifications (realtime SSE + API lich su). KHONG tu goi API
// rieng: 1 nguon su that, tranh 2 ket noi / 2 lan tai.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

// Phan tu co the focus trong popover (dung cho roving bang phim mui ten).
const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const BUSY = ['retrying', 'reconnecting'];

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
            <time dateTime={n.created_at} title={n.created_at}>{relTime(n.created_at)}</time>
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

  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelId = useId();
  const unread = notif ? notif.unread : 0;
  const items = notif ? notif.items : [];
  const state = notif ? notif.state : 'idle';

  // Dong popover. `restoreFocus` CHI bat khi nguoi dung chu dong dong (Escape):
  // voi click ra ngoai, trinh duyet da chuyen focus sang phan tu vua bam, gianh
  // lai focus se lam nguoi dung mat ngu canh.
  const close = useCallback((restoreFocus) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    function onDoc(e) { if (wrapRef.current && !wrapRef.current.contains(e.target)) close(false); }
    function onKey(e) {
      if (e.defaultPrevented || e.isComposing || e.key !== 'Escape') return;
      e.preventDefault();
      close(true);
    }
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open, close]);

  /* Dieu huong bang phim mui ten trong panel.
     Day KHONG phai menu ARIA: moi dong thong bao la 1 cum widget (mo thong bao,
     danh dau da doc, xoa) nen dung pattern dialog popover + roving bang phim
     mui ten. Tab/Shift+Tab van chay tu nhien (khong co focus trap: day la
     popover khong modal). */
  function onWrapKeyDown(e) {
    if (!open || !panelRef.current) return;
    const focusables = Array.from(panelRef.current.querySelectorAll(FOCUSABLE));
    if (!focusables.length) return;
    const idx = focusables.indexOf(document.activeElement);
    let next = null;
    if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % focusables.length;
    else if (e.key === 'ArrowUp') next = idx < 0 ? focusables.length - 1 : (idx - 1 + focusables.length) % focusables.length;
    else if (e.key === 'Home' && idx >= 0) next = 0;
    else if (e.key === 'End' && idx >= 0) next = focusables.length - 1;
    else return;
    e.preventDefault();
    focusables[next].focus();
  }

  /* Khoi phuc focus khi phan tu dang focus BIEN MAT do du lieu doi (danh dau da
     doc / xoa => nut bien mat, focus roi ve <body>). Chay sau moi lan render nen
     bat duoc ca truong hop cap nhat dong bo lan bat dong bo tu server.
     Chi khoi phuc khi truoc do focus THUC SU nam trong panel: neu nguoi dung chi
     vua mo panel thi focus van o trigger va khong bi giat vao trong. */
  const hadPanelFocus = useRef(false);
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) { hadPanelFocus.current = false; return undefined; }
    const onFocusIn = (e) => { hadPanelFocus.current = panel.contains(e.target); };
    panel.addEventListener('focusin', onFocusIn);
    return () => panel.removeEventListener('focusin', onFocusIn);
  }, [open]);
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel || !hadPanelFocus.current) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    panel.querySelector(FOCUSABLE)?.focus();
  });

  function openItem(n) {
    setOpen(false);
    if (!n.read_at) notif.markRead(n.id);
    if (n.entity_id != null && n.entity_type) onNavigate?.(n.link || '/notifications', n);
    else onNavigate?.(n.link || '/notifications');
  }

  return (
    <div className="pop-wrap" ref={wrapRef} onKeyDown={onWrapKeyDown} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(false);
    }}>
      <button
        ref={triggerRef}
        type="button"
        className={'icon-btn notif-btn' + (unread > 0 ? ' has-unread' : '')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={unread ? `Thông báo (${unread} chưa đọc)` : 'Thông báo'}
        title={BUSY.includes(state) ? 'Đang kết nối lại…' : (state === 'expired' ? 'Phiên đã hết hiệu lực' : (state === 'offline' ? 'Ngoại tuyến' : 'Thông báo'))}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="bell" size={17} />
        {unread > 0 && <span className="notif-dot" aria-hidden="true">{unread > 9 ? '9+' : unread}</span>}
        {BUSY.includes(state) && <span className="notif-retry" aria-hidden="true" />}
      </button>
      {open && (
        <div ref={panelRef} id={panelId} className="popover popover-notif" role="dialog" aria-label="Thông báo gần đây">
          <div className="popover-head notif-head">
            <span><b>Thông báo</b><em>{unread ? unread + ' chưa đọc' : 'Đã đọc hết'}</em></span>
            {unread > 0 && (
              <button type="button" className="btn small ghost" onClick={() => notif.markAllRead()}>Đọc tất cả</button>
            )}
          </div>
          {state === 'connecting' && <div className="notif-banner neutral" role="status">Đang kết nối thông báo…</div>}
          {state === 'live' && <div className="notif-banner neutral">Đã kết nối kênh thông báo</div>}
          {BUSY.includes(state) && <div className="notif-banner warn"><Icon name="refresh" size={13} />Mất kết nối tạm thời, đang tự kết nối lại…</div>}
          {state === 'expired' && <div className="notif-banner warn"><Icon name="lock" size={13} />Phiên đã hết hiệu lực. Vui lòng đăng nhập lại.</div>}
          {state === 'offline' && <div className="notif-banner neutral"><Icon name="offline" size={13} />Ngoại tuyến — nội dung có thể cũ. Bấm tải lại khi có mạng.</div>}
          {notif?.loadError && <div className="notif-banner warn" role="status">Không tải được thông báo. <button type="button" className="btn small ghost" onClick={notif.reload}>Thử lại</button></div>}
          {notif?.loading && !items.length ? <div className="popover-empty" role="status">Đang tải thông báo…</div> : !items.length && !notif?.loadError ? (
            <div className="popover-empty"><Icon name="bell" size={18} /><span>Không có thông báo</span></div>
          ) : items.length > 0 && (
            <ul className="notif-list">
              {items.slice(0, 6).map((n) => (
                <NotificationRow key={n.id} n={n} onOpen={openItem}
                  onRead={(id) => notif.markRead(id)} compact />
              ))}
            </ul>
          )}
          <button type="button" className="popover-item notif-more"
            onClick={() => { setOpen(false); onOpenAll ? onOpenAll() : onNavigate && onNavigate('/notifications'); }}>
            <Icon name="arrowRight" size={14} />Xem tất cả thông báo
          </button>
        </div>
      )}
    </div>
  );
}
