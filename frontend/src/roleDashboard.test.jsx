import { describe, it, expect } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { SearchContext } from './hooks/useSearch.js';
import RoleDashboard from './tabs/RoleDashboard.jsx';
import { mockFetch, okBody, errBody } from './test/mockFetch.js';

const noop = () => {};

// Render trong act de cac promise fetch (useQuery) resolve truoc khi assert,
// tranh warning "state update not wrapped in act".
const renderDash = (role) => act(async () => { render(<RoleDashboard user={{ role }} toast={noop} />); });

// Dashboard theo vai: khoi nao API tra MANG thi phai hien BANG, khong duoc
// hien "Chua co du lieu" (loi that: renderer chi hieu object tong hop).

describe('[RBAC-09] RoleDashboard hien du lieu dang danh sach', () => {
  it('tìm được bản ghi ngoài 12 dòng đầu trong khối dữ liệu theo vai trò', async () => {
    mockFetch({
      '/api/qa-checks': () => ({ body: okBody(Array.from({ length: 16 }, (_, id) => ({ id, code: 'QC-' + id }))) }),
      '/api/product-features': () => ({ body: okBody([]) }),
    });
    render(<SearchContext.Provider value="QC-15"><RoleDashboard user={{ role: 'qa' }} toast={noop} /></SearchContext.Provider>);
    expect(await screen.findByText('QC-15')).toBeInTheDocument();
    expect(screen.queryByText('QC-1')).toBeNull();
  });
  it('qa: /api/qa-checks tra mang -> hien bang co gia tri that', async () => {
    mockFetch({
      '/api/qa-checks': () => ({ body: okBody([{ id: 1, code: 'QC-1', status: 'pass', note: 'dat' }]) }),
      '/api/product-features': () => ({ body: okBody([]) }),
    });
    await renderDash('qa');
    expect(await screen.findByText('QC-1')).toBeInTheDocument();
    // Tieu de cot phai hien (DataTable doc prop `head`, khong phai `label`).
    expect(screen.getByText('Mã')).toBeInTheDocument();
    // Cot status dung StatusBadge (nhan tieng Viet), khong in raw enum.
    expect(within(screen.getByText('QC-1').closest('tr')).getByText('Đạt')).toBeInTheDocument();
    expect(within(document.getElementById('dataset-pf')).getByText('Chưa có dữ liệu')).toBeInTheDocument();
  });

  it('khoi 403 bi AN, khong lam sap ca dashboard', async () => {
    mockFetch({
      '/api/qa-checks': () => ({ status: 403, body: errBody('FORBIDDEN', 'khong co quyen') }),
      '/api/product-features': () => ({ body: okBody([{ id: 2, title: 'In hoa don' }]) }),
    });
    await renderDash('qa');
    expect(await screen.findByText('In hoa don')).toBeInTheDocument();
    // Tieu de khoi bi 403 khong duoc xuat hien.
    expect(screen.queryByText('Kiểm tra chất lượng')).not.toBeInTheDocument();
  });

  it('shows each failed department and retries only the overview while preserving permitted stale data', async () => {
    let attempt = 0;
    const fetch = mockFetch({
      '/api/departments/overview': () => ({ body: okBody(++attempt === 1 ? {
        hr: { status: 'error' }, sales: { orders30d: 0 }, finance: { hidden: true, ar_overdue_count: 999 },
      } : {
        hr: { present_today: 0 }, sales: { status: 'error' }, finance: { hidden: true, ar_overdue_count: 999 },
      }) }),
      '/api/ai/me': () => ({ body: okBody({ tasks: [] }) }),
    });
    render(<RoleDashboard user={{ id: 1, role: 'owner' }} permissions={['departments.overview.read']}
      scope={{ role: 'owner', all_depts: true }} toast={noop} />);
    expect(await screen.findByText('Nhân sự · Tạm thời không tải được dữ liệu')).toBeInTheDocument();
    expect(screen.queryByText('Tài chính')).not.toBeInTheDocument();
    await act(async () => screen.getByRole('button', { name: 'Thử lại phòng ban' }).click());
    expect(await screen.findByText(/Kinh doanh · Dữ liệu cũ lúc/)).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([url]) => url === '/api/departments/overview')).toHaveLength(2);
    expect(fetch.mock.calls.filter(([url]) => url === '/api/ai/me')).toHaveLength(1);
  });

  it('vai chua co khoi -> empty state ro rang', async () => {
    await renderDash('khong_ton_tai');
    expect(screen.getByText('Chưa có dashboard cho vai này')).toBeInTheDocument();
  });

  it('cskh: CSAT dang object -> the KPI, SLA dang mang -> bang', async () => {
    mockFetch({
      '/api/cskh/tickets': () => ({ body: okBody([{ id: 1, code: 'TK-1', status: 'open' }]) }),
      '/api/cskh/sla': () => ({ body: okBody([{ id: 9, code: 'TK-9', priority: 'high' }]) }),
      '/api/cskh/csat': () => ({ body: okBody({ avg: 4.5, count: 12 }) }),
    });
    await renderDash('cskh');
    expect(await screen.findByText('TK-9')).toBeInTheDocument(); // mang -> bang
    expect(await screen.findByText('4.5')).toBeInTheDocument();  // object -> KPI
  });
});

