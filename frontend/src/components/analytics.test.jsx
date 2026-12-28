import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import RoleDashboard from '../tabs/RoleDashboard.jsx';
import { ROLE_FOCUS } from '../roleFocus.js';
import { blocksFor, chartGroups, CHARTS, DATASETS } from '../tabs/roleDashboardData.js';
import { readSections, useQuery } from '../hooks/useApi.js';
import { RecordIntent } from '../hooks/useWorkspaceValue.js';
import { fmtVND } from '../api.js';
import { mockFetch, okBody } from '../test/mockFetch.js';
import SalesTrend, { salesPeriod } from './SalesTrend.jsx';
import { DataTable } from './ui.jsx';

it('kiểm tra nguồn và quyền cho từng vai trò, giữ đúng phạm vi cá nhân', () => {
  expect(Object.keys(ROLE_FOCUS)).toHaveLength(18);
  for (const [role, focus] of Object.entries(ROLE_FOCUS)) {
    for (const key of focus.panels) expect(DATASETS[key].permission).toBeTruthy();
    for (const [source, chart] of Object.entries(focus.charts)) {
      expect(focus.panels).toContain(source);
      expect(CHARTS[chart]).toBeDefined();
    }
    expect(blocksFor(role, [], { all_depts: true })).toEqual([]);
    expect(blocksFor(role, ['departments.overview.read'], { depts: ['sales'] })).toEqual([]);
  }
  const blocks = blocksFor('staff', ['approvals.read', 'approvals.request'], { all_depts: true });
  expect(blocks.map(b => b[2])).toEqual(['/api/approvals/mine?limit=50']);
  for (const role of ['manager', 'leader', 'director']) {
    const scope = { role, dept: 'multi', user_dept: 'qa', all_depts: false, depts: ['qa'] };
    const overview = current => blocksFor(role, ['departments.overview.read'], current).map(b => b[2]);
    expect(overview(scope)).toEqual(['/api/departments/overview']);
    expect(overview({ ...scope, denied: true })).toEqual([]);
    expect(overview({ ...scope, user_dept: null })).toEqual([]);
    expect(overview({ ...scope, role: 'owner', all_depts: true, depts: 'ALL' })).toEqual([]);
  }
});

it('cộng đúng số tiền lớn, giữ riêng số 0 và khoản thiếu số dư', () => {
  const rows = [
    { bucket: 'current', remain: '9007199254740993' }, { bucket: 'current', remain: 2 },
    { bucket: 'overdue', remain: 0 }, { bucket: 'overdue_30', remain: null },
  ];
  expect(chartGroups(CHARTS.arAging, rows).map(p => p.value)).toEqual(['9007199254740995', '0', null]);
  expect(fmtVND('9007199254740993')).toBe('9.007.199.254.740.993đ');
  expect(fmtVND(Number.MAX_SAFE_INTEGER + 1)).toBe('—');
});

it('xác định đúng kỳ qua năm và cuối tháng nhuận', () => {
  expect(salesPeriod('last', '2024-03-01')).toEqual({ from: '2024-02-01', to: '2024-02-29' });
  expect(salesPeriod('week', '2025-01-02')).toEqual({ from: '2024-12-27', to: '2025-01-02' });
});

it('chỉ mở danh sách đơn theo ngày khi được cấp quyền đọc đơn', async () => {
  const calls = mockFetch({
    '/api/sales/trend/orders': () => ({ body: okBody({ total: 1, rows: [{ id: 8, code: 'SO-8', amount: '500' }] }) }),
    '/api/sales/trend?': ({ url }) => {
      const { from, to } = Object.fromEntries(new URLSearchParams(url.split('?')[1]));
      return { body: okBody({ from, to, revenue: '500', netRevenue: '500', grossRevenue: '700', refundedRevenue: '200', orders: 1, days: [{ day: to, revenue: '500', orders: 1 }] }) };
    },
  });
  const { container, rerender } = render(<SalesTrend canReadOrders={false} />);
  await screen.findByRole('heading', { name: /Doanh thu ròng · 500đ/ });
  expect(screen.getByText('700đ')).toBeInTheDocument();
  expect(screen.getByText('200đ')).toBeInTheDocument();
  fireEvent.click(container.querySelector('.analytics-chart__point'));
  expect(screen.getByText('Bỏ chọn ngày')).toBeInTheDocument();
  expect(screen.queryByText('Xem đơn trong ngày')).toBeNull();
  expect(calls).toHaveBeenCalledTimes(1);
  rerender(<SalesTrend canReadOrders />);
  fireEvent.click(screen.getByText('Xem đơn trong ngày'));
  expect(await screen.findByText('SO-8')).toBeInTheDocument();
  expect(calls.mock.calls[1][0]).toMatch(/orders\?day=\d{4}-\d{2}-\d{2}&limit=50&offset=0$/);
  const selected = new URL(calls.mock.calls[0][0], location.href).searchParams.get('to');
  expect(new URL(calls.mock.calls[1][0], location.href).searchParams.get('day')).toBe(selected);
});

it('lọc từ biểu đồ và mở một lần đúng ID của thông báo', () => {
  const intent = { entity: 'orders', id: '21', consume: vi.fn() };
  const { container } = render(<RecordIntent.Provider value={intent}>
    <DataTable entity="orders" detailTitle="Xem đơn" breakdown={{ key: 'status', title: 'Tình trạng' }}
      columns={[{ key: 'code', head: 'Mã' }, { key: 'status', head: 'Trạng thái' }]}
      rows={[{ id: 20, code: 'SO-20', status: 'paid' }, { id: 21, code: 'SO-21', status: 'pending' }]} />
  </RecordIntent.Provider>);
  expect(screen.getByRole('dialog')).toHaveTextContent('SO-21');
  expect(intent.consume).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  const point = container.querySelector('.analytics-chart__point[aria-label^="Đã thanh toán"]');
  fireEvent.click(point);
  expect(screen.queryByText('SO-21')).toBeNull();
  fireEvent.click(point);
  expect(screen.getByText('SO-21')).toBeInTheDocument();
});

it('chỉ tải nguồn liên quan, không giữ dữ liệu khi mất quyền', async () => {
  const previous = { sales: [1], hr: [2], synced: { sales: 10, hr: 12 } };
  const hr = vi.fn(), sales = vi.fn().mockRejectedValue({ status: 403 });
  const next = await readSections({ sales, hr }, previous, new Set(['order.updated']), { sales: ['order'], hr: ['hr'] });
  expect(hr).not.toHaveBeenCalled();
  expect(next.hr).toEqual([2]);
  expect(next.sales).toBeUndefined();
  expect(next.synced.sales).toBeUndefined();
  expect(next.retained).toEqual([]);
});

it('đợi Retry-After khi giữ dữ liệu cũ và không lặp tải ngay sau lỗi một phần', async () => {
  vi.useFakeTimers();
  const loader = vi.fn().mockResolvedValue({ errors: [], retained: [] })
    .mockResolvedValueOnce({ errors: [], retained: [] })
    .mockResolvedValueOnce({ errors: [{ status: 429, retryAfter: 5 }], retained: ['kpi'] });
  const { result, unmount } = renderHook(() => useQuery(loader, [], { pollMs: 1000 }));
  const tick = ms => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await tick(0);
    const updated = result.current.lastUpdated;
    await tick(1000);
    expect(result.current.stale).toBe(true);
    expect(result.current.lastUpdated).toBe(updated);
    await act(async () => { await result.current.reload(); });
    await tick(4999);
    expect(loader).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(loader).toHaveBeenCalledTimes(3);
    expect(result.current.stale).toBe(false);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it('mở KPI phải thu quá hạn chỉ với công nợ phù hợp đã tải', async () => {
  mockFetch({
    '/api/finance/kpis': () => ({ body: okBody({ ar_overdue: '500' }) }),
    '/api/debts': () => ({ body: okBody([
      { id: 811, type: 'receivable', bucket: 'overdue', remain: '500' },
      { id: 812, type: 'payable', bucket: 'overdue', remain: '300' },
      { id: 813, type: 'receivable', bucket: 'current', remain: '400' },
    ]) }),
  });
  render(<RoleDashboard user={{ role: 'cfo' }} permissions={['finance.read']} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Xem bản ghi · Phải thu quá hạn' }));
  const detail = screen.getByRole('dialog');
  expect(detail).toHaveTextContent('811');
  expect(detail).not.toHaveTextContent('812');
  expect(detail).not.toHaveTextContent('813');
});

it('giữ biểu đồ khi một bản ghi doanh thu thiếu ngày', async () => {
  mockFetch({
    '/api/sales/trend?': ({ url }) => {
      const { from, to } = Object.fromEntries(new URLSearchParams(url.split('?')[1]));
      return { body: okBody({ from, to, revenue: 500, orders: 1, days: [
        null, { orders: 0 }, { day: to, revenue: 500, orders: 1 },
      ] }) };
    },
  });
  render(<SalesTrend canReadOrders={false} />);
  expect(await screen.findByText(/thiếu ngày hợp lệ/)).toBeInTheDocument();
  expect(screen.getByText('Số đơn · 1')).toBeInTheDocument();
});
