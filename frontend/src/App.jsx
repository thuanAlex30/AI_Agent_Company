import { RecordIntent, WorkspaceMemory, createWorkspaceMemory } from './hooks/useWorkspaceValue.js';
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, resetSession, sessionChangeKey } from './api.js';
import Login from './components/Login.jsx';
import ChangePassword from './components/ChangePassword.jsx';
import ActivateAccount from './components/ActivateAccount.jsx';
import { useToasts } from './components/Toasts.jsx';
import { AppSidebar, CommandBar, BrandMark } from './components/shell.jsx';
import { Icon } from './components/icons.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import { ConfirmDialog, ErrorState, LoadingState, EmptyState } from './components/ui.jsx';
import { SearchContext } from './hooks/useSearch.js';
import { RefreshContext } from './hooks/useApi.js';
import { useNotifications } from './hooks/useNotifications.js';
import { createUnconfirmedRequests } from './hooks/useUnconfirmedRequest.js';

// Share lazy routes with the navigation warm-up. This never calls a business API.
const moduleLoaders = {
  ai: () => import('./tabs/AiControlTower.jsx'),
  ceo: () => import('./tabs/CeoTab.jsx'),
  sales: () => import('./tabs/SalesTab.jsx'),
  finance: () => import('./tabs/FinanceTab.jsx'),
  ops: () => import('./tabs/OpsTab.jsx'),
  cskh: () => import('./tabs/CskhTab.jsx'),
  marketing: () => import('./tabs/MarketingTab.jsx'),
  hr: () => import('./tabs/HrTab.jsx'),
  it: () => import('./tabs/ItTab.jsx'),
  legal: () => import('./tabs/LegalTab.jsx'),
  qa: () => import('./tabs/QaTab.jsx'),
  product: () => import('./tabs/ProductTab.jsx'),
  approvals: () => import('./tabs/ApprovalsTab.jsx'),
  notifications: () => import('./tabs/NotificationsTab.jsx'),
  role: () => import('./tabs/RoleDashboard.jsx'),
};
const TAB_VIEW = Object.fromEntries(Object.entries(moduleLoaders).map(([key, load]) => [key, memo(lazy(load))]));

function prepareModule(key) {
  if (!Object.hasOwn(moduleLoaders, key) || navigator.connection?.saveData) return;
  // A failed preload must not prevent a normal route load.
  moduleLoaders[key]().catch(() => {});
}

// [U1] Visibility dung quyen DOC cua tab (moi tab chi can 1 quyen doc de thay;
// quyen ghi chi mo khoa nut thao tac ben trong tab, backend van enforce 403).
export const GROUPS = [
  {
    name: 'Tổng quan',
    items: [
      // RBAC-09: dashboard theo vai, chi can dang nhap (khong doi quyen doc module cu the).
      { id: 'role', label: 'Tổng quan', need: [] },
      // AI Control Tower: trung tam dieu hanh AI (can quyen xem dashboard dieu hanh).
      { id: 'ai', label: 'AI Control Tower', need: ['executive.dashboard.read', 'ai.agents.read'] },
      // Thong bao: chi can dang nhap (server chi tra thong bao cua chinh minh).
      { id: 'notifications', label: 'Thông báo', need: [] },
      { id: 'ceo', label: 'CEO', need: ['executive.dashboard.read'] },
    ],
  },
  {
    name: 'Kinh doanh',
    items: [
      { id: 'sales', label: 'Kinh doanh', need: ['orders.read'] },
      // RBAC-06: moi module dung quyen DOC rieng, khong dung chung 'orders.read'.
      { id: 'marketing', label: 'Marketing', need: ['marketing.campaigns.read'] },
      { id: 'cskh', label: 'CSKH', need: ['cskh.tickets.read'] },
    ],
  },
  {
    name: 'Vận hành',
    items: [
      { id: 'ops', label: 'Kho và vận hành', need: ['products.read'] },
      { id: 'finance', label: 'Tài chính', need: ['finance.read'] },
      { id: 'product', label: 'Sản phẩm', need: ['product.features.read'] },
      { id: 'qa', label: 'QA', need: ['qa.checks.read'] },
    ],
  },
  {
    name: 'Hỗ trợ & Quản trị',
    items: [
      { id: 'approvals', label: 'Phê duyệt', need: ['approvals.read'] },
      { id: 'hr', label: 'Nhân sự', need: ['hr.read'] },
      { id: 'it', label: 'IT', need: ['it.incidents.read'] },
      { id: 'legal', label: 'Pháp chế', need: ['audit.read'] },
    ],
  },
];

export const TITLES = {
  role: 'Tổng quan',
  ai: 'AI Control Tower',
  notifications: 'Thông báo',
  ceo: 'Tổng quan CEO', sales: 'Kinh doanh', finance: 'Tài chính', ops: 'Kho & Vận hành',
  cskh: 'Chăm sóc khách hàng', marketing: 'Marketing', hr: 'Nhân sự', it: 'Công nghệ',
  legal: 'Pháp chế & Kiểm soát', qa: 'Chất lượng', product: 'Sản phẩm', approvals: 'Phê duyệt',
};

// canSeeTab: can DU cac quyen trong `need` (moi tab U1 chi khai 1 quyen doc).
// RBAC-01: KHONG con bypass theo role. Truoc day owner/ceo luon true => tai khoan
// thay moi module ke ca khi contract khong cap quyen. Quyen phai do server quyet dinh.
export function canSeeTab(perms, role, need) {
  return (need || []).every((p) => (perms || []).includes(p));
}

// [U1] Tab mac dinh: uu tien module "nha" cua role, sau do moi tab dau tien
// role co du quyen doc.
// RBAC-02: khong con fallback 'ceo' (truoc day user khong co quyen van vao Dashboard CEO).
// Khong co tab hop le => null (render trang 403).
// RBAC-07: moi role co module chinh rieng thay vi roi vao tab dau tien cua menu.
export const ROLE_HOME_TAB = {
  owner: 'ceo', ceo: 'ceo', coo: 'ops', cfo: 'finance', director: 'ceo',
  manager: 'ceo', leader: 'ceo',
  sales: 'sales', marketing: 'marketing', cskh: 'cskh',
  warehouse: 'ops', accountant: 'finance', hr: 'hr', it: 'it', legal: 'legal',
  staff: 'qa', qa: 'qa', product: 'product',
};

export function defaultTabFor(perms, role) {
  const all = GROUPS.flatMap((g) => g.items);
  const can = (t) => t && canSeeTab(perms, role, t.need);
  if (role === 'staff' && perms?.includes('approvals.request')) return 'role';
  if (['director', 'manager', 'leader'].includes(role) && perms?.some(p =>
    ['approvals.read', 'sop.read', 'risks.read', 'cskh.sla.read'].includes(p))) return 'role';
  const home = all.find((t) => t.id === ROLE_HOME_TAB[role]);
  if (can(home)) return home.id;
  // Khong co module nha => dung dashboard theo vai (need rong, chi can dang nhap).
  // Dashboard nay TU render trang 403 khi tai khoan khong co quyen nao (RoleDashboard
  // kiem tra du lieu API: tat ca 403 => thong bao "Khong co quyen truy cap").
  const roleTab = all.find((t) => t.id === 'role');
  if (can(roleTab)) return roleTab.id;
  const first = all.find(can);
  return first ? first.id : null;
}

// resolveTab: giu tab dang mo neu con quyen, nguoc lai chon tab mac dinh cho vai.
//
// FIX (bug that): tab hien tai la null o lan dang nhap dau (state khoi tao null, va
// logout cung setTab(null)). Truoc day `find(...) || {}` tra ve need = undefined, va
// canSeeTab voi need rong LUON true => giu nguyen null => man hinh "Khong co quyen
// truy cap" hien ra du tai khoan co day du quyen. Phai xu ly TUONG MINH truong hop
// khong tim thay tab thay vi dua vao truthiness cua `need`.
//
// Bat bien RBAC-05: khong co quyen nao => null => App render trang 403. Guard nay
// dat o day (lop phien dang nhap) chu KHONG dat trong defaultTabFor, vi defaultTabFor
// la ham chon module va van duoc dung doc lap (xem phase5.test).
export function resolveTab(cur, perms, role) {
  if (!perms || perms.length === 0) return null;
  if (!cur) return defaultTabFor(perms, role);
  const item = GROUPS.flatMap((g) => g.items).find((t) => t.id === cur);
  if (!item) return defaultTabFor(perms, role);
  return canSeeTab(perms, role, item.need) ? cur : defaultTabFor(perms, role);
}


function routeFromLocation() {
  const hash = window.location.hash;
  return hash.startsWith('#/') ? hash.slice(2) : null;
}

function replaceRoute(id) {
  window.history.replaceState(null, '', window.location.pathname + window.location.search + (id ? `#/${id}` : ''));
}

// RBAC-10: thu tu menu theo vai - module chinh cua vai dung dau sidebar.
// Chi SAP XEP lai cac tab role DA CO quyen; KHONG them quyen (loc van do canSeeTab).
const ROLE_MENU_ORDER = {
  sales: ['sales', 'role', 'cskh'],
  cskh: ['cskh', 'role', 'sales'],
  warehouse: ['ops', 'role'],
  accountant: ['finance', 'role', 'approvals'],
  cfo: ['finance', 'role', 'approvals'],
  coo: ['ops', 'role', 'sales'],
  hr: ['hr', 'role', 'approvals'],
  it: ['it', 'role'],
  legal: ['legal', 'role'],
  qa: ['qa', 'role'],
  product: ['product', 'role'],
  marketing: ['marketing', 'role'],
  staff: ['role', 'approvals'],
};

export function orderGroupsForRole(groups, role) {
  const order = ROLE_MENU_ORDER[role];
  if (!order) return groups;
  const rank = (id) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length + 1 : i;
  };
  return groups.map((g) => ({
    ...g,
    items: [...g.items].sort((a, b) => rank(a.id) - rank(b.id)),
  }));
}

// Only event contracts published by common/notify and ai/realtime invalidate a view.
export function affectsWorkspace(tab, event) {
  const type = event?.event_type;
  if (!type) return false;
  const [topic, action] = type.split('.');
  if (action === 'changed') {
    const pages = {
      order: ['sales','finance','ops','marketing'], shipment: ['sales','ops'], stock: ['ops','sales'], purchase: ['ops'],
      payment: ['finance','sales'], transaction: ['finance'], debt: ['finance','ai'], lead: ['sales','marketing'],
      customer: ['sales'], campaign: ['marketing'], quote: ['sales'], contract: ['sales','legal'],
      ticket: ['cskh'], approval: ['approvals','finance','ops','sales','legal','ai'], hr: ['hr'],
      sop: ['qa'], qa: ['qa'], feature: ['product'], incident: ['it'], risk: ['legal'], ai: ['ai'],
    };
    return Object.hasOwn(pages, topic) && (['role','ceo'].includes(tab) || pages[topic].includes(tab));
  }
  const targets = {
    'approval.created': ['approvals', 'ceo', 'role'],
    'approval.approved': ['approvals', 'ceo', 'role', 'sales', 'finance', 'ops'],
    'approval.rejected': ['approvals', 'ceo', 'role', 'sales', 'finance', 'ops'],
    'ticket.created': ['cskh', 'ceo', 'role'],
    'stock.low': ['ops', 'ceo', 'role'],
    'debt.due_soon': ['finance', 'ceo', 'role'],
    'debt.overdue': ['finance', 'ceo', 'role', 'ai'],
    'ai.task.assigned': ['ai', 'role'],
    'ai.fallback.open': ['ai', 'role'],
    'ai.recovered': ['ai', 'role'],
  };
  if (['order.created', 'order.paid', 'order.approved', 'order.rejected', 'order.cancelled', 'order.refunded'].includes(type))
    return ['sales', 'finance', 'ops', 'marketing', 'ceo', 'role'].includes(tab);
  if (['shipment.completed', 'shipment.failed', 'shipment.status_changed'].includes(type))
    return ['sales', 'ops', 'ceo', 'role'].includes(tab);
  return Object.hasOwn(targets, type) && targets[type].includes(tab);
}

const THEME_KEY = 'bizops.theme';
const DARK_MODE_QUERY = '(prefers-color-scheme: dark)';

function readThemePreference() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

function useWorkspaceTheme() {
  const [preference, setPreference] = useState(readThemePreference);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.(DARK_MODE_QUERY)?.matches ?? false);
  const theme = preference ?? (systemDark ? 'dark' : 'light');

  useEffect(() => {
    const media = window.matchMedia?.(DARK_MODE_QUERY);
    const onChange = (event) => setSystemDark(event.matches);
    const onStorage = (event) => {
      if (event.key === THEME_KEY || event.key === null) setPreference(readThemePreference());
    };
    media?.addEventListener?.('change', onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      media?.removeEventListener?.('change', onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0B1220' : '#F5F7FA');
  }, [theme]);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setPreference(next);
    try { localStorage.setItem(THEME_KEY, next); } catch { /* Preference still applies for this session. */ }
  }

  function followSystem() {
    setPreference(null);
    try { localStorage.removeItem(THEME_KEY); } catch { /* Applies in this tab. */ }
  }
  return [theme, toggleTheme, preference, followSystem];
}

const hasDraft = () => !!document.querySelector('[data-unsaved="true"]');
const canLeave = () => !hasDraft() || window.confirm('Bạn có dữ liệu chưa lưu. Rời trang và bỏ các thay đổi này?');

export default function App() {
  const [user, setUser] = useState(null);
  const [perms, setPerms] = useState([]);
  const [scope, setScope] = useState(null);
  // RBAC-03: 'ceo' chi duoc chon SAU khi server tra quyen. Truoc do tab = null.
  const [tab, setTab] = useState(routeFromLocation);
  // RBAC-04: chua biet phien dang nhap => hien loading, khong render dashboard nao.
  const [booting, setBooting] = useState(true);
  const [sessionError, setSessionError] = useState(null);
  const [version, setVersion] = useState('');
  const [navOpen, setNavOpen] = useState(false);
  const [routeNotice, setRouteNotice] = useState('');
  const [unconfirmedRequests] = useState(createUnconfirmedRequests);
  // Ghi nhớ lựa chọn thu gọn sidebar giữa các phiên (ưu tiên người dùng, không phải mặc định).
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('bizops.sidebar.collapsed') === '1'; } catch { return false; }
  });
  const [recordIntent, setRecordIntent] = useState(null);
  const [revision, setRevision] = useState(0);
  const batch = useRef(null);
  const memory = useMemo(() => createWorkspaceMemory(user, perms, scope), [user, perms, scope]);
  useLayoutEffect(() => {
    if (!tab || !user || booting) return;
    const main = document.getElementById('main');
    const page = document.scrollingElement;
    if (!main || !page) return;
    const key = 'scroll:' + tab;
    const position = memory.get(key) || 0;
    let restoring = true;
    let frame, observer, expiry;
    const save = () => { if (!restoring) memory.remember(key, page.scrollTop); };
    const finish = () => {
      restoring = false;
      observer?.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(expiry);
    };
    const restore = () => {
      if (!restoring) return;
      page.scrollTop = position;
      if (page.scrollTop >= position - 1) finish();
    };
    restore();
    if (restoring) {
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(restore);
        observer.observe(main);
      }
      frame = requestAnimationFrame(restore);
      expiry = setTimeout(finish, 1800);
    }
    const focusFrame = requestAnimationFrame(() => {
      if (document.activeElement === document.body || document.activeElement?.closest('.erp-side'))
        main.focus({ preventScroll: true });
    });
    const gestures = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    for (const type of gestures) window.addEventListener(type, finish, { passive: true });
    window.addEventListener('scroll', save, { passive: true });
    return () => {
      finish();
      cancelAnimationFrame(focusFrame);
      window.removeEventListener('scroll', save);
      for (const type of gestures) window.removeEventListener(type, finish);
    };
  }, [tab, memory, booting, user]);
  const workspaceId = JSON.stringify([user?.id ?? user?.username, user?.role, tab, perms, scope]);
  const identity = user ? JSON.stringify([user.id ?? user.username, user.role, perms, scope]) : '';
  useEffect(() => () => {
    clearTimeout(batch.current?.timer);
    batch.current = null;
  }, [workspaceId]);
  function invalidateWorkspace(event) {
    if (event && !affectsWorkspace(tab, event)) return;
    // One fixed window per burst. Later events cannot postpone reconciliation.
    if (!batch.current) {
      const pending = { events: new Set(), timer: setTimeout(() => {
        if (batch.current !== pending) return;
        batch.current = null;
        setRevision({ background: true, events: pending.events });
      }, 450) };
      batch.current = pending;
    }
    if (event) batch.current.events?.add(event.event_type);
    else batch.current.events = null;
  }
  // IAM-02: mat khau tam chua doi => backend chan moi module nghiep vu (403
  // PASSWORD_CHANGE_REQUIRED). UI phai hien man doi mat khau thay vi dashboard
  // toan loi 403.
  const [mustChange, setMustChange] = useState(false);
  // Link kich hoat tai khoan (?token=...) — hien man dat mat khau truoc khi dang nhap.
  const [activationToken] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('token') || ''; } catch { return ''; }
  });
  const [search, setSearch] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [recentModules, setRecentModules] = useState([]);
  const role = user?.role;
  const goto = useCallback((id, record) => {
    if (resolveTab(id, perms, role) !== id) return;
    if (tab !== id && !canLeave()) return;
    if (routeFromLocation() !== id) window.history.pushState(null, '', `#/${id}`);
    if (tab && tab !== id) {
      setRecentModules((previous) => [tab, ...previous.filter((item) => item !== tab && item !== id)].slice(0, 5));
    }
    setRecordIntent(record?.entity && record?.id != null ? { entity: record.entity, id: String(record.id), tab: id, memory, consume: () => setRecordIntent(null) } : null);
    setTab(id);
    setNavOpen(false);
    setSearch(memory.get('search:' + id) || '');
    setRouteNotice('');
    requestAnimationFrame(() => document.getElementById('main')?.focus({ preventScroll: true }));
    if (record && tab !== id) memory.remember('scroll:' + id, 0);
    return true;
  }, [memory, perms, role, tab]);
  const { toast, notify, clear: clearToasts, viewport: toastViewport } = useToasts(() => goto('notifications'));
  const [theme, toggleTheme, preference, followSystem] = useWorkspaceTheme();
  useEffect(() => {
    if (tab && user) memory.remember('search:' + tab, search);
  }, [memory, search, tab, user]);
  const searchRef = useRef(null);
  const paletteOpenerRef = useRef(null);
  // Nut da mo sidebar di dong: dong xong phai tra focus ve do.
  const menuBtnRef = useRef(null);

  // Realtime Notification Center: 1 ket noi SSE / tab, chi khi da dang nhap.
  const notif = useNotifications({
    enabled: !!user && !mustChange,
    // V19.3: identity that dinh danh nguoi dung. Thay doi identity => xoa sach
    // state/BroadcastChannel cua nguoi cu (khong de thong bao A lo sang B).
    identity,
    onNotify: n => {
      if (!n.silent && !n.read_at && !document.hidden && tab !== 'notifications' &&
          !document.querySelector('.notif-btn[aria-expanded="true"]')) notify(n);
      invalidateWorkspace(n);
    },
    onReconnect: topic => invalidateWorkspace(topic ? { event_type: topic + '.changed' } : null),
    onError: (message) => toast(message, 'err'),
  });

  const boot = useCallback(async (signal) => {
    let stale = false;
    try {
      const data = await api('/api/auth/me', { signal });
      if (signal?.aborted) return;
      let marker = null;
      try { marker = localStorage.getItem(sessionChangeKey); } catch { /* Memory only. */ }
      unconfirmedRequests.bind(data.user, marker);
      setUser(data.user);
      setPerms(data.permissions || []);
      setScope(data.scope || null);
      setSessionError(null);
      setMustChange(data.must_change_password === true);
      const role = data.user && data.user.role;
      const permsIn = data.permissions || [];
      setTab((cur) => {
        // Dung resolveTab: xu ly ca truong hop cur = null (chua chon tab nao).
        return resolveTab(cur, permsIn, role);
      });
    } catch (error) {
      stale = signal?.aborted || error.name === 'AbortError';
      if (stale) return;
      setUser(null);
      setPerms([]);
      setScope(null);
      setMustChange(false);
      setTab(null);
      setSessionError(error.status === 401 ? null : error);
    } finally {
      if (!stale && !signal?.aborted) setBooting(false);
    }
  }, [unconfirmedRequests]);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) boot(controller.signal);
    });
    return () => controller.abort();
  }, [boot]);

  // Lưu lựa chọn thu gọn sidebar (lỗi localStorage ở chế độ riêng tư thì bỏ qua im lặng).
  useEffect(() => {
    try { localStorage.setItem('bizops.sidebar.collapsed', collapsed ? '1' : '0'); } catch { /* không lưu được thì dùng mặc định */ }
  }, [collapsed]);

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

  // IAM-02: api.js phat su kien nay khi backend tra 403 PASSWORD_CHANGE_REQUIRED
  // (mat khau tam chua doi) => chuyen sang man doi mat khau thay vi 403 hang loat.
  useEffect(() => {
    function onMustChange() { setMustChange(true); }
    window.addEventListener('auth:password-change-required', onMustChange);
    return () => window.removeEventListener('auth:password-change-required', onMustChange);
  }, []);

  const clearWorkspace = useCallback(() => {
    setUser(null);
    setPerms([]);
    setScope(null);
    setMustChange(false);
    setTab(null);
    setSearch('');
    clearToasts();
    setPaletteOpen(false);
    setHelpOpen(false);
    setRecentModules([]);
    setNavOpen(false);
    setRouteNotice('');
    setRecordIntent(null);
    unconfirmedRequests.clear();
  }, [unconfirmedRequests, clearToasts]);

  useEffect(() => {
    function onExpired() {
      clearWorkspace();
      setBooting(false);
      if (routeFromLocation()) replaceRoute(null);
      toast('Phiên đăng nhập đã hết, vui lòng đăng nhập lại', 'err');
    }
    function onSessionChange(event) {
      if (event.key !== sessionChangeKey) return;
      resetSession();
      clearWorkspace();
      setBooting(true);
      boot();
    }
    window.addEventListener('auth:expired', onExpired);
    window.addEventListener('storage', onSessionChange);
    return () => {
      window.removeEventListener('auth:expired', onExpired);
      window.removeEventListener('storage', onSessionChange);
    };
  }, [boot, clearWorkspace, toast]);

  useEffect(() => {
    if (!user || mustChange) return undefined;
    function isTyping(el) {
      return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    }
    function onKey(e) {
      if (e.defaultPrevented || e.isComposing) return;
      if (navOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setNavOpen(false);
        }
        return;
      }
      if (helpOpen) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        if (!paletteOpen && document.querySelector('[aria-modal="true"]')) return;
        e.preventDefault();
        if (!paletteOpen) paletteOpenerRef.current = document.activeElement;
        setPaletteOpen((v) => !v);
        return;
      }
      if (paletteOpen || e.metaKey || e.ctrlKey || e.altKey || e.target?.closest?.('[role="dialog"]')) return;
      if (isTyping(e.target)) return;
      if (e.key === '/' && searchRef.current) { e.preventDefault(); searchRef.current.focus(); }
      else if (e.key === '?') { e.preventDefault(); setHelpOpen(true); }
      else if (e.key === 'Escape') { setSearch(''); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [user, mustChange, navOpen, paletteOpen, helpOpen]);

  // Sidebar di dong (<=1024px): dua focus vao trong khi mo, tra focus khi dong.
  useEffect(() => {
    if (!navOpen) return undefined;
    // Tren desktop sidebar luon hien thi -> khong co gi de quan ly focus.
    const media = window.matchMedia?.('(max-width: 1024px)');
    if (media && !media.matches) return undefined;
    const side = document.getElementById('app-sidebar');
    const opener = document.activeElement;
    // Sao chep ref ra bien: cleanup chay sau nay, ref co the da doi.
    const menuBtn = menuBtnRef.current;
    side?.querySelector('.side-close')?.focus();
    function onWidthChange(event) { if (!event.matches) setNavOpen(false); }
    function trapFocus(event) {
      if (event.key !== 'Tab') return;
      const controls = side?.querySelectorAll('.side-close, .nav-item');
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    media?.addEventListener?.('change', onWidthChange);
    side?.addEventListener('keydown', trapFocus);
    return () => {
      media?.removeEventListener?.('change', onWidthChange);
      side?.removeEventListener('keydown', trapFocus);
      const cur = document.activeElement;
      // Chi gianh lai focus khi no da mat (ve body hoac con nam trong sidebar
      // vua bi an). Neu da co dich den cu the (vd nut menu) thi ton trong.
      const lost = !cur || cur === document.body || (side && side.contains(cur));
      if (!lost) return;
      const validOpener = opener && opener !== document.body && document.contains(opener) && !side?.contains(opener)
        ? opener : null;
      if (validOpener && typeof validOpener.focus === 'function') validOpener.focus();
      else if (menuBtn) menuBtn.focus();
      else document.getElementById('main')?.focus();
    };
  }, [navOpen]);

  useEffect(() => {
    if (!role || mustChange) return undefined;
    function warnOnUnload(event) {
      if (!hasDraft()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    function readRoute() {
      const requested = routeFromLocation();
      if (!requested && window.location.hash) return;
      const next = resolveTab(requested, perms, role);
      const current = document.querySelector('.workspace[data-tab]')?.dataset.tab;
      if (current && current !== next && !canLeave()) {
        replaceRoute(current);
        return;
      }
      setRecordIntent(null);
      setTab(next);
      setSearch(memory.get('search:' + next) || '');
      setNavOpen(false);
      if (requested && next !== requested) {
        setRouteNotice(Object.hasOwn(TAB_VIEW, requested) ? 'Tài khoản của bạn không có quyền mở module được liên kết.' : 'Không tìm thấy module được liên kết.');
        replaceRoute(next);
      } else setRouteNotice('');
    }
    const requested = routeFromLocation();
    if (requested) readRoute();
    window.addEventListener('beforeunload', warnOnUnload);
    window.addEventListener('popstate', readRoute);
    window.addEventListener('hashchange', readRoute);
    return () => {
      window.removeEventListener('beforeunload', warnOnUnload);
      window.removeEventListener('popstate', readRoute);
      window.removeEventListener('hashchange', readRoute);
    };
  }, [mustChange, perms, role, memory]);

  async function logout() {
    if (!canLeave()) return;
    try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch { /* logout luôn clear FE */ }
    // RBAC-08 (cross-account isolation): xoa TOAN BO state cua tai khoan truoc,
    // ke ca tab dang mo va du lieu cache cua cac tab. Neu khong, tab cua tai khoan
    // truoc con nguyen khi dang nhap tai khoan khac.
    clearWorkspace();
    if (routeFromLocation()) replaceRoute(null);
  }

  function navigateNotification(link, notification) {
    const match = /^\/([a-z]+)(?:[/?#]|$)/.exec(String(link || ''));
    const id = match?.[1];
    const allowed = id && resolveTab(id, perms, role) === id;
    const entity = notification?.entity_type;
    const recordId = notification?.entity_id;
    const targets = { approvals: 'approvals', tickets: 'cskh', shipments: 'ops', orders: 'sales', debts: 'finance' };
    const record = allowed && targets[entity] === id && Number.isSafeInteger(recordId) && recordId > 0
      ? { entity, id: recordId } : null;
    if (!allowed || (entity === 'shipments' && !perms.includes('shipments.read'))) {
      toast('Bạn không có quyền mở mục liên quan.', 'info');
      return;
    }
    goto(id, record);
  }

  const visibleGroups = useMemo(
    () => perms.length ? orderGroupsForRole(
      GROUPS
        .map((g) => ({ ...g, items: g.items.filter((t) => canSeeTab(perms, role, t.need)) }))
        .filter((g) => g.items.length),
      role,
    ) : [],
    [perms, role],
  );
  if (booting) {
    // RBAC-04: chua xac dinh duoc phien/quyen => khong render dashboard nao.
    return (
      <div className="auth-shell">
        <main id="main" className="auth-main"><LoadingState label="Đang xác định quyền truy cập…" /></main>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="auth-shell">
        <a className="skip-link" href="#main">Bỏ qua tới nội dung</a>
        <div className="auth-aside" aria-hidden="true">
          <div className="auth-aside-brand">
            <BrandMark />
            <div>
              <b>BizOps AI</b>
                <em>Không gian làm việc</em>
            </div>
          </div>
            <svg className="workplace-map" viewBox="0 0 500 220" focusable="false">
              <defs>
                <linearGradient id="plane" x2="1" y2="1">
                  <stop stopColor="#98ffe1"/><stop offset="1" stopColor="#0fa89c"/>
                </linearGradient>
                <path id="tile" d="M0 -46 92 0 0 46 -92 0Z" strokeLinejoin="round"/>
              </defs>
              <g fill="none" stroke="#5dcfc8" strokeWidth="1.5">
                <path opacity=".55" d="M12 138 93 97 164 132 250 89 336 132 407 97 488 138 M12 83 93 123 164 88 M336 88 407 123 488 83 M63 42 194 108 M437 42 306 108"/>
                {[93,407].map(x => <g key={x} transform={`translate(${x} 110)`}>
                  <use href="#tile" transform="scale(.54)" fill="#133c4b"/>
                  <circle r="7" fill="#99ffe0" strokeWidth="9" strokeOpacity=".24"/>
                </g>)}
                {[163,131,99].map(y => <use key={y} href="#tile" transform={`translate(250 ${y})`} fill="#0e414d" stroke="#57cbbb" strokeWidth="3"/>)}
                <use href="#tile" transform="translate(250 67)" fill="url(#plane)" stroke="#b4ffec" strokeWidth="3"/>
                <path d="m219 67 31-15 31 15-31 15z" fill="#083039" stroke="none"/>
                <path d="M250 52V23m-12 35V36m24 22V36" stroke="#effffc" strokeWidth="5" strokeLinecap="round"/>
              </g>
            </svg>
            <div className="workplace-intro">
              <strong>Một nơi cho cả đội.</strong>
              <p className="auth-aside-note">Theo dõi đơn hàng, phê duyệt và công việc của phòng ban trong cùng một không gian.</p>
            </div>
        </div>
        <main id="main" className="auth-main">
          {/* Link kich hoat (?token=...) tu HR/IT: dat mat khau truoc khi dang nhap. */}
          {activationToken
            ? <ActivateAccount toast={toast} onDone={() => { window.location.href = window.location.pathname; }} />
            : sessionError ? <ErrorState error={sessionError} onRetry={() => { setBooting(true); boot(); }} />
              : <Login onDone={boot} toast={toast} />}
        </main>
        {toastViewport}
      </div>
    );
  }

  // IAM-02: dang nhap thanh cong nhung con mat khau tam => chi cho doi mat khau.
  if (mustChange) {
    return (
      <div className="auth-shell">
        <a className="skip-link" href="#main">Bỏ qua tới nội dung</a>
        <main id="main" className="auth-main">
          <ChangePassword
            toast={toast}
            onDone={clearWorkspace}
          />
        </main>
        {toastViewport}
      </div>
    );
  }

  const canDecide = perms.includes('approvals.decide');
  const scopeText = scope
    ? (scope.all_depts ? 'toàn công ty' : (scope.depts === 'ALL' ? 'toàn công ty' : (scope.depts || []).join(', ')))
    : '';
  const View = TAB_VIEW[tab] || null;
  const activeGroup = visibleGroups.find((group) => group.items.some((item) => item.id === tab))?.name;

  return (
    <div className={'erp' + (navOpen ? ' open' : '') + (collapsed ? ' side-collapsed' : '') + (paletteOpen || helpOpen ? ' dialog-open' : '')}>
      <a className="skip-link" href="#main" inert={navOpen || paletteOpen || helpOpen ? '' : undefined} onClick={(event) => {
        event.preventDefault();
        const main = document.getElementById('main');
        main?.focus({ preventScroll: true });
        main?.scrollIntoView?.({ block: 'start' });
      }}>Bỏ qua tới nội dung</a>

      <div className="sidebar-slot" inert={paletteOpen || helpOpen ? '' : undefined}><AppSidebar
        groups={visibleGroups}
        active={tab}
        onPrepare={prepareModule}
        onNavigate={goto}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        mobileOpen={navOpen}
        onCloseMobile={() => setNavOpen(false)}
        version={version}
        footer={(
          <div className="side-foot-inner">
            <span className="pill role-pill"><Icon name="shield" size={12} />{role}</span>
            <span className="side-foot-meta">{perms.length} quyền</span>
          </div>
        )}
      /></div>

      <div className="erp-main" inert={navOpen || paletteOpen || helpOpen ? '' : undefined}>
        <CommandBar
          title={TITLES[tab] || 'BizOps AI'}
          activeGroup={activeGroup === TITLES[tab] ? undefined : activeGroup}
          onMenu={() => setNavOpen((v) => !v)}
          menuOpen={navOpen}
          menuBtnRef={menuBtnRef}
          user={user}
          role={role}
          onLogout={logout}
          searchValue={search}
          searchRef={searchRef}
          onSearch={setSearch}
          onOpenPalette={(event) => {
            paletteOpenerRef.current = event.currentTarget;
            setPaletteOpen(true);
          }}
          onOpenHelp={() => setHelpOpen(true)}
          theme={theme}
          onThemeToggle={toggleTheme}
          onThemeSystem={preference ? followSystem : undefined}
          notif={notif}
          onNavigate={navigateNotification}
          scopePill={scope && (
            <span className="pill scope-pill" title="Phạm vi dữ liệu do server quyết định">
              <Icon name="building" size={12} />
              <span className="scope-pill-text">{scope.user_dept || scope.dept_code || scope.dept || '—'} · {scopeText || '—'}</span>
            </span>
          )}
          actions={(
            <button type="button" className="icon-btn logout-btn" onClick={logout} aria-label="Đăng xuất" title="Đăng xuất">
              <Icon name="logout" size={17} />
            </button>
          )}
        />
        <main id="main" className="erp-content" tabIndex={-1}>
          {routeNotice && <div className="alert warn workspace-route-notice" role="status">{routeNotice}</div>}
          {View ? (
            <div className="workspace" data-tab={tab} key={workspaceId}>
              <ErrorBoundary resetKey={workspaceId}>
                <RefreshContext.Provider value={revision}>
                <WorkspaceMemory.Provider value={memory}>
                <RecordIntent.Provider value={recordIntent?.memory === memory && recordIntent.tab === tab ? recordIntent : null}>
                <SearchContext.Provider value={search}>
                  <Suspense fallback={<LoadingState label="Đang tải module…" />}>
                    <View toast={toast} canDecide={canDecide} search={search} user={user} permissions={perms} scope={scope}
                      notif={tab === 'notifications' || (tab === 'role' && role === 'staff') ? notif : undefined}
                      onNavigate={goto} onNotificationNavigate={tab === 'notifications' ? navigateNotification : undefined}
                      unconfirmedRequests={unconfirmedRequests} />
                  </Suspense>
                </SearchContext.Provider>
                </RecordIntent.Provider>
                </WorkspaceMemory.Provider>
                </RefreshContext.Provider>
              </ErrorBoundary>
            </div>
          ) : (
            // RBAC-05: khong co module nao duoc cap => 403, khong fallback ve CEO/Admin.
            <div className="workspace">
              <EmptyState
                title="Không có quyền truy cập"
                hint={'Tài khoản này chưa được cấp quyền cho module nào. Liên hệ quản trị viên (IAM) để được cấp quyền.'}
              />
            </div>
          )}
        </main>
      </div>

      {navOpen && <button type="button" className="scrim" tabIndex={-1} aria-label="Đóng menu" onClick={() => setNavOpen(false)} />}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        returnFocusRef={paletteOpenerRef}
        groups={visibleGroups}
        recentModules={recentModules.filter((id) => id !== tab)}
        titles={TITLES}
        onNavigate={goto}
        onFilter={View ? (value) => {
          setSearch(value);
          requestAnimationFrame(() => searchRef.current?.focus());
        } : undefined}
        actions={[
          ...(paletteOpen ? Array.from(document.querySelectorAll('#main [data-command]')) : []).filter(el => el.dataset.command).map(el => ({
            id: 'section:' + el.id, kind: 'Trong trang', label: el.dataset.command, icon: 'arrowRight',
            run: () => requestAnimationFrame(() => {
              if (!el.isConnected) return;
              el.focus({ preventScroll: true });
              el.scrollIntoView({ block: 'start' });
            }),
          })),
          View && { id: 'act:refresh', kind: 'Hành động', label: 'Tải lại tab hiện tại', icon: 'refresh', run: () => {
                if (tab === 'notifications') { notif.reload(); notif.loadPrefs(); }
                else setRevision({background: false});
              } },
          View && search && { id: 'act:clearsearch', kind: 'Hành động', label: 'Xóa từ khóa tìm nhanh', icon: 'close', run: () => setSearch('') },
          preference && { id: 'act:system-theme', kind: 'Giao diện', label: 'Theo giao diện hệ thống', alias: 'system theme', icon: 'spark', run: followSystem },
          { id: 'act:theme', kind: 'Giao diện', label: theme === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối', alias: 'theme appearance dark light', icon: 'spark', run: toggleTheme },
          { id: 'act:help', kind: 'Hành động', label: 'Xem phím tắt & trợ giúp', icon: 'info', run: () => setHelpOpen(true) },
          perms.includes('approvals.read') && { id: 'act:approvals', kind: 'Hành động', label: 'Mở hàng chờ phê duyệt', icon: 'approvals', run: () => goto('approvals') },
          { id: 'act:logout', kind: 'Hành động', label: 'Đăng xuất', icon: 'logout', run: logout },
        ].filter(Boolean)}
      />

      <ConfirmDialog open={helpOpen} title="Phím tắt & trợ giúp"
        body={(
          <dl className="kbd-list">
            <div><dt><kbd>Ctrl/⌘</kbd><kbd>K</kbd></dt><dd>Mở bảng lệnh (chuyển tab, hành động)</dd></div>
            <div><dt><kbd>/</kbd></dt><dd>Focus ô tìm nhanh — lọc mọi bảng trong tab đang mở</dd></div>
            <div><dt><kbd>?</kbd></dt><dd>Mở hộp trợ giúp này</dd></div>
            <div><dt><kbd>Esc</kbd></dt><dd>Xóa từ khóa tìm nhanh / đóng hộp thoại</dd></div>
            <div><dt><kbd>Tab</kbd></dt><dd>Di chuyển giữa các phần tử có thể focus</dd></div>
          </dl>
        )}
        confirmLabel="Đã hiểu" onConfirm={() => setHelpOpen(false)} onCancel={() => setHelpOpen(false)} onClose={() => setHelpOpen(false)} />

      {toastViewport}
    </div>
  );
}
