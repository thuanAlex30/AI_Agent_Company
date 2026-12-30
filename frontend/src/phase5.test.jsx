import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { canSeeTab, defaultTabFor, resolveTab } from './App.jsx';
import { fmtVND } from './api.js';
import { StatusBadge, ConfirmDialog } from './components/ui.jsx';
import CeoTab from './tabs/CeoTab.jsx';
import ApprovalsTab from './tabs/ApprovalsTab.jsx';
import SalesTab from './tabs/SalesTab.jsx';
import FinanceTab from './tabs/FinanceTab.jsx';
import { SearchContext } from './hooks/useSearch.js';
import { createUnconfirmedRequests } from './hooks/useUnconfirmedRequest.js';
import { RefreshContext } from './hooks/useApi.js';
import { mockFetch, okBody, errBody } from './test/mockFetch.js';

const noop = () => {};

it('blocks a stale expense confirmation after another operator posts a payment', async () => {
  let paid = 0;
  const calls = mockFetch({
    '/api/debts': () => ({body:okBody([])}),
    '/api/transactions': () => ({body:okBody([])}),
    '/api/unallocated-payments': () => ({body:okBody([])}),
    '/api/finance/kpis': () => ({body:okBody({})}),
    '/api/expenses': () => ({body:okBody([{id:21,code:'EXP21',amount:300,paid,status:'open'}])}),
  });
  const page = revision => <RefreshContext.Provider value={revision}>
    <FinanceTab toast={noop} permissions={['payments.write','finance.read']} />
  </RefreshContext.Provider>;
  const view = render(page(0));
  await userEvent.selectOptions(await screen.findByLabelText('Loại thanh toán'),'expense');
  await userEvent.selectOptions(screen.getByLabelText(/Khoản chi/),'21');
  await userEvent.type(screen.getByRole('spinbutton',{name:'Số tiền (VND)'}),'200');
  await userEvent.click(screen.getByRole('button',{name:'Ghi khoản thanh toán'}));
  const confirm = screen.getByRole('button',{name:'Ghi thanh toán'});
  expect(confirm).toBeEnabled();
  paid = 250;
  view.rerender(page({background:true,events:new Set(['payment.created'])}));
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent(/dữ liệu đã thay đổi/));
  expect(confirm).toBeDisabled();
  await userEvent.click(confirm);
  expect(calls.mock.calls.filter(([,init])=>init.method==='POST')).toHaveLength(0);
});

it('recovers expense payment after reload without converting it into a debt', async () => {
  const calls = [], id = '9007199254740993';
  mockFetch({
    '/api/debts': () => ({body:okBody([])}),
    '/api/transactions': () => ({body:okBody([])}),
    '/api/unallocated-payments': () => ({body:okBody([])}),
    '/api/finance/kpis': () => ({body:okBody({})}),
    '/api/expenses': () => ({body:okBody(calls.length ? [] : [{id,code:'EXP1',amount:300,paid:100,status:'open'}])}),
    '/api/payments': ({init}) => {
      calls.push({key:init.headers['Idempotency-Key'],body:JSON.parse(init.body)});
      return calls.length === 1 ? {status:503,body:errBody('COMMIT_UNKNOWN','unknown')} : {body:okBody({id:7,deduped:true})};
    },
  });
  const mount = () => {
    const store = createUnconfirmedRequests();
    store.bind({id:7,role:'finance'},'expense-fixture');
    return render(<FinanceTab toast={noop} permissions={['payments.write','finance.read']} unconfirmedRequests={store} />);
  };
  const first = mount();
  await userEvent.selectOptions(await screen.findByLabelText('Loại thanh toán'), 'expense');
  await userEvent.selectOptions(screen.getByLabelText(/Khoản chi/), id);
  await userEvent.type(screen.getByRole('spinbutton',{name:'Số tiền (VND)'}),'200');
  await userEvent.click(screen.getByRole('button',{name:'Ghi khoản thanh toán'}));
  await userEvent.click(screen.getByRole('button',{name:'Ghi thanh toán'}));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls[0].body).toEqual({expense_id:id,amount:'200',method:'cash'});
  expect(calls[0].key).toBeTruthy();
  first.unmount();
  mount();
  await userEvent.click(await screen.findByRole('button',{name:'Xem lại khoản thanh toán đang chờ'}));
  expect(screen.getByRole('dialog')).toHaveTextContent('Chi phí #' + id);
  expect(calls).toHaveLength(1);
  await userEvent.click(screen.getByRole('button',{name:'Gửi lại cùng mã giao dịch'}));
  await waitFor(() => expect(calls).toEqual([calls[0],calls[0]]));
  expect(sessionStorage.getItem('bizops.pending.v1')).toBeNull();
});

describe('[U1] tab visibility theo quyen DOC (.some)', () => {
  it('warehouse co orders.read thay Ops, khong can stock.write', () => {
    expect(canSeeTab(['orders.read'], 'warehouse', ['orders.read'])).toBe(true);
    expect(canSeeTab(['orders.read'], 'warehouse', ['stock.write', 'shipments.write'])).toBe(false);
  });
  it('cfo chi co approvals.read thay tab Phe duyet rieng, khong can audit.read/risks.write', () => {
    expect(canSeeTab(['approvals.read'], 'cfo', ['approvals.read'])).toBe(true);
  });
  it('defaultTabFor uu tien module chinh cua role (RBAC-07)', () => {
    // Warehouse co quyen kho -> vao tab Ops/Kho, KHONG roi vao Sales.
    expect(defaultTabFor(['products.read'], 'warehouse')).toBe('ops');
    // Sales -> module Sales.
    expect(defaultTabFor(['orders.read'], 'sales')).toBe('sales');
    // Khong co quyen gi -> dashboard theo vai (khong fallback CEO).
    expect(defaultTabFor([], 'warehouse')).toBe('role');
  });
  it('resolveTab: tab null (lan dang nhap dau) phai chon module, khong giu null (hoi quy)', () => {
    // Truoc day: tab null => `find(...) || {}` cho need = undefined => canSeeTab
    // luon true => giu null => ERP hien "Khong co quyen truy cap" du co quyen.
    expect(resolveTab(null, ['orders.read'], 'sales')).toBe('sales');
    expect(resolveTab(null, ['cskh.tickets.read'], 'cskh')).toBe('cskh');
    // Van giu tab dang mo khi con quyen.
    expect(resolveTab('finance', ['finance.read'], 'cfo')).toBe('finance');
    // Mat quyen cua tab dang mo -> chuyen ve module nha.
    expect(resolveTab('finance', ['orders.read'], 'sales')).toBe('sales');
    // Khong co quyen nao -> null de App hien 403.
    expect(resolveTab(null, [], 'owner')).toBeNull();
    expect(resolveTab('ceo', [], 'owner')).toBeNull();
  });
});

describe('[U5-text] tien va nhan trang thai', () => {
  it('fmtVND dung ky hieu đ', () => {
    expect(fmtVND(1500000)).toContain('đ');
    expect(fmtVND(1500000)).not.toMatch(/\dd$/);
  });
  it('StatusBadge tieng Viet co dau cho enum nghiep vu', () => {
    const { container } = render(<StatusBadge value="overdue" />);
    expect(container.textContent).toContain('Quá hạn');
    const r2 = render(<StatusBadge value="unpaid" />);
    expect(r2.container.textContent).toContain('Chưa thanh toán');
  });
});

describe('[U5] ConfirmDialog a11y', () => {
  it('danger -> focus nut Huy, Esc bi khoa khi busy, tra focus khi dong', async () => {
    const trigger = document.createElement('button');
    trigger.id = 'trigger-x'; document.body.appendChild(trigger); trigger.focus();
    let cancelled = 0;
    const { rerender } = render(
      <ConfirmDialog open title="Hủy đơn?" body="Nội dung" danger busy={false} onCancel={() => { cancelled++; }} onConfirm={noop} onClose={() => {}} />,
    );
    await waitFor(() => expect(document.activeElement.textContent).toContain('Hủy'));
    rerender(<ConfirmDialog open title="Hủy đơn?" body="Nội dung" danger busy onCancel={() => { cancelled++; }} onConfirm={noop} onClose={() => {}} />);
    await userEvent.keyboard('{Escape}');
    expect(cancelled).toBe(0);
    rerender(<ConfirmDialog open={false} title="Hủy đơn?" body="Nội dung" danger busy={false} onCancel={() => { cancelled++; }} onConfirm={noop} onClose={() => {}} />);
    await waitFor(() => expect(document.activeElement.id).toBe('trigger-x'));
  });
});

describe('[U1] CEO dashboard allSettled: 403 mot khoi khong lam sap ca tab', () => {
  it('an khoi finance khi 403 nhung van hien doanh thu', async () => {
    mockFetch({
      '/api/sales/kpi': () => ({ body: okBody({ revenue30d: 1500000, orders30d: 3, win_rate: 50 }) }),
      '/api/finance/kpis': () => ({ status: 403, body: errBody('FORBIDDEN', 'khong quyen') }),
      '/api/approvals': () => ({ status: 403, body: errBody('FORBIDDEN', 'khong quyen') }),
      '/api/ops/alerts': () => ({ body: okBody([]) }),
    });
    render(<CeoTab toast={noop} />);
    expect(await screen.findByText(/1\.500\.000đ/)).toBeInTheDocument();
    expect(screen.queryByText('Công nợ phải thu (AR)')).toBeNull();
  });
});

describe('[U2] Phe duyet: ma chung tu + tien + nguoi de xuat + ly do', () => {
  it('giữ phiên bản đã xem và chặn quyết định lại khi hợp đồng đã thay đổi', async () => {
    const toast = vi.fn();
    const calls = mockFetch({
      '/api/approvals?status=pending&summary=1': () => ({ body: okBody({
        items: [{ id: 13, ref_type: 'contract', ref_id: 5, ref_code: 'HD-5', status: 'pending', contract_revision: 3 }],
        totals: { pending: '1', history: '0', pending_amount: '0' },
      }) }),
      '/api/approvals/13/decide': () => ({ status: 409, body: errBody('CONFLICT', 'Đã thay thế') }),
    });
    render(<ApprovalsTab toast={toast} canDecide />);
    await userEvent.click(await screen.findByRole('button', { name: 'Duyệt' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Phiên bản hợp đồng');
    await userEvent.click(screen.getByRole('button', { name: 'Xác nhận duyệt' }));
    expect(await screen.findByText(/Chứng từ đã thay đổi/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Xác nhận duyệt' })).toBeDisabled();
    const decisions = calls.mock.calls.filter(([, init]) => init.method === 'POST');
    expect(decisions).toHaveLength(1);
    expect(JSON.parse(decisions[0][1].body)).toMatchObject({ contract_revision: 3, decision: 'approved' });
    expect(toast).not.toHaveBeenCalled();
  });

  it('searches beyond the first approval page and exposes decided history', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, ref_code: `DH-${i + 1}`, status: 'pending' }));
    const history = [{ id: 26, ref_code: 'Đã duyệt 26', status: 'approved' }];
    const totals = { pending: '25', history: '1', pending_amount: '0' };
    const requests = mockFetch({
      '/api/approvals?status=pending&summary=1&limit=100&offset=0': () => ({ body: okBody({ items: rows, totals }) }),
      '/api/approvals?status=history&summary=1&limit=100&offset=0': () => ({ body: okBody({ items: history, totals }) }),
    });
    const renderTab = (value) => <SearchContext.Provider value={value}><ApprovalsTab toast={noop} /></SearchContext.Provider>;
    const { rerender } = render(renderTab(''));
    expect(await screen.findByText('DH-1')).toBeInTheDocument();
    expect(screen.queryByText('DH-25')).not.toBeInTheDocument();
    rerender(renderTab('DH-25'));
    expect(await screen.findByText('DH-25')).toBeInTheDocument();
    rerender(renderTab(''));
    await userEvent.click(screen.getByRole('tab', { name: /Đã xử lý/ }));
    expect(await screen.findByText('Đã duyệt 26')).toBeInTheDocument();
    expect(screen.queryByText('DH-1')).not.toBeInTheDocument();
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it('hien ref_code/ref_amount/requester va gui decision_note', async () => {
    const fetchFn = mockFetch({
      '/api/approvals?status=pending&summary=1': () => ({ body: okBody({
        items: [{ id: 9, ref_type: 'order', ref_id: 42, ref_code: 'DH-001', ref_amount: 75000000, requester_username: 'lan', level: 'manager', status: 'pending', created_at: '2026-12-01 09:00:00', note: 'Don lon' }],
        totals: { pending: '1', history: '0', pending_amount: '75000000' },
      }) }),
      '/api/approvals/9/decide': () => ({ body: okBody({ id: 9, status: 'approved' }) }),
    });
    render(<ApprovalsTab toast={noop} canDecide />);
    expect(await screen.findByText('DH-001')).toBeInTheDocument();
    expect(screen.getAllByText('75.000.000đ')).toHaveLength(2);
    expect(screen.getByText(/lan/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }));
    const reason = await screen.findByLabelText(/Lý do/i);
    await userEvent.type(reason, 'Hop le');
    await userEvent.click(screen.getByRole('button', { name: 'Xác nhận duyệt' }));
    await waitFor(() => expect(fetchFn.mock.calls.some(([, i]) => String(i?.method || '').toUpperCase() === 'POST')).toBe(true));
    const post = fetchFn.mock.calls.find(([, i]) => String(i?.method || '').toUpperCase() === 'POST');
    expect(JSON.parse(post[1].body)).toMatchObject({ decision: 'approved', decision_note: 'Hop le' });
  });
});

describe('[U3] Sales: combobox KH/SP, nhieu dong, khong nhap ma don, nut Huy/Hoan theo trang thai', () => {
  it('gui items nhieu dong + khong co o ma don', async () => {
    const fetchFn = mockFetch({
      '/api/leads': () => ({ body: okBody([]) }),
      '/api/customers': () => ({ body: okBody([{ id: 5, code: 'KH001', name: 'An Nguyen', phone: '0912' }]) }),
      '/api/products': () => ({ body: okBody([{ sku: 'CF-SUA-01', name: 'Ca phe sua' }, { sku: 'BANH-01', name: 'Banh mi' }]) }),
      '/api/orders': ({ method }) => method === 'POST' ? { body: okBody({ id: 1, code: 'DH-SERVER-1' }) } : { body: okBody([]) },
    });
    render(<SalesTab toast={noop} />);
    expect(await screen.findByText('Chưa có đơn hàng')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Mã đơn/)).toBeNull();
    // chon khach bang tim kiem
    const custInput = screen.getByLabelText('Khách hàng');
    await userEvent.type(custInput, 'An Nguyen');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    // them dong thu hai
    await userEvent.click(screen.getByRole('button', { name: /Thêm dòng/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Tạo đơn' }));
    // xac nhan dialog
    await userEvent.click(await screen.findByRole('button', { name: 'Xác nhận tạo đơn' }));
    await waitFor(() => expect(fetchFn.mock.calls.some(([, i]) => String(i?.method || '').toUpperCase() === 'POST' && String(i.body || '').includes('items'))).toBe(true));
    const post = fetchFn.mock.calls.find(([, i]) => String(i?.method || '').toUpperCase() === 'POST' && String(i.body || '').includes('items'));
    const body = JSON.parse(post[1].body);
    expect(body.code).toBeUndefined();
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThanOrEqual(2);
    expect(body.customer_id).toBe(5);
  });

  it('replays an uncertain refund with the same key and exact order ID after remount', async () => {
    const id = '9007199254740993';
    const path = '/api/orders/' + id + '/refund';
    let posts = 0;
    const calls = mockFetch({
      '/api/leads': () => ({ body: okBody([]) }),
      '/api/customers': () => ({ body: okBody([]) }),
      '/api/products': () => ({ body: okBody([]) }),
      '/api/orders': () => ({ body: okBody([{ id, code: 'DH-R', amount: 100000, fulfillment_status: 'in_progress', payment_status: posts ? 'refunded' : 'paid' }]) }),
      [path]: () => ++posts === 1 ? { status: 503, body: errBody('COMMIT_UNKNOWN', 'unconfirmed') } : { body: okBody({ id, deduped: true }) },
    });
    const store = createUnconfirmedRequests();
    const first = render(<SalesTab toast={noop} unconfirmedRequests={store} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Hoàn' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Hoàn đơn' }));
    await waitFor(() => expect(store.get('refund')?.sending).toBe(false));
    first.unmount();
    render(<SalesTab toast={noop} unconfirmedRequests={store} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Xem lại yêu cầu hoàn' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Gửi lại cùng mã hoàn' }));
    await waitFor(() => expect(store.get('refund')).toBeNull());
    const keys = calls.mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, init]) => init.headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('nut Huy tat khi da co thanh toan / Hoan tat khi chua tra', async () => {
    mockFetch({
      '/api/leads': () => ({ body: okBody([]) }),
      '/api/customers': () => ({ body: okBody([]) }),
      '/api/products': () => ({ body: okBody([]) }),
      '/api/orders': () => ({ body: okBody([{ id: 1, code: 'DH1', amount: 100000, fulfillment_status: 'in_progress', payment_status: 'paid', status: 'paid' }]) }),
    });
    render(<SalesTab toast={noop} />);
    expect(await screen.findByText('DH1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Hoàn' })).toBeEnabled();
  });
});

describe('[U4] Finance: idempotency theo dialog, cong no phai tra, tien cho phan bo', () => {
  it('retry cung thao tac dung lai Idempotency-Key', async () => {
    let posts = 0;
    const fetchFn = mockFetch({
      '/api/debts': () => ({ body: okBody([{ id: 3, type: 'receivable', order_id: 1, amount: 100000, paid: 0, due_date: '2026-12-20', status: 'open' }, { id: 4, type: 'payable', amount: 50000, paid: 0, status: 'open' }]) }),
      '/api/transactions': () => ({ body: okBody([]) }),
      '/api/unallocated-payments': () => ({ body: okBody([{ id: 8, bank_ref: 'BR-HELD', amount: 20000, status: 'held' }]) }),
      '/api/payments': () => { posts++; return posts === 1 ? { status: 500, body: errBody('INTERNAL', 'loi tam') } : { body: okBody({ id: 99 }) }; },
    });
    const unconfirmedRequests = createUnconfirmedRequests();
    const first = render(<FinanceTab toast={noop} unconfirmedRequests={unconfirmedRequests} />);
    expect(await screen.findByText(/Công nợ phải trả/)).toBeInTheDocument();
    expect((await screen.findAllByText(/BR-HELD/)).length).toBeGreaterThan(0);
    await userEvent.type(screen.getByLabelText(/Mã khoản nợ/), '3');
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Số tiền (VND)' }), '50000');
    await userEvent.click(screen.getByRole('button', { name: 'Ghi khoản thanh toán' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Ghi thanh toán' }));
    await waitFor(() => expect(unconfirmedRequests.get('payment')?.sending).toBe(false));
    first.unmount();
    render(<FinanceTab toast={noop} unconfirmedRequests={unconfirmedRequests} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Xem lại khoản thanh toán đang chờ' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Gửi lại cùng mã giao dịch' }));
    await waitFor(() => expect(posts).toBe(2));
    const keys = fetchFn.mock.calls.filter(([u]) => String(u).includes('/api/payments')).map(([, i]) => i.headers['Idempotency-Key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    const bodies = fetchFn.mock.calls.filter(([url]) => String(url).includes('/api/payments')).map(([, init]) => init.body);
    expect(bodies[1]).toBe(bodies[0]);
  });
});
