import { useEffect, useRef, useState } from 'react';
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
export function CommandBar({ title, groups = [], activeLabel, onMenu, user, role, scopePill, onLogout, actions, searchValue = '', onSearch }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const accountRef = useRef(null);
  const notifRef = useRef(null);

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

      {onSearch && (
        <div className="top-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={searchValue}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Tìm nhanh trong trang…"
            aria-label="Tìm nhanh trong trang"
          />
          <kbd aria-hidden="true">/</kbd>
        </div>
      )}

      <div className="top-actions">
        {actions}
        {scopePill}
        <div className="pop-wrap" ref={notifRef}>
          <button type="button" className="icon-btn" aria-haspopup="true" aria-expanded={notifOpen} aria-label="Thông báo" onClick={() => setNotifOpen((v) => !v)}>
            <Icon name="bell" size={17} />
          </button>
          {notifOpen && (
            <div className="popover" role="menu">
              <div className="popover-head">Thông báo</div>
              <div className="popover-empty"><Icon name="bell" size={18} /><span>Không có thông báo mới</span></div>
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
