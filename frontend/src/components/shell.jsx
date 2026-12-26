import { useEffect, useRef, useState } from 'react';
import { Icon, NAV_ICON } from './icons.jsx';
import { NotificationBell } from './NotificationCenter.jsx';

/* ================= Sidebar ================= */
export function AppSidebar({ groups, active, onNavigate, collapsed, onToggleCollapse, mobileOpen, onCloseMobile, footer, version }) {
  // Tổng số mục để hiển thị ở phần chân sidebar (ngữ cảnh "phạm vi của bạn").
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  return (
    <aside
      id="app-sidebar"
      className={'erp-side' + (collapsed ? ' collapsed' : '') + (mobileOpen ? ' mobile-open' : '')}
      aria-label="Điều hướng ERP"
      role={mobileOpen ? 'dialog' : undefined}
      aria-modal={mobileOpen ? true : undefined}
    >
      <div className="erp-brand">
        <span className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="26" height="26" role="presentation">
            <defs>
              <linearGradient id="bz-g" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#E8D08A" /><stop offset=".45" stopColor="#9CBCFF" /><stop offset="1" stopColor="#2A5FE0" />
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

      <nav className="erp-nav" aria-label="Module nghiệp vụ">
        {groups.map((g) => (
          <div className="nav-group" key={g.name}>
            <div className="erp-nav-group" aria-hidden={collapsed ? 'true' : undefined}>{g.name}</div>
            {g.items.map((t) => (
              <button
                key={t.id}
                type="button"
                className={'nav-item' + (active === t.id ? ' active' : '')}
                aria-label={t.label}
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
        <div className="side-foot-actions">
          <span className="side-foot-count" title={`${total} module trong phạm vi quyền của bạn`}>
            {total} module
          </span>
          <button type="button" className="icon-btn collapse-btn" aria-label={collapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'} aria-expanded={!collapsed} onClick={onToggleCollapse}>
            <Icon name="sidebar" size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}

/* ================= Topbar / Command bar ================= */
export function CommandBar({ title, activeLabel, onMenu, menuOpen = false, menuBtnRef, user, role, scopePill, onLogout, actions, searchValue = '', searchRef, onSearch, onOpenPalette, onOpenHelp, notif, onNavigate }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef(null);
  const accountBtnRef = useRef(null);

  useEffect(() => {
    if (!accountOpen) return undefined;
    function onDoc(e) {
      if (accountRef.current && !accountRef.current.contains(e.target)) setAccountOpen(false);
    }
    function onKey(e) {
      if (e.key !== 'Escape') return;
      setAccountOpen(false);
      // Tra focus ve trigger: dong bang Esc ma focus roi ve <body> thi nguoi dung
      // ban phim phai Tab lai tu dau trang.
      accountBtnRef.current?.focus();
    }
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [accountOpen]);

  const initial = String(user?.username || '?').slice(0, 1).toUpperCase();

  return (
    <header className="erp-top">
      <button ref={menuBtnRef} type="button" className="icon-btn menu-btn" onClick={onMenu} aria-label="Mở menu điều hướng" aria-controls="app-sidebar" aria-expanded={menuOpen}>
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
                ref={searchRef}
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
        <NotificationBell notif={notif} onNavigate={onNavigate} onOpenAll={() => onNavigate && onNavigate('/notifications')} />
        <div className="pop-wrap" ref={accountRef}>
          <button ref={accountBtnRef} type="button" className="account-btn" aria-label={`Tài khoản ${user?.username || ''}`} aria-expanded={accountOpen} aria-controls={accountOpen ? 'account-menu' : undefined} onClick={() => setAccountOpen((v) => !v)}>
            <span className="avatar" aria-hidden="true">{initial}</span>
            <span className="account-text">
              <b>{user?.username}</b>
              <em>{role}</em>
            </span>
            <Icon name="chevronDown" size={13} />
          </button>
          {accountOpen && (
            <div id="account-menu" className="popover popover-account" role="group" aria-label="Tài khoản">
              <div className="popover-head">
                <span className="avatar" aria-hidden="true">{initial}</span>
                <span>
                  <b>{user?.username}</b>
                  <em>{role}{user?.employee_code ? ' · ' + user.employee_code : ''}</em>
                </span>
              </div>
              <button type="button" className="popover-item" onClick={onLogout}>
                <Icon name="logout" size={15} />Đăng xuất
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
