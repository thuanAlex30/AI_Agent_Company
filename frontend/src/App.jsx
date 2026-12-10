import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import Login from './components/Login.jsx';
import { AppSidebar, CommandBar } from './components/shell.jsx';
import { Icon } from './components/icons.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import CeoTab from './tabs/CeoTab.jsx';
import SalesTab from './tabs/SalesTab.jsx';
import FinanceTab from './tabs/FinanceTab.jsx';
import OpsTab from './tabs/OpsTab.jsx';
import CskhTab from './tabs/CskhTab.jsx';
import MarketingTab from './tabs/MarketingTab.jsx';
import HrTab from './tabs/HrTab.jsx';
import ItTab from './tabs/ItTab.jsx';
import LegalTab from './tabs/LegalTab.jsx';
import QaTab from './tabs/QaTab.jsx';
import ProductTab from './tabs/ProductTab.jsx';
import ApprovalsTab from './tabs/ApprovalsTab.jsx';

// [U1] Visibility dung quyen DOC cua tab (moi tab chi can 1 quyen doc de thay;
// quyen ghi chi mo khoa nut thao tac ben trong tab, backend van enforce 403).
export const GROUPS = [
  {
    name: 'Tổng quan',
    items: [{ id: 'ceo', label: 'CEO', need: ['finance.read'] }],
  },
  {
    name: 'Kinh doanh',
    items: [
      { id: 'sales', label: 'Sales', need: ['orders.read'] },
      { id: 'marketing', label: 'Marketing', need: ['orders.read'] },
      { id: 'cskh', label: 'CSKH', need: ['orders.read'] },
    ],
  },
  {
    name: 'Vận hành',
    items: [
      { id: 'ops', label: 'Ops / Kho', need: ['orders.read'] },
      { id: 'finance', label: 'Finance', need: ['finance.read'] },
      { id: 'product', label: 'Product', need: ['orders.read'] },
      { id: 'qa', label: 'QA', need: ['orders.read'] },
    ],
  },
  {
    name: 'Hỗ trợ & Quản trị',
    items: [
      { id: 'approvals', label: 'Phê duyệt', need: ['approvals.read'] },
      { id: 'hr', label: 'HR', need: ['hr.read'] },
      { id: 'it', label: 'IT', need: ['orders.read'] },
      { id: 'legal', label: 'Legal', need: ['audit.read'] },
    ],
  },
];

export const TITLES = {
  ceo: 'Tổng quan CEO', sales: 'Kinh doanh', finance: 'Tài chính', ops: 'Kho & Vận hành',
  cskh: 'Chăm sóc khách hàng', marketing: 'Marketing', hr: 'Nhân sự', it: 'Công nghệ',
  legal: 'Pháp chế & Kiểm soát', qa: 'Chất lượng', product: 'Sản phẩm', approvals: 'Phê duyệt',
};

// canSeeTab: can DU cac quyen trong `need` (moi tab U1 chi khai 1 quyen doc).
export function canSeeTab(perms, role, need) {
  if (role === 'owner' || role === 'ceo') return true;
  return (need || []).every((p) => (perms || []).includes(p));
}

// [U1] Tab mac dinh: tab dau tien (theo thu tu menu) role co du quyen doc.
export function defaultTabFor(perms, role) {
  const all = GROUPS.flatMap((g) => g.items);
  const first = all.find((t) => canSeeTab(perms, role, t.need));
  return first ? first.id : 'ceo';
}

const TAB_VIEW = {
  ceo: CeoTab, sales: SalesTab, finance: FinanceTab, ops: OpsTab, cskh: CskhTab,
  marketing: MarketingTab, hr: HrTab, it: ItTab, legal: LegalTab, qa: QaTab,
  product: ProductTab, approvals: ApprovalsTab,
};

export default function App() {
  const [user, setUser] = useState(null);
  const [perms, setPerms] = useState([]);
  const [scope, setScope] = useState(null);
  const [tab, setTab] = useState('ceo');
  const [toasts, setToasts] = useState([]);
  const [version, setVersion] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [search, setSearch] = useState('');
  const searchRef = useRef(null);

  // [U5] Toast loi khong tu tat (can doc het) + co nut dong tay; toast ok tu tat sau 4,5s.
  function toast(msg, kind) {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    if (kind !== 'err') setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }
  function dismissToast(id) { setToasts((t) => t.filter((x) => x.id !== id)); }
  function renderToasts() {
    return (
      <div id="toast" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div className={'toast' + (t.kind ? ' ' + t.kind : '')} key={t.id}>
            <span className="toast-icon" aria-hidden="true"><Icon name={t.kind === 'err' ? 'alert' : t.kind === 'ok' ? 'check' : 'info'} size={16} /></span>
            <span className="toast-msg">{t.msg}</span>
            <button type="button" className="icon-btn toast-close" aria-label="Đóng thông báo" onClick={() => dismissToast(t.id)}><Icon name="close" size={14} /></button>
          </div>
        ))}
      </div>
    );
  }

  async function boot() {
    try {
      const data = await api('/api/auth/me');
      setUser(data.user);
      setPerms(data.permissions || []);
      setScope(data.scope || null);
      const role = data.user && data.user.role;
      if (!canSeeTab(data.permissions || [], role, (GROUPS.flatMap((g) => g.items).find((t) => t.id === tab) || {}).need)) {
        setTab(defaultTabFor(data.permissions || [], role));
      }
    } catch {
      setUser(null);
      setPerms([]);
      setScope(null);
    }
  }

  useEffect(() => { boot(); }, []);

  // Version từ /api/health (không hardcode trong UI).
  useEffect(() => {
    let alive = true;
    fetch('/api/health').then((r) => r.json()).then((b) => {
      if (!alive || !b || !b.ok) return;
      const v = (b.data && (b.data.version || b.data.app_version)) || '';
      if (v) setVersion(v);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // Nghe `auth:expired` (api.js phát khi refresh thất bại).
  useEffect(() => {
    function onExpired() {
      setUser(null);
      setPerms([]);
      setScope(null);
      toast('Phiên đăng nhập đã hết, vui lòng đăng nhập lại', 'err');
    }
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, []);

  // Phím tắt "/" đưa focus vào ô tìm nhanh (bỏ qua khi đang gõ trong ô nhập).
  useEffect(() => {
    function onKey(e) {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (typing) return;
      e.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch { /* logout luôn clear FE */ }
    setUser(null);
    setPerms([]);
    setScope(null);
  }

  function goto(id) {
    setTab(id);
    setNavOpen(false);
    setSearch('');
  }

  const role = user?.role;
  const visibleGroups = useMemo(
    () => GROUPS
      .map((g) => ({ ...g, items: g.items.filter((t) => canSeeTab(perms, role, t.need)) }))
      .filter((g) => g.items.length),
    [perms, role],
  );

  if (!user) {
    return (
      <div className="auth-shell">
        <a className="skip-link" href="#main">Bỏ qua tới nội dung</a>
        <div className="auth-aside" aria-hidden="true">
          <div className="auth-aside-brand">
            <span className="brand-mark big">
              <svg viewBox="0 0 32 32" width="34" height="34" role="presentation">
                <rect x="1" y="1" width="30" height="30" rx="9" fill="#2F6BFF" />
                <path d="M10 9h7.2a4.1 4.1 0 0 1 0 8.2H10V9z" fill="#fff" opacity=".95" />
                <path d="M10 17.2h7.9a4.1 4.1 0 0 1 0 8.2H10v-8.2z" fill="#fff" opacity=".62" />
              </svg>
            </span>
            <div>
              <b>BizOps AI</b>
              <em>Enterprise Operating System</em>
            </div>
          </div>
          <p className="auth-aside-note">Nền tảng điều hành doanh nghiệp thống nhất — tài chính, kinh doanh, vận hành, nhân sự và quản trị trong một không gian làm việc.</p>
          <ul className="auth-aside-list">
            <li><Icon name="shield" size={16} />Phân quyền theo vai và phòng ban</li>
            <li><Icon name="database" size={16} />Dữ liệu nghiệp vụ hợp nhất PostgreSQL</li>
            <li><Icon name="spark" size={16} />Trợ lý AI có guardrail</li>
          </ul>
        </div>
        <main id="main" className="auth-main"><Login onDone={boot} toast={toast} /></main>
        {renderToasts()}
      </div>
    );
  }

  const canDecide = role === 'owner' || role === 'ceo' || perms.includes('approvals.decide');
  const scopeText = scope
    ? (scope.all_depts ? 'toàn công ty' : (scope.depts === 'ALL' ? 'toàn công ty' : (scope.depts || []).join(', ')))
    : '';
  const View = TAB_VIEW[tab] || CeoTab;
  const activeLabel = (GROUPS.flatMap((g) => g.items).find((t) => t.id === tab) || {}).label || '';

  return (
    <div className={'erp' + (navOpen ? ' open' : '') + (collapsed ? ' side-collapsed' : '')}>
      <a className="skip-link" href="#main">Bỏ qua tới nội dung</a>

      <AppSidebar
        groups={visibleGroups}
        active={tab}
        onNavigate={goto}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        mobileOpen={navOpen}
        onCloseMobile={() => setNavOpen(false)}
        version={version}
        footer={(
          <div className="side-foot-inner">
            <span className="pill role-pill"><Icon name="shield" size={12} />{role}</span>
            <span className="side-foot-meta">{perms.length} quyền · RBAC do server quyết định</span>
          </div>
        )}
      />

      <div className="erp-main">
        <CommandBar
          title={TITLES[tab] || 'BizOps AI'}
          activeLabel={activeLabel}
          onMenu={() => setNavOpen((v) => !v)}
          user={user}
          role={role}
          onLogout={logout}
          searchValue={search}
          onSearch={setSearch}
          scopePill={scope && (
            <span className="pill scope-pill" title="Phạm vi dữ liệu do server quyết định">
              <Icon name="building" size={12} />
              {scope.dept_code || scope.dept || '—'} · {scopeText || '—'}
            </span>
          )}
          actions={(
            <button className="icon-btn logout-btn" onClick={logout} aria-label="Đăng xuất" title="Đăng xuất">
              <Icon name="logout" size={17} />
            </button>
          )}
        />
        <main id="main" className="erp-content" tabIndex={-1}>
          <div className="workspace" key={tab}>
            <ErrorBoundary resetKey={tab}>
              <View toast={toast} canDecide={canDecide} search={search} user={user} />
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {navOpen && <button type="button" className="scrim" aria-label="Đóng menu" onClick={() => setNavOpen(false)} />}
      {renderToasts()}
    </div>
  );
}
