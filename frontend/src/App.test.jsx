import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App, { canSeeTab, defaultTabFor, orderGroupsForRole } from './App.jsx';
import { mockFetch, okBody } from './test/mockFetch.js';

afterEach(() => window.history.replaceState(null, '', '/'));

const ME_STAFF = {
  user: { username: 'nv1', role: 'staff', employee_code: 'NV001' },
  // Moi module can quyen DOC rieng (khong con dung chung orders.read).
  permissions: ['orders.read', 'qa.checks.read', 'it.incidents.read', 'sop.write'],
  scope: { dept_code: 'qa', depts: ['qa'] },
};

function healthRoute() {
  return { '/api/health': () => ({ body: okBody({ status: 'up', version: '11.1.0' }) }) };
}

describe('canSeeTab (phan quyen giao dien)', () => {
  // RBAC-01: KHONG con bypass theo role. Quyen do server/contract quyet dinh.
  it('owner/ceo KHONG duoc bypass permission', () => {
    expect(canSeeTab([], 'owner', ['finance.read', 'hr.read'])).toBe(false);
    expect(canSeeTab([], 'ceo', ['finance.read'])).toBe(false);
    // Co du quyen thi moi thay.
    expect(canSeeTab(['finance.read', 'hr.read'], 'owner', ['finance.read', 'hr.read'])).toBe(true);
  });
  it('role thuong can DU quyen cua tab (khong phai chi 1)', () => {
    expect(canSeeTab(['orders.write'], 'sales', ['orders.write', 'leads.write'])).toBe(false);
    expect(canSeeTab(['orders.write', 'leads.write'], 'sales', ['orders.write', 'leads.write'])).toBe(true);
  });
  it('khong co quyen nao -> an tab', () => {
    expect(canSeeTab([], 'staff', ['finance.read'])).toBe(false);
  });
  // RBAC-02: khong fallback ve Dashboard CEO.
  it('defaultTabFor khong fallback ve ceo khi khong co quyen', () => {
    // Khong co quyen module nao -> vao dashboard theo vai (need rong), KHONG phai 'ceo'.
    expect(defaultTabFor([], 'staff')).toBe('role');
    expect(defaultTabFor(['orders.read'], 'staff')).toBe('role');
  });
  // RBAC-07: moi role uu tien module "nha" cua minh.
  it('defaultTabFor uu tien module chinh cua role', () => {
    const all = ['orders.read', 'finance.read', 'hr.read', 'it.incidents.read', 'qa.checks.read', 'products.read'];
    expect(defaultTabFor(all, 'hr')).toBe('hr');
    expect(defaultTabFor(all, 'accountant')).toBe('finance');
    expect(defaultTabFor(all, 'warehouse')).toBe('ops');
    expect(defaultTabFor(all, 'it')).toBe('it');
    // Role khong co module nha -> dashboard theo vai (khong phai tab dau menu).
    expect(defaultTabFor(['finance.read'], 'sales')).toBe('role');
    // Role sales co quyen orders.read -> dung module nha cua minh.
    expect(defaultTabFor(['orders.read'], 'sales')).toBe('sales');
  });
  // FINAL HARDENING: tab CEO chi dua tren executive.dashboard.read, KHONG phai finance.read.
  it('co finance.read nhung khong co executive.dashboard.read thi KHONG thay tab CEO', () => {
    expect(canSeeTab(['finance.read'], 'accountant', ['executive.dashboard.read'])).toBe(false);
    expect(canSeeTab(['finance.read'], 'cfo', ['executive.dashboard.read'])).toBe(false);
    expect(canSeeTab(['finance.read'], 'coo', ['executive.dashboard.read'])).toBe(false);
    expect(canSeeTab(['finance.read'], 'director', ['executive.dashboard.read'])).toBe(false);
    // Chi khi duoc cap executive that.
    expect(canSeeTab(['executive.dashboard.read'], 'ceo', ['executive.dashboard.read'])).toBe(true);
  });
  // RBAC-10: menu sap theo vai, nhung KHONG them quyen.
  it('orderGroupsForRole chi sap xep, khong them tab ngoai quyen', () => {
    const groups = orderGroupsForRole([{ name: 'G', items: [{ id: 'role' }, { id: 'sales' }, { id: 'cskh' }] }], 'sales');
    expect(groups[0].items.map((i) => i.id)).toEqual(['sales', 'role', 'cskh']);
    const same = [{ name: 'G', items: [{ id: 'a' }, { id: 'b' }] }];
    expect(orderGroupsForRole(same, 'khong_ton_tai')).toEqual(same);
  });
});

describe('App', () => {
  it('opens a permitted deep link, restores it on Back, and focuses the actual search field', async () => {
    window.history.replaceState(null, '', '/#/qa');
    mockFetch({ '/api/auth/me': () => ({ body: okBody(ME_STAFF) }), '/api/qa-checks': () => ({ body: okBody([]) }), ...healthRoute() });
    render(<App />);
    const nav = within(await screen.findByRole('navigation', { name: 'Module nghiệp vụ' }));
    expect(nav.getByRole('button', { name: 'QA' })).toHaveAttribute('aria-current', 'page');
    await userEvent.keyboard('/');
    const search = screen.getByRole('searchbox', { name: 'Lọc bảng trong trang' });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: 'trà' } });
    fireEvent.keyDown(search, { key: 'Escape', isComposing: true });
    expect(search).toHaveValue('trà');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    await userEvent.click(nav.getByRole('button', { name: 'Kinh doanh' }));
    expect(window.location.hash).toBe('#/sales');
    act(() => window.history.back());
    await waitFor(() => expect(nav.getByRole('button', { name: 'QA' })).toHaveAttribute('aria-current', 'page'));
  });

  it('giữ biểu mẫu QA khi hủy chuyển trang và bỏ cảnh báo sau khi xóa nội dung', async () => {
    window.history.replaceState(null, '', '/#/qa');
    const me = { ...ME_STAFF, permissions: [...ME_STAFF.permissions, 'qa.write'] };
    mockFetch({ '/api/auth/me': () => ({ body: okBody(me) }), '/api/qa-checks': () => ({ body: okBody([]) }), ...healthRoute() });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<App />);
      const input = await screen.findByRole('spinbutton');
      const nav = within(screen.getByRole('navigation', { name: 'Module nghiệp vụ' }));
      await userEvent.type(input, '42');
      await userEvent.click(nav.getByRole('button', { name: 'Kinh doanh' }));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(input).toHaveValue(42);
      expect(window.location.hash).toBe('#/qa');
      await userEvent.clear(input);
      await userEvent.click(nav.getByRole('button', { name: 'Kinh doanh' }));
      expect(window.location.hash).toBe('#/sales');
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally { confirm.mockRestore(); }
  });

  it('explains a denied deep link without fetching the restricted module', async () => {
    window.history.replaceState(null, '', '/#/finance');
    const fetchFn = mockFetch({ '/api/auth/me': () => ({ body: okBody(ME_STAFF) }), ...healthRoute() });
    render(<App />);
    expect(await screen.findByText('Tài khoản của bạn không có quyền mở module được liên kết.')).toBeInTheDocument();
    expect(fetchFn.mock.calls.some(([url]) => String(url).startsWith('/api/finance'))).toBe(false);
    expect(window.location.hash).toBe('#/qa');
  });

  it('shows the same notification history in the bell and the linked page', async () => {
    const item = { id: 42, category: 'system', title: 'Báo cáo mới', priority: 'normal' };
    const calls = mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      '/api/notifications?limit=30': () => ({ body: okBody([item]) }),
      '/api/notifications?limit=31&sort=id': () => ({ body: okBody([item]) }),
      '/api/notifications/unread-count': () => ({ body: okBody({ unread: 1 }) }),
      '/api/notifications/preferences': () => ({ body: okBody([]) }),
      ...healthRoute(),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Thông báo (1 chưa đọc)' }));
    expect(screen.getByRole('button', { name: 'Chưa đọc: Báo cáo mới' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Xem tất cả thông báo' }));
    expect(await within(screen.getByRole('main')).findByRole('button', { name: 'Chưa đọc: Báo cáo mới' })).toBeInTheDocument();
    expect(calls.mock.calls.some(([url]) => url === '/api/notifications?limit=31&sort=id')).toBe(true);
  });

  it('hien form dang nhap khi /api/auth/me tra 401', async () => {
    mockFetch({
      '/api/auth/me': () => ({ status: 401, body: { ok: false, error: { code: 'AUTH', message: 'chua dang nhap' } } }),
      ...healthRoute(),
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeInTheDocument();
  });

  it('dang nhap san: chi hien tab theo quyen, hien pham vi scope server tra ve', async () => {
    mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      ...healthRoute(),
    });
    render(<App />);
    // QA/IT/Product co quyen -> hien
    expect(await screen.findByRole('button', { name: 'QA' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'IT' })).toBeInTheDocument();
    // Finance/HR khong co quyen -> KHONG hien
    expect(screen.queryByRole('button', { name: 'Tài chính' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nhân sự' })).toBeNull();
    // Pham vi do server quyet dinh duoc hien thi
    expect(screen.getByText(/qa · qa/)).toBeInTheDocument();
    // Version lay tu /api/health, khong hardcode
    await waitFor(() => expect(screen.getByText('11.1.0')).toBeInTheDocument());
  });

  it('owner co du quyen thay toan bo 11 tab nghiep vu', async () => {
    mockFetch({
      // RBAC-01: owner phai co quyen THAT (khong con bypass rong quyen).
      '/api/auth/me': () => ({ body: okBody({ user: { username: 'boss', role: 'owner' },
        permissions: ['executive.dashboard.read', 'finance.read', 'orders.read', 'products.read', 'approvals.read', 'hr.read', 'audit.read',
          'marketing.campaigns.read', 'cskh.tickets.read', 'it.incidents.read',
          'product.features.read', 'qa.checks.read'],
        scope: { all_depts: true, dept_code: 'ceo' } }) }),
      ...healthRoute(),
    });
    render(<App />);
    const nav = within(await screen.findByRole('navigation', { name: 'Module nghiệp vụ' }));
    for (const label of ['CEO', 'Kinh doanh', 'Marketing', 'CSKH', 'Kho và vận hành', 'Tài chính', 'Sản phẩm', 'QA', 'Nhân sự', 'IT', 'Pháp chế']) {
      expect(nav.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText(/toàn công ty/)).toBeInTheDocument();
  });

  it('owner KHONG co quyen -> khong thay tab, hien 403 (khong fallback CEO)', async () => {
    mockFetch({
      '/api/auth/me': () => ({ body: okBody({ user: { username: 'boss', role: 'owner' }, permissions: [], scope: {} }) }),
      ...healthRoute(),
    });
    render(<App />);
    expect(await screen.findByText('Không có quyền truy cập')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CEO' })).toBeNull();
  });

  it('cross-account: sau logout+login tai khoan khac khong con du lieu tai khoan truoc', async () => {
    let who = 'owner';
    const fetchFn = mockFetch({
      '/api/auth/me': () => ({ body: okBody(who === 'owner'
        ? { user: { username: 'boss', role: 'owner' }, permissions: ['finance.read', 'hr.read'], scope: { all_depts: true, dept_code: 'ceo' } }
        : { user: { username: 'nv1', role: 'staff' }, permissions: ['qa.checks.read'], scope: { dept_code: 'qa', depts: ['qa'] } }) }),
      '/api/auth/logout': () => ({ body: okBody({}) }),
      '/api/auth/login': () => ({ body: okBody({ csrf_token: 'csrf-test' }) }),
      '/api/debts': () => ({ body: okBody([{ id: 52, order_id: 5288352, type: 'receivable', status: 'open', amount: 50000, paid: 0 }]) }),
      '/api/transactions': () => ({ body: okBody([]) }),
      '/api/unallocated-payments': () => ({ body: okBody([]) }),
      '/api/finance/kpis': () => ({ body: okBody({}) }),
      ...healthRoute(),
    });
    render(<App />);
    // Tai khoan owner: thay HR + Finance.
    expect(await screen.findByRole('button', { name: 'Nhân sự' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tài chính' }));
    expect(await screen.findByRole('cell', { name: '5288352' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    // Doi tai khoan roi dang nhap lai.
    who = 'staff';
    await userEvent.type(await screen.findByLabelText('Tên đăng nhập'), 'nv1');
    expect(screen.queryByText('5288352')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Mật khẩu'), 'User@12345');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    // STAFF khong duoc thay module cua owner.
    expect(await screen.findByRole('button', { name: 'QA' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nhân sự' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tài chính' })).toBeNull();
    expect(screen.queryByText('5288352')).not.toBeInTheDocument();
    expect(fetchFn.mock.calls.filter(([url]) => url === '/api/debts')).toHaveLength(1);
    expect(fetchFn.mock.calls.filter(([url, init]) => url === '/api/auth/logout' && init.method === 'POST')).toHaveLength(1);
    expect(fetchFn.mock.calls.filter(([url, init]) => url === '/api/auth/login' && init.method === 'POST')).toHaveLength(1);
  });

  it('dang xuat: goi /api/auth/logout roi quay ve form dang nhap', async () => {
    const fetchFn = mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      '/api/auth/logout': () => ({ body: okBody({}) }),
      ...healthRoute(),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Đăng xuất' }));
    expect(fetchFn.mock.calls.some(([u]) => String(u).startsWith('/api/auth/logout'))).toBe(true);
    expect(await screen.findByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeInTheDocument();
  });

  it('su kien auth:expired -> hien lai form dang nhap + toast', async () => {
    mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      ...healthRoute(),
    });
    render(<App />);
    await screen.findByRole('button', { name: 'QA' });
    act(() => { window.dispatchEvent(new CustomEvent('auth:expired')); });
    expect(await screen.findByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeInTheDocument();
    expect(screen.getByText(/Phiên đăng nhập đã hết/)).toBeInTheDocument();
  });
});
