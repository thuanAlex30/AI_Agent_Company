import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon, NAV_ICON } from './icons.jsx';

/* ================= Sidebar ================= */
export function AppSidebar({ groups, active, onNavigate, collapsed, onToggleCollapse, mobileOpen, onCloseMobile, footer, version }) {
  return (
    <aside
      id="app-sidebar"
      className={'erp-side' + (collapsed ? ' collapsed' : '') + (mobileOpen ? ' mobile-open' : '')}
      aria-label="Điều hướng ERP"
    >
      <div className="erp-brand">
        <span className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="26" height="26" role="presentation">
            <defs>
              <linearGradient id="bz-g" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#6E9BFF" /><stop offset="1" stopColor="#2F6BFF" />
              </linearGradient>
            </defs>
            <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#bz-g)" />
            <path d="M10 9h7.2a4.1 4.1 0 0 1 0 8.2H10V9z" fill="#fff" opacity=".95" />
            <path d="M10 17.2h7.9a4.1 4.1 0 0 1 0 8.2H10v-8.2z" fill="#fff" opacity=".62" />
          </svg>
        </span>
        <span className="brand-text">
          <b>BizOps AI</b>
          <em>Enterprise OS</em>
        </span>
        {version && <span className="ver" title={'Phiên bản ' + version}>{version}</span>}
        <button type="button" className="icon-btn side-close" aria-label="Đóng menu" onClick={onCloseMobile}><Icon name="close" size={16} /></button>
      </div>

      <nav className="erp-nav">
        {groups.map((g) => (
          <div className="nav-group" key={g.name}>
            <div className="erp-nav-group">{g.name}</div>
            {g.items.map((t) => (
              <button
                key={t.id}
                type="button"
                className={'nav-item' + (active === t.id ? ' active' : '')}
                aria-current={active === t.id ? 'page' : undefined}
                title={collapsed ? t.label : undefined}
                onClick={() => onNavigate(t.id)}
              >
                <span className="nav-icon"><Icon name={NAV_ICON[t.id] || 'info'} size={18} /></span>
                <span className="nav-label">{t.label}</span>
                {active === t.id && <span className="nav-active-rail" aria-hidden="true" />}
              </button>
            ))}
          </div>
        ))}
      </nav>

      <div className="erp-side-foot">
        {footer}
        <button type="button" className="icon-btn collapse-btn" aria-label={collapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'} aria-expanded={!collapsed} onClick={onToggleCollapse}>
          <Icon name="sidebar" size={16} />
        </button>
      </div>
    </aside>
  );
}

/* ================= Topbar / Command bar ================= */
export function CommandBar({ title, groups = [], activeLabel, onMenu, user, role, scopePill, onLogout, actions, searchValue = '', onSearch, onOpenPalette, onOpenHelp, canDecide, canReadApprovals = false, onGoApprovals }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState(null); // null = chưa tải; [] = không có
  const accountRef = useRef(null);
  const notifRef = useRef(null);

  // Thông báo lấy từ dữ liệu thật: phê duyệt đang chờ (chỉ khi có quyền đọc).
  // Không có approvals.read (vd staff) thì dùng /approvals/mine: chỉ đề xuất của
  // chính mình, thay vì gọi endpoint sẽ trả 403.
  useEffect(() => {
    let alive = true;
    api(canReadApprovals ? '/api/approvals?limit=50' : '/api/approvals/mine?limit=50')
      .then((rows) => { if (alive) setNotifs((rows || []).filter((a) => a.status === 'pending')); })
      .catch(() => { if (alive) setNotifs([]); });
    return () => { alive = false; };
  }, [notifOpen, canReadApprovals]);

  useEffect(() => {
    function onDoc(e) {
      if (accountRef.current && !accountRef.current.contains(e.target)) setAccountOpen(false);
      if (notifRef.current && !notifRef.current.contains(e.target)) setNotifOpen(false);
    }
    function onKey(e) {
      if (e.key === 'Escape') { setAccountOpen(false); setNotifOpen(false); }
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, []);

  const initial = String(user?.username || '?').slice(0, 1).toUpperCase();
  const notifCount = notifs ? notifs.length : 0;

  return (
    <header className="erp-top">
      <button className="icon-btn menu-btn" onClick={onMenu} aria-label="Mở menu điều hướng" aria-controls="app-sidebar">
        <Icon name="menu" size={18} />
      </button>

      <div className="top-context">
        <nav className="crumbs" aria-label="Bạn đang ở">
          <span className="crumb-root">BizOps</span>
          <Icon name="chevronRight" size={12} />
          <span className="crumb">{activeLabel || title}</span>
        </nav>
        <h1 className="top-title">{title}</h1>
      </div>

      {(onSearch || onOpenPalette) && (
        <div className="top-search-group">
          {onOpenPalette && (
            <button type="button" className="palette-trigger" onClick={onOpenPalette} aria-label="Mở bảng lệnh (Ctrl K)" title="Bảng lệnh · Ctrl K">
              <Icon name="search" size={15} />
              <span className="palette-trigger-text">Tìm lệnh, chuyển tab…</span>
              <kbd aria-hidden="true">Ctrl K</kbd>
            </button>
          )}
          {onSearch && (
            <div className="top-search">
              <Icon name="search" size={14} />
              <input
                type="search"
                value={searchValue}
                onChange={(e) => onSearch(e.target.value)}
                placeholder="Lọc bảng trong trang…"
                aria-label="Lọc bảng trong trang"
              />
              {searchValue ? (
                <button type="button" className="top-search-clear" aria-label="Xóa từ khóa" onClick={() => onSearch('')}><Icon name="close" size={12} /></button>
              ) : <kbd aria-hidden="true">/</kbd>}
            </div>
          )}
        </div>
      )}

      <div className="top-actions">
        {actions}
        {scopePill}
        {onOpenHelp && (
          <button type="button" className="icon-btn help-btn" aria-label="Trợ giúp phím tắt" title="Trợ giúp · ?" onClick={onOpenHelp}>
            <Icon name="info" size={17} />
          </button>
        )}
        <div className="pop-wrap" ref={notifRef}>
          <button type="button" className="icon-btn notif-btn" aria-haspopup="true" aria-expanded={notifOpen} aria-label={notifCount ? `Thông báo (${notifCount} chờ duyệt)` : 'Thông báo'} onClick={() => setNotifOpen((v) => !v)}>
            <Icon name="bell" size={17} />
            {notifCount > 0 && <span className="notif-dot" aria-hidden="true">{notifCount > 9 ? '9+' : notifCount}</span>}
          </button>
          {notifOpen && (
            <div className="popover popover-notif" role="menu">
              <div className="popover-head">Thông báo</div>
              {notifs == null && <div className="popover-empty"><Icon name="clock" size={18} /><span>Đang tải…</span></div>}
              {notifs && !notifs.length && <div className="popover-empty"><Icon name="bell" size={18} /><span>Không có thông báo mới</span></div>}
              {notifs && notifs.length > 0 && (
                <ul className="notif-list">
                  {notifs.slice(0, 6).map((a) => (
                    <li key={a.id}>
                      <button type="button" role="menuitem" className="notif-item" onClick={() => { setNotifOpen(false); onGoApprovals && onGoApprovals(); }}>
                        <span className="notif-item-icon"><Icon name="approvals" size={14} /></span>
                        <span className="notif-item-main">
                          <b>{a.ref_code || ('#' + a.ref_id)}</b>
                          <em>{a.ref_type || 'chứng từ'}{a.ref_amount != null ? ' · ' + Number(a.ref_amount).toLocaleString('vi-VN') + 'đ' : ''}</em>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {notifs && notifs.length > 0 && onGoApprovals && (
                <button type="button" className="popover-item notif-more" role="menuitem" onClick={() => { setNotifOpen(false); onGoApprovals(); }}>
                  <Icon name="arrowRight" size={14} />Xem tất cả {notifCount} chờ duyệt
                </button>
              )}
            </div>
          )}
        </div>
        <div className="pop-wrap" ref={accountRef}>
          <button type="button" className="account-btn" aria-haspopup="menu" aria-expanded={accountOpen} onClick={() => setAccountOpen((v) => !v)}>
            <span className="avatar" aria-hidden="true">{initial}</span>
            <span className="account-text">
              <b>{user?.username}</b>
              <em>{role}</em>
            </span>
            <Icon name="chevronDown" size={13} />
          </button>
          {accountOpen && (
            <div className="popover popover-account" role="menu">
              <div className="popover-head">
                <span className="avatar" aria-hidden="true">{initial}</span>
                <span>
                  <b>{user?.username}</b>
                  <em>{role}{user?.employee_code ? ' · ' + user.employee_code : ''}</em>
                </span>
              </div>
              <button type="button" className="popover-item" role="menuitem" onClick={onLogout}>
                <Icon name="logout" size={15} />Đăng xuất
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
