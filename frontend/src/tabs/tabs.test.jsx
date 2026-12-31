import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OpsTab from './OpsTab.jsx';
import { createUnconfirmedRequests } from '../hooks/useUnconfirmedRequest.js';
import ProductTab from './ProductTab.jsx';
import CeoTab from './CeoTab.jsx';
import HrTab from './HrTab.jsx';
import CskhTab from './CskhTab.jsx';
import AiControlTower from './AiControlTower.jsx';
import { mockFetch, okBody } from '../test/mockFetch.js';

const noop = () => {};

it('keeps purchase lines after validation and submits ordered quantities', async () => {
  const posted = [];
  mockFetch({
    '/api/products': () => ({body:okBody([{sku:'C1',name:'Coffee'}])}),
    '/api/purchase-orders': ({method,init}) => {
      if (method !== 'POST') return {body:okBody([])};
      posted.push(JSON.parse(init.body));
      if (posted.length === 1) return {status:400,body:{ok:false,error:{code:'VALIDATION',message:'Invalid'}}};
      return {body:okBody({id:1})};
    },
  });
  render(<OpsTab toast={noop} permissions={['products.read','purchase_orders.read','po.write']} />);
  await userEvent.type(await screen.findByLabelText(/Mã đơn mua/), 'PO1');
  const amount = screen.getByLabelText(/Giá trị \(VND\)/);
  const create = screen.getByRole('button',{name:'Tạo đơn mua'});
  fireEvent.change(amount, {target:{value:'300.00000000000001'}});
  expect(create).toBeDisabled();
  await userEvent.clear(amount);
  await userEvent.type(amount, '300');
  await userEvent.click(create);
  await userEvent.click(await screen.findByRole('button',{name:'Thêm sản phẩm'}));
  await userEvent.selectOptions(screen.getByLabelText('Sản phẩm 1'), 'C1');
  const quantity = () => screen.getByLabelText('Số lượng đặt 1');
  const send = () => userEvent.click(screen.getByRole('button',{name:'Xác nhận tạo đơn mua'}));
  fireEvent.change(quantity(), {target:{value:'3'}});
  await send();
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(quantity().value).toBe('3');
  fireEvent.change(quantity(), {target:{value:'2'}});
  await send();
  await waitFor(() => expect(posted[1]).toEqual({code:'PO1',amount:300,items:[{sku:'C1',qty:2}]}));
});

it('blocks another AI run after unknown outcome until history is reviewed', async () => {
  let posts = 0;
  mockFetch({
    '/api/ai/control-tower': () => ({body:okBody({agents:[],tasks:{},actions:{},fallback:[],health:{}})}),
    '/api/ai/orchestrate/run': () => {
      posts++;
      return {body:okBody({claimed:1,results:[{status:'unknown'}]})};
    },
  });
  render(<AiControlTower toast={noop} permissions={['ai.orchestrate']} />);
  const run = await screen.findByRole('button',{name:'Chạy 1 vòng'});
  await userEvent.click(run);
  await userEvent.click(screen.getByRole('button',{name:'Xác nhận'}));
  const reviewed = await screen.findByRole('button',{name:'Đã kiểm tra lịch sử'});
  expect(run).toBeDisabled();
  await userEvent.click(await screen.findByRole('button',{name:'Tải lại'}));
  await waitFor(() => expect(reviewed).toBeEnabled());
  await userEvent.click(reviewed);
  expect(run).toBeEnabled();
  expect(posts).toBe(1);
});

it('restores only the original actor and never replays without confirmation', () => {
  const actor = { id: 7, role: 'sales' };
  const first = createUnconfirmedRequests();
  first.bind(actor, 'session1');
  const items = [{sku:'A',qty:2}];
  first.set('order', { sending:true, payload:{ idem:'order-4321', custId:3, custLabel:'private name', items } });
  first.set('payment', { sending:true, payload:{idem:'payment-123', debtId:'12', amt:'100', method:'cash'} });
  first.set('refund', { sending:true, payload:{idem:'refund-123',id:'9007199254740993'} });
  first.set('po-receipt', { sending:true, payload:{idem:'receipt-123',id:9,items} });
  expect(sessionStorage.getItem('bizops.pending.v1')).not.toContain('private name');
  const second = createUnconfirmedRequests();
  second.bind(actor, 'session1');
  expect(second.get('order')).toMatchObject({ sending:false, payload:{ idem:'order-4321', items } });
  expect(second.get('payment').payload.amt).toBe('100');
  expect(second.get('refund').payload.id).toBe('9007199254740993');
  expect(second.get('po-receipt').payload.items).toEqual(items);
  second.bind({ ...actor, id:8 }, 'session1');
  expect(second.get('order')).toBeNull();
  expect(sessionStorage.getItem('bizops.pending.v1')).toBeNull();
});

it('bounds a partial receipt by remaining quantity and sends the selected SKU', async () => {
  const requests = [];
  mockFetch({
    '/api/products': () => ({ body:okBody([{sku:'CF1',name:'Coffee'},{sku:'CF2',name:'Milk'}]) }),
    '/api/purchase-orders': () => ({ body:okBody([{id:9,code:'PO9',amount:300,status:'approved',items:[{sku:'CF1',qty:5,received_qty:3}]}]) }),
    '/api/purchase-orders/9/receive': ({ init }) => {
      requests.push(init);
      return { body:okBody({partial:true,status:'approved'}) };
    },
  });
  render(<OpsTab toast={noop} permissions={['products.read','purchase_orders.read','po.write']} />);
  await userEvent.click(await screen.findByRole('button',{name:'Nhập hàng'}));
  await userEvent.selectOptions(screen.getByLabelText('Sản phẩm 1'), 'CF1');
  const input = screen.getByLabelText('Số lượng nhận 1');
  const button = screen.getByRole('button',{name:'Xác nhận nhập hàng'});
  fireEvent.change(input,{target:{value:'3'}});
  expect(button).toBeDisabled();
  fireEvent.change(input,{target:{value:'1'}});
  await userEvent.click(button);
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(JSON.parse(requests[0].body)).toEqual({items:[{sku:'CF1',qty:1}]});
});

describe('Tab: loading / error / empty / CRUD', () => {
  it('hiển thị lương dự kiến theo trường được cấp quyền và xóa kết quả khi đổi tháng', async () => {
    mockFetch({
      '/api/employees': () => ({ body: okBody([]) }),
      '/api/hr/payroll-preview': () => ({ body: okBody([
        { employee_code: 'NV1', present_days: 2, payroll_preview: 99 },
        { employee_code: 'NV2', present_days: 3 },
      ]) }),
    });
    render(<HrTab toast={noop} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Xem' }));
    expect(await screen.findByText('99đ')).toBeInTheDocument();
    expect(screen.getByText('NV2').closest('tr')).toHaveTextContent('—');
    fireEvent.change(screen.getByLabelText(/Tháng/), { target: { value: '2026-10' } });
    expect(screen.queryByText('99đ')).toBeNull();
  });
  it('chỉ hiện nhiệm vụ đúng tác nhân trong ngăn chi tiết', async () => {
    mockFetch({
      '/api/ai/control-tower': () => ({ body: okBody({
        agents: [{ key: 'ops', name: 'Điều phối kho', status: 'online' }],
        tasks: { recent: [{ id: 1, assignee_agent: 'ops', objective: 'Đếm tồn' }, { id: 2, assignee_agent: 'hr', objective: 'Duyệt phép' }] },
      }) }),
    });
    render(<AiControlTower toast={noop} />);
    await userEvent.click(await screen.findByRole('tab', { name: /Agents/ }));
    await userEvent.click(screen.getByRole('button', { name: /Điều phối kho/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Đếm tồn');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Duyệt phép');
  });
  it('chat giữ văn bản HTML ở dạng chữ và chỉ cho gửi khi có quyền', async () => {
    mockFetch({
      '/api/cskh/tickets': () => ({ body: okBody([]) }),
      '/api/cskh/csat': () => ({ body: okBody({ count: 0 }) }),
      '/api/cskh/chat': () => ({ body: okBody({ reply: '**Đã nhận** <img src=x> `abc`' }) }),
    });
    const { rerender } = render(<CskhTab toast={noop} permissions={['chat.write']} />);
    await userEvent.type(await screen.findByLabelText('Tin nhắn chat CSKH'), 'Xin chào{Enter}');
    expect((await screen.findByText('Đã nhận')).tagName).toBe('STRONG');
    expect(screen.getByRole('log').querySelector('img')).toBeNull();
    expect(screen.getByText('abc').tagName).toBe('CODE');
    rerender(<CskhTab toast={noop} permissions={[]} />);
    expect(screen.queryByLabelText('Tin nhắn chat CSKH')).toBeNull();
  });
  it('ProductTab: loi 403 -> hien ErrorState "Khong co quyen" + nut thu lai, KHONG hien bang rong', async () => {
    mockFetch({
      '/api/product-features': () => ({ status: 403, body: { ok: false, error: { code: 'FORBIDDEN', message: 'khong du quyen' } } }),
    });
    render(<ProductTab toast={noop} />);
    expect(await screen.findByText('Không có quyền truy cập')).toBeInTheDocument();
    // Header + ErrorState moi cai co 1 nut thu lai -> it nhat 1
    expect(screen.getAllByRole('button', { name: 'Thử lại' }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Chưa có tính năng')).toBeNull();
  });

  it('ProductTab: rong -> EmptyState; tao feature -> POST dung body va reload', async () => {
    let created = false;
    const fetchFn = mockFetch({
      '/api/product-features': ({ method, init }) => {
        if (method === 'POST') { created = true; return { body: okBody({ id: 7 }) }; }
        return { body: okBody(created ? [{ id: 7, title: 'Bang gia moi', stage: 'idea' }] : []) };
      },
    });
    render(<ProductTab toast={noop} />);
    expect(await screen.findByText('Chưa có tính năng')).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('tên tính năng'), 'Bang gia moi');
    await userEvent.click(screen.getByRole('button', { name: 'Tạo' }));
    await waitFor(() => expect(screen.getByText('Bang gia moi')).toBeInTheDocument());
    const post = fetchFn.mock.calls.find(([, init]) => String(init.method).toUpperCase() === 'POST');
    expect(JSON.parse(post[1].body)).toEqual({ title: 'Bang gia moi' });
  });

  it('ProductTab: form validation chan title rong (khong goi API)', async () => {
    const fetchFn = mockFetch({ '/api/product-features': () => ({ body: okBody([]) }) });
    render(<ProductTab toast={noop} />);
    await screen.findByText('Chưa có tính năng');
    await userEvent.click(screen.getByRole('button', { name: 'Tạo' }));
    expect(fetchFn.mock.calls.filter(([, i]) => String(i.method).toUpperCase() === 'POST').length).toBe(0);
  });

  it('CeoTab: hien KPI + phe duyet cho + canh bao ton thap tu API that', async () => {
    mockFetch({
      '/api/sales/kpi': () => ({ body: okBody({ revenue30d: 1500000, orders30d: 12, win_rate: 40 }) }),
      '/api/finance/kpis': () => ({ body: okBody({ ar: 500000, dso: 9 }) }),
      '/api/approvals': () => ({ body: okBody([{ id: 1, ref_type: 'po', ref_id: 'PO-1', level: 1, status: 'pending' }, { id: 2, ref_type: 'po', ref_id: 'PO-2', level: 1, status: 'approved' }]) }),
      '/api/ops/alerts': () => ({ body: okBody([{ sku: 'CF-SUA-01', stock: 2, name: 'Ca phe sua' }]) }),
    });
    render(<CeoTab toast={noop} />);
    expect(await screen.findByText('1.500.000đ')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByText('500.000đ')).toBeInTheDocument();
    expect(screen.getByText('9 ngày')).toBeInTheDocument();
    // Chi phe duyet pending, da duyet khong hien trong bang pending
    expect(screen.getByText('PO-1')).toBeInTheDocument();
    expect(screen.queryByText('PO-2')).toBeNull();
    expect(screen.getByText('CF-SUA-01')).toBeInTheDocument();
  });

  it('CeoTab [U1]: 1 API loi 500 -> hien canh bao khoi do nhung khoi khac van hien (allSettled, khong fake so 0)', async () => {
    mockFetch({
      '/api/sales/kpi': () => ({ body: okBody({ revenue30d: 9 }) }),
      '/api/finance/kpis': () => ({ status: 500, body: { ok: false, error: { code: 'INTERNAL', message: 'db down' } } }),
      '/api/approvals': () => ({ body: okBody([]) }),
      '/api/ops/alerts': () => ({ body: okBody([]) }),
    });
    render(<CeoTab toast={noop} />);
    expect(await screen.findByText('9đ')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Hệ thống gặp lỗi');
    expect(screen.queryByText('Công nợ phải thu (AR)')).toBeNull();
  });

  it('HrTab: danh sach nhan vien rong -> EmptyState (khong crash)', async () => {
    mockFetch({ '/api/employees': () => ({ body: okBody([]) }) });
    render(<HrTab toast={noop} />);
    await waitFor(() => expect(screen.queryByText('Đang tải dữ liệu…')).toBeNull());
    // Header cua tab render (khong crash khi danh sach rong)
    expect(screen.getAllByText('Nhân sự').length).toBeGreaterThan(0);
  });
});

it('replays the original receipt after COMMIT_UNKNOWN and tab remount', async () => {
  const requests = [];
  const store = createUnconfirmedRequests();
  mockFetch({
    '/api/products': () => ({ body: okBody([{ sku: 'CF1', name: 'Cà phê' }]) }),
    '/api/purchase-orders': () => ({ body: okBody([
      { id: 12, code: 'P12', amount: 120000, status: requests.length ? 'received' : 'approved' },
    ]) }),
    '/api/purchase-orders/12/receive': ({ init }) => {
      requests.push(init);
      if (requests.length === 1) return { status: 503, body: { ok: false, error: { code: 'COMMIT_UNKNOWN' } } };
      return { body: okBody({ id: 12, status: 'received', deduped: true }) };
    },
  });
  const tab = <OpsTab toast={noop} permissions={['products.read', 'purchase_orders.read', 'po.write']} unconfirmedRequests={store} />;
  const first = render(tab);
  await userEvent.click(await screen.findByRole('button', { name: 'Nhập hàng' }));
  await userEvent.selectOptions(screen.getByLabelText('Sản phẩm 1'), 'CF1');
  fireEvent.change(screen.getByLabelText('Số lượng nhận 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByRole('button', { name: 'Xác nhận nhập hàng' }));
  await screen.findByRole('button', { name: 'Gửi lại phiếu cũ' });
  first.unmount();
  render(tab);
  await userEvent.click(await screen.findByRole('button', { name: 'Xem lại phiếu nhập' }));
  await userEvent.click(screen.getByRole('button', { name: 'Gửi lại phiếu cũ' }));
  await waitFor(() => expect(store.get('po-receipt')).toBeNull());
  expect(requests).toHaveLength(2);
  expect(requests[0].headers['Idempotency-Key']).toBeTruthy();
  expect(requests[1].headers['Idempotency-Key']).toBe(requests[0].headers['Idempotency-Key']);
  expect(requests[1].body).toBe(requests[0].body);
});

it('nhận đơn mua đã duyệt bằng SKU và số lượng thực nhận, ngăn nhập trùng', async () => {
  const requests = [];
  mockFetch({
    '/api/products': () => ({ body: okBody([{ sku: 'CF1', name: 'Cà phê' }, { sku: 'T1', name: 'Trà' }]) }),
    '/api/shipments': () => ({ body: okBody([]) }),
    '/api/purchase-orders': () => ({ body: okBody([
      { id: 12, code: 'P12', amount: 120000, status: requests.length ? 'received' : 'approved' },
      { id: 15, code: 'P15', amount: 160000, status: 'draft' },
    ]) }),
    '/api/purchase-orders/12/receive': ({ init }) => {
      requests.push(init);
      return { body: okBody({ id: 12, status: 'received' }) };
    },
  });
  render(<OpsTab toast={noop} permissions={['products.read', 'purchase_orders.read', 'po.write']} />);
  const buttons = await screen.findAllByRole('button', { name: 'Nhập hàng' });
  expect(buttons[1]).toBeDisabled();
  await userEvent.click(buttons[0]);
  const submit = screen.getByRole('button', { name: 'Xác nhận nhập hàng' });
  expect(submit).toBeDisabled();
  await userEvent.selectOptions(screen.getByLabelText('Sản phẩm 1'), 'CF1');
  fireEvent.change(screen.getByLabelText('Số lượng nhận 1'), { target: { value: '1.5' } });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Số lượng nhận 1'), { target: { value: '3' } });
  await userEvent.click(screen.getByRole('button', { name: 'Thêm sản phẩm' }));
  expect(screen.getByLabelText('Sản phẩm 2').options[1]).toBeDisabled();
  await userEvent.selectOptions(screen.getByLabelText('Sản phẩm 2'), 'T1');
  fireEvent.change(screen.getByLabelText('Số lượng nhận 2'), { target: { value: '2' } });
  await userEvent.click(submit);
  await waitFor(() => expect(buttons[0]).toBeDisabled());
  expect(requests).toHaveLength(1);
  expect(requests[0].headers['Idempotency-Key']).toBeTruthy();
  expect(JSON.parse(requests[0].body)).toEqual({ items: [{ sku: 'CF1', qty: 3 }, { sku: 'T1', qty: 2 }] });
});
