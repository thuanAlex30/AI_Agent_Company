import { useActiveMarker } from '../hooks/useActiveMarker.js';
import { useEffect, useRef, useState } from 'react';
import { Icon, NAV_ICON } from './icons.jsx';
import { usePresence } from '../hooks/usePresence.js';
import { NotificationBell } from './NotificationCenter.jsx';

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" width="32" height="32" role="presentation">
        <path fill="#76E6D3" d="M4 3h15a8 8 0 0 1 0 16H4l6-7h9a1 1 0 0 0 0-2H4Z" />
        <path fill="#F2FFFC" d="M4 22h16a2 2 0 0 0 1.6-3.2 11 11 0 0 0 5.1-3.6A8.5 8.5 0 0 1 20 29H4Z" />
      </svg>
    </span>
  );
}

/* ================= Sidebar ================= */
export function AppSidebar({ groups, active, onNavigate, onPrepare, collapsed, onToggleCollapse, mobileOpen, onCloseMobile, footer, version }) {
  const nav = useActiveMarker(active, true);
  const warmup = useRef(null);
  useEffect(() => () => clearTimeout(warmup.current), []);
  function prepare(id) {
    clearTimeout(warmup.current);
    if (onPrepare && id !== active) warmup.current = setTimeout(() => onPrepare(id), 120);
  }
  return (
    <aside
      id="app-sidebar"
      className={'erp-side' + (collapsed ? ' collapsed' : '') + (mobileOpen ? ' mobile-open' : '')}
      aria-label="Điều hướng ERP"
      role={mobileOpen ? 'dialog' : undefined}
      aria-modal={mobileOpen ? true : undefined}
    >
      <div className="erp-brand">
        <BrandMark />
        <span className="brand-text">
          <b>BizOps AI</b>
          <em>Enterprise OS</em>
        </span>
        {version && <span className="ver" title={'Phiên bản ' + version}>{version}</span>}
        <button type="button" className="icon-btn side-close" aria-label="Đóng menu" onClick={onCloseMobile}><Icon name="close" size={16} /></button>
      </div>

      <nav ref={nav} id="workspace-nav" className="erp-nav" aria-label="Module nghiệp vụ">
        {groups.map((g) => (
          <div className="nav-group" key={g.name}>
            <div className="erp-nav-group">{g.name}</div>
            {g.items.map((t) => (
              <button
                key={t.id}
                type="button"
                className={'nav-item' + (active === t.id ? ' active' : '')}
                aria-label={t.label}
                aria-current={active === t.id ? 'page' : undefined}
                title={collapsed ? t.label : undefined}
                onPointerEnter={event => { if (event.pointerType === 'mouse') prepare(t.id); }}
                onPointerLeave={() => clearTimeout(warmup.current)}
                onFocus={() => prepare(t.id)}
                onBlur={() => clearTimeout(warmup.current)}
                onClick={() => { clearTimeout(warmup.current); onNavigate(t.id); }}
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
          <button type="button" className="icon-btn collapse-btn" aria-label={collapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'} aria-controls="workspace-nav" aria-expanded={!collapsed} onClick={onToggleCollapse}>
            <Icon name="sidebar" size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}

function ThemeToggle({ theme, onToggle }) {
  const dark = theme === 'dark';
  const label = dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối';
  return (
    <button type="button" className="icon-btn theme-btn" aria-label={label} title={label} onClick={onToggle}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {dark ? (
          <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42" /></>
        ) : <path d="M20.4 15.5A9 9 0 0 1 8.5 3.6 9 9 0 1 0 20.4 15.5Z" />}
      </svg>
    </button>
  );
}

/* ================= Topbar / Command bar ================= */
export function CommandBar({ title, activeGroup, onMenu, menuOpen = false, menuBtnRef, user, role, scopePill, onLogout, actions, searchValue = '', searchRef, onSearch, onOpenPalette, onOpenHelp, theme, onThemeToggle, onThemeSystem, notif, onNavigate }) {
  const [accountOpen, setAccountOpen] = useState(false);
  const showAccount = usePresence(accountOpen);
  const accountRef = useRef(null);
  const accountBtnRef = useRef(null);

  useEffect(() => {
    if (!accountOpen) return undefined;
    function onDoc(e) {
      if (accountRef.current && !accountRef.current.contains(e.target)) setAccountOpen(false);
    }
    function onKey(e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setAccountOpen(false);
      // Tra focus ve trigger: dong bang Esc ma focus roi ve <body> thi nguoi dung
      // ban phim phai Tab lai tu dau trang.
      accountBtnRef.current?.focus();
    }
    document.addEventListener('pointerdown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [accountOpen]);

  const initial = String(user?.username || '?').slice(0, 1).toUpperCase();
  const commandShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';

  return (
    <header className="erp-top">
      <button ref={menuBtnRef} type="button" className="icon-btn menu-btn" onClick={onMenu} aria-label="Mở menu điều hướng" aria-controls="app-sidebar" aria-expanded={menuOpen}>
        <Icon name="menu" size={18} />
      </button>

      <div className="top-context">
        <nav aria-label="Bạn đang ở">
          <ol className="crumbs">
            {activeGroup && activeGroup !== title && <li className="crumb-parent">{activeGroup}<Icon name="chevronRight" size={13} /></li>}
            <li className="crumb" aria-current="page">{title}</li>
          </ol>
        </nav>
      </div>

      {(onSearch || onOpenPalette) && (
        <div className="top-search-group">
          {onOpenPalette && (
            <button type="button" className="palette-trigger" onClick={onOpenPalette} aria-label={`Tìm nhanh ${commandShortcut} – Mở bảng lệnh`} aria-keyshortcuts="Control+K Meta+K" aria-haspopup="dialog" title={`Bảng lệnh · ${commandShortcut}`}>
              <Icon name="search" size={15} />
              <span className="palette-trigger-text">Tìm nhanh</span>{' '}
              <kbd aria-hidden="true">{commandShortcut}</kbd>
            </button>
          )}
          {onSearch && (
            <div className="top-search">
              <Icon name="filter" size={16} />
              <input
                ref={searchRef}
                type="search"
                value={searchValue}
                onChange={(e) => onSearch(e.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Escape' && searchValue) {
                    event.preventDefault();
                    event.stopPropagation();
                    onSearch('');
                  }
                }}
                placeholder="Lọc dữ liệu…"
                aria-label="Lọc bảng trong trang"
              />
              {searchValue ? (
                <button type="button" className="top-search-clear" aria-label="Xóa từ khóa" onClick={() => { onSearch(''); searchRef?.current?.focus(); }}><Icon name="close" size={12} /></button>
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
        {onThemeToggle && <ThemeToggle theme={theme} onToggle={onThemeToggle} />}
        <NotificationBell notif={notif} onNavigate={onNavigate} onOpenAll={() => onNavigate && onNavigate('/notifications')} />
        <div className="pop-wrap" ref={accountRef} onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setAccountOpen(false);
        }}>
          <button ref={accountBtnRef} type="button" className="account-btn" aria-expanded={accountOpen} aria-controls={accountOpen ? 'account-menu' : undefined} onClick={() => setAccountOpen((v) => !v)}>
            <span className="avatar" aria-hidden="true">{initial}</span>
            <span className="sr-only">Tài khoản {user?.username} {role}</span>
            <span className="account-text" aria-hidden="true">
              <b>{user?.username}</b>
              <em>{role}</em>
            </span>
            <Icon name="chevronDown" size={13} />
          </button>
          {showAccount && (
            <div id="account-menu" aria-hidden={!accountOpen} inert={accountOpen ? undefined : ''} className="popover popover-account" role="group" aria-label="Tài khoản">
              <div className="popover-head">
                <span className="avatar" aria-hidden="true">{initial}</span>
                <span>
                  <b>{user?.username}</b>
                  <em>{role}{user?.employee_code ? ' · ' + user.employee_code : ''}</em>
                </span>
              </div>
              {scopePill && <div className="popover-account-scope" aria-label="Phạm vi dữ liệu">{scopePill}</div>}
              {onThemeSystem && <button type="button" className="popover-item" onClick={() => {
                onThemeSystem(); setAccountOpen(false); accountBtnRef.current?.focus();
              }}><Icon name="spark" size={15} />Theo giao diện hệ thống</button>}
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
