import { useLinkedRows } from '../hooks/useLinkedRows.js';
import SalesTrend from '../components/SalesTrend.jsx';
import { useMemo, useState } from 'react';
import { api, fmtVND, sumVND, wholeVND, uuid } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { useUnconfirmedRequest } from '../hooks/useUnconfirmedRequest.js';
import { normText } from '../hooks/useSearch.js';
import { ConfirmDialog, DataTable, EmptyState, ErrorState, FormField, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, Timeline, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

const approvalStates = new Set(['approved', 'rejected', 'pending_approval']);
const approvalOf = order => order.approval_status || [order.fulfillment_status, order.status].find(state => approvalStates.has(state));
const shippingOf = order => approvalStates.has(order.fulfillment_status) ? null : order.fulfillment_status;
const paymentOf = o => o.payment_status || (['paid', 'partial', 'refunded', 'unpaid'].includes(o.status) ? o.status : null);

async function loadSales(access, { signal, previous, events } = {}) {
  const sections = await readSections({
    leads: access.leads ? () => api('/api/leads', { signal }) : null,
    orders: () => api('/api/orders', { signal }),
    customers: access.customers ? () => api('/api/customers', { signal }) : null,
    products: access.products ? () => api('/api/products', { signal }) : null,
  }, previous, events, {'orders':['order','approval','shipment','payment'],'leads':['lead'],'customers':['order','customer'],'products':['order','stock']});
  return {
    ...sections,
    leads: sections.leads ?? [],
    orders: sections.orders ?? [],
    customers: sections.customers ?? [],
    products: sections.products ?? [],
  };
}

/**
 * "Agent đã làm gì cho đơn này" — timeline that tu GET /api/orders/:id/ai
 * (events -> plan -> tasks -> actions). Khong bia: chi hien du lieu backend tra.
 */
function OrderAiPanel({ order, onClose }) {
  const { data, loading, error, reload } = useQuery(({ signal }) => api('/api/orders/' + order.id + '/ai', { signal }), [order.id]);
  const items = useMemo(() => {
    if (!data) return [];
    const out = [];
    for (const e of data.events || []) {
      out.push({ key: 'e' + e.id, tone: e.status === 'failed' ? 'danger' : e.status === 'done' ? 'ok' : 'info', title: 'Sự kiện: ' + e.event_type, desc: e.payload ? Object.entries(e.payload).filter(([k]) => ['order_id', 'code', 'source', 'amount', 'shipment_status'].includes(k)).map(([k, v]) => k + '=' + v).join(' · ') : null, meta: e.created_at ? String(e.created_at).slice(0, 19) + ' · ' + e.status : e.status });
    }
    for (const p of data.plans || []) {
      out.push({ key: 'p' + p.id, tone: p.status === 'completed' ? 'ok' : 'info', title: 'Kế hoạch ' + p.code, desc: p.objective, meta: p.dept_code ? 'phòng ban: ' + p.dept_code + ' · ' + p.status : p.status });
    }
    for (const t of data.tasks || []) {
      out.push({ key: 't' + t.id, tone: t.status === 'completed' ? 'ok' : t.status === 'failed' ? 'danger' : t.status === 'escalated' ? 'warn' : 'neutral', title: 'Việc ' + t.code + ': ' + t.objective, desc: [t.verification_method ? 'xác minh: ' + t.verification_method : null, t.assignee_user ? 'người: #' + t.assignee_user : null, t.assignee_agent ? 'agent: ' + t.assignee_agent : null].filter(Boolean).join(' · ') || null, meta: t.status + (t.sla_due_at ? ' · SLA ' + String(t.sla_due_at).slice(0, 19) : '') });
    }
    for (const a of data.actions || []) {
      out.push({ key: 'a' + a.id, tone: a.status === 'executed' ? 'ok' : a.status === 'denied' ? 'danger' : 'warn', title: 'Hành động: ' + (a.tool || a.agent_key), desc: a.agent_key || null, meta: a.status });
    }
    return out;
  }, [data]);
  return (
    <SectionCard
      title={'Agent đã làm gì cho đơn ' + (order.code || '#' + order.id)}
      desc="Sự kiện, kế hoạch, nhiệm vụ và hành động đã ghi nhận."
      actions={<span className="btn-row"><button type="button" className="btn small ghost" onClick={reload} disabled={loading}>Tải lại</button>{onClose && <button type="button" className="btn small ghost" onClick={onClose}>Đóng</button>}</span>}
    >
      {loading && !data ? <LoadingState /> : error ? <ErrorState error={error} onRetry={reload} /> : <Timeline items={items} />}
    </SectionCard>
  );
}

function Combobox({ id, label, value, options, onPick, placeholder }) {
  const [draft, setDraft] = useState(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const selected = options.find((option) => option.value === value);
  const query = draft ?? selected?.label ?? '';
  const filtered = useMemo(() => {
    const q = normText(draft).trim();
    return options.filter((option) => normText(option.label).includes(q)).slice(0, 8);
  }, [draft, options]);
  function select(option) {
    onPick(option);
    setDraft(null);
    setOpen(false);
    setActive(-1);
  }
  function onKeyDown(event) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      setOpen(true);
      if (filtered.length) setActive((current) => event.key === 'ArrowDown' ? (current + 1) % filtered.length : (current <= 0 ? filtered.length - 1 : current - 1));
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      if (filtered.length) select(filtered[active] || filtered[0]);
    }
  }
  return (
    <FormField label={label} htmlFor={id}>
      <input id={id} className="input" role="combobox" aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? id + '-list' : undefined} autoComplete="off"
        aria-autocomplete="list" aria-activedescendant={open && filtered[active] ? `${id}-option-${active}` : undefined}
        value={query} placeholder={placeholder}
        onChange={(e) => { setDraft(e.target.value); setOpen(true); setActive(-1); onPick(null); }}
        onFocus={() => { setOpen(true); setActive(-1); }} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
      {open && (
        <ul id={id + '-list'} className="combo-list" role="listbox" aria-label={label}>
          {filtered.map((o, index) => (
            <li key={o.value} id={`${id}-option-${index}`} role="option" aria-selected={active === index}
              onMouseDown={(e) => e.preventDefault()} onClick={() => select(o)}>{o.label}</li>
          ))}
          {!filtered.length && <li role="presentation">Không có kết quả phù hợp</li>}
        </ul>
      )}
    </FormField>
  );
}

const orderLine = (sku = null) => ({ key: uuid(), sku, qty: 1 });

export default function SalesTab({ toast, unconfirmedRequests, permissions }) {
  const canWriteOrders = !permissions || (permissions.includes('orders.write') && permissions.includes('sales.customers.read') && permissions.includes('products.read'));
  const canWriteLeads = !permissions || permissions.includes('leads.write');
  const leadsAllowed = !permissions || permissions.includes('sales.leads.read');
  const customersAllowed = !permissions || permissions.includes('sales.customers.read');
  const productsAllowed = !permissions || permissions.includes('products.read');
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(params =>
    loadSales({ leads: leadsAllowed, customers: customersAllowed, products: productsAllowed }, params), [leadsAllowed, customersAllowed, productsAllowed]);
  const [ln, setLn] = useState('');
  const [lp, setLp] = useState('');
  const [cust, setCust] = useState(null); // {id,label}
  const [lines, setLines] = useState(() => [orderLine()]);
  const [confirm, setConfirm] = useState(null);
  const order = useUnconfirmedRequest(unconfirmedRequests, 'order');
  const refund = useUnconfirmedRequest(unconfirmedRequests, 'refund');
  // Don dang mo panel "Agent da lam gi" (null = dong).
  const [aiOrder, setAiOrder] = useState(null);

  // Dòng đầu mặc định chọn sản phẩm đầu tiên (người dùng vẫn đổi bằng combobox).
  // Suy ra lúc render thay vì setState trong effect (tránh render dây chuyền).
  const firstProduct = (data && data.products && data.products[0]) || null;
  const shownLines = firstProduct && lines[0]?.sku === null
    ? lines.map((l, j) => (j === 0 ? { ...l, sku: firstProduct.sku } : l))
    : lines;

  const m = useMutation(async (kind, payload) => {
    if (kind === 'lead') {
      await api('/api/leads', { method: 'POST', body: JSON.stringify({ name: payload.name, phone: payload.phone }) });
      toast('Đã thêm khách tiềm năng', 'ok');
    } else if (kind === 'convert') {
      const r = await api('/api/leads/' + payload.id + '/convert', { method: 'POST' });
      toast('Đã chuyển thành khách hàng ' + r.customer_id, 'ok');
    } else if (kind === 'order') {
      const created = await order.submit(payload, (original) => api('/api/orders', {
        method: 'POST', headers: { 'Idempotency-Key': original.idem },
        body: JSON.stringify({ customer_id: original.custId, items: original.items }),
      }));
      toast('Đã tạo đơn' + (created && created.code ? ' ' + created.code : ''), 'ok');
      setCust(null); setLines([orderLine()]);
    } else if (kind === 'cancel') {
      await api('/api/orders/' + payload.id + '/cancel', { method: 'POST' });
      toast('Đã hủy ' + payload.code, 'ok');
    } else if (kind === 'refund') {
      await refund.submit({ id: payload.id, idem: payload.idem }, original =>
        api('/api/orders/' + original.id + '/refund', { method: 'POST', headers: { 'Idempotency-Key': original.idem } }),
      error => error.status >= 400 && error.status < 500 && error.code !== 'COMMIT_UNKNOWN');
      toast('Đã ghi bút toán hoàn cho ' + (payload.code || '#' + payload.id) + '. Chờ chứng từ chi trả.', 'ok');
    }
    setConfirm(null);
    reload();
  });

  const orders = useLinkedRows('orders', data?.orders, toast, lastUpdated);
  if (loading && !data) return (<><PageHeader title="Kinh doanh" desc="Đang tải khách hàng, đơn hàng và sản phẩm…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Kinh doanh" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const { leads, customers, products } = data;
  const [leadError, orderError, customerError, productError] = data.errors;
  const ordersWritable = canWriteOrders && !orderError && !error;
  const custOptions = customers.map((c) => ({ value: String(c.id), label: `${c.name}${c.code ? ' (' + c.code + ')' : ''}${c.phone ? ' · ' + c.phone : ''}` }));
  const prodOptions = products.map((p) => ({ value: p.sku, label: `${p.name ? p.name + ' — ' : ''}${p.sku}` }));

  const prices = new Map(products.map(product => [product.sku, wholeVND(product.price)]));
  const validQty = qty => /^[0-9]+$/.test(qty) && Number.isSafeInteger(Number(qty)) && Number(qty) > 0;
  function estimateFor(items) {
    if (productError || error || !items.length || order.pending) return null;
    return sumVND(items, line => {
      const price = prices.get(line.sku);
      return price == null || !validQty(line.qty) ? null : price * BigInt(line.qty);
    });
  }
  const estimate = estimateFor(shownLines);

  const canCancel = (o) => {
    const pay = paymentOf(o);
    const ful = o.fulfillment_status || '';
    return pay === 'unpaid' && !['cancelled', 'rejected', 'delivered', 'done'].includes(ful || o.status);
  };
  const canRefund = (o) => {
    const pay = o.payment_status || '';
    return (pay === 'paid' || pay === 'partial') && !['cancelled', 'rejected'].includes(o.fulfillment_status || '');
  };

  const orderChanged = (confirm?.kind === 'order' && !order.pending && !confirm.replay &&
    (!ordersWritable || refreshing || !!customerError || !!productError ||
     !customers.some(c => String(c.id) === String(confirm.payload.custId)) ||
     confirm.prices.some(([sku, price]) => !prices.has(sku) || prices.get(sku) !== price))) ||
    (['cancel', 'refund'].includes(confirm?.kind) && !confirm.replay && (!ordersWritable || refreshing ||
    !orders.some(o => String(o.id) === String(confirm.payload.id) && wholeVND(o.amount) === wholeVND(confirm.payload.amount) &&
      o.updated_at === confirm.payload.updated_at && String(o.customer_id) === String(confirm.payload.customer_id) &&
      o.payment_status === confirm.payload.payment_status && o.fulfillment_status === confirm.payload.fulfillment_status &&
      (confirm.kind === 'cancel' ? canCancel(o) : canRefund(o)))));

  const openLeads = leads.filter((l) => l.stage !== 'won' && l.stage !== 'lost').length;
  const orderValue = sumVND(orders, o => o.amount);

  return (
    <>
      <PageHeader
        shortcuts={[
          ['sales-orders', 'Đơn gần nhất'],
          leadsAllowed && ['sales-leads', 'Khách tiềm năng'],
          canWriteOrders && ['sales-create', 'Lập đơn'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Kinh doanh"
        eyebrow="Bán hàng và khách hàng"
        desc={canWriteOrders ? "Theo dõi đơn hàng và lập đơn. Kho và công nợ được cập nhật sau khi đơn được duyệt." : "Tra cứu đơn hàng và trạng thái xử lý trong phạm vi của bạn."}
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />

      <div className="stat-strip" role="group" aria-label="Tóm tắt kinh doanh">
        {leadsAllowed && <div className="stat-box"><span>Cơ hội đang mở</span><b>{leadError ? '—' : openLeads}</b><em>{leadError ? 'Chưa tải được' : leads.length + ' khách tiềm năng'}</em></div>}
        <div className="stat-box"><span>Đơn hàng</span><b>{orderError ? '—' : orders.length}</b><em>trong danh sách đã tải</em></div>
        <div className="stat-box stat-amount"><span>Giá trị đơn hiển thị</span><b>{orderError ? '—' : fmtVND(orderValue)}</b><em>không phải doanh thu đã duyệt</em></div>
        {customersAllowed && <div className="stat-box"><span>Khách hàng</span><b>{customerError ? '—' : customers.length}</b><em>trong danh bạ đã tải</em></div>}
      </div>

      {error && <ErrorState error={error} onRetry={reload} />}
      {canWriteOrders && refund.pending && <div className="alert warn" role="status">
        <div className="alert-body">{refund.sending ? 'Đang ghi bút toán hoàn' : 'Chưa xác nhận bút toán hoàn'} cho đơn #{refund.pending.id}.</div>
        <button type="button" className="btn small ghost" disabled={m.busy || refund.sending}
          onClick={() => setConfirm({ kind: 'refund', payload: { ...refund.pending, code: '#' + refund.pending.id }, replay: true })}>Xem lại yêu cầu hoàn</button>
      </div>}
      {permissions?.includes('sales.kpi.read') && <SalesTrend canReadOrders={permissions.includes('orders.read')} />}
      {(customerError || productError) && (
        <div className="alert err" role="alert">
          <span className="alert-icon"><Icon name="alert" size={18} /></span>
          <div className="alert-body">{customerError ? 'Danh bạ' : 'Sản phẩm'} · {friendlyErr(customerError || productError)}</div>
          <button type="button" className="btn small ghost" onClick={reload}>Thử lại</button>
        </div>
      )}

      <div className={leadsAllowed ? "split-main-side" : "stack"}>
        <div className="stack">
          {canWriteOrders && <SectionCard id="sales-create" command="Mở biểu mẫu tạo đơn hàng" title="Tạo đơn hàng" desc="Mã đơn do hệ thống tự sinh. Chọn khách hàng và sản phẩm bằng tìm kiếm.">
            {order.pending && <div className="alert warn" role="status"><div className="alert-body">{order.sending ? 'Đang gửi đơn hàng…' : 'Chưa xác nhận kết quả tạo đơn. Có thể gửi lại đúng đơn trước đó.'}</div>
              <button type="button" className="btn small ghost" disabled={m.busy || order.sending} onClick={() => setConfirm({ kind: 'order', payload: order.pending, replay: true })}>Xem lại đơn đang chờ</button></div>}
            <form data-unsaved={!!(cust || lines.length > 1 || lines.some(line => line.sku || String(line.qty) !== "1")) || undefined} onSubmit={(e) => {
              e.preventDefault();
              if (order.pending) return;
              if (!cust) {
                e.currentTarget.querySelector('#order-customer').focus();
                toast('Chọn khách hàng', 'err');
                return;
              }
              const invalid = shownLines.findIndex(l => !l.sku || !validQty(l.qty));
              if (invalid >= 0) {
                const field = shownLines[invalid].sku ? 'qty' : 'sku';
                e.currentTarget.querySelector(`#order-${field}-${invalid}`).focus();
                toast('Chọn sản phẩm và nhập số lượng hợp lệ cho từng dòng.', 'err');
                return;
              }
              const items = shownLines.map((l) => ({ sku: l.sku, qty: Number(l.qty) }));
              m.setError(null);
              setConfirm({ kind: 'order', prices: items.map(({sku}) => [sku, prices.get(sku)]),
                payload: { custId: customers.find(c => String(c.id) === cust.id)?.id ?? cust.id, custLabel: cust.label, items, idem: uuid() } });
            }}>
              <fieldset className="workspace-fieldset order-draft" disabled={!!order.pending || m.busy || !ordersWritable || !!customerError || !!productError}>
              <div className="order-items">
                <Combobox id="order-customer" label="Khách hàng" options={custOptions} placeholder="Tìm khách hàng…" value={cust?.id} onPick={(o) => setCust(o && { id: o.value, label: o.label })} />
              <div className="stack" style={{ gap: 10 }}>
                {shownLines.map((line, i) => (
                  <div className="order-line" key={line.key}>
                    <Combobox id={`order-sku-${i}`} label="Sản phẩm" options={prodOptions} placeholder="Tìm sản phẩm…" value={line.sku} onPick={(o) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, sku: o?.value || '' } : l))} />
                    <FormField label="Số lượng" htmlFor={`order-qty-${i}`}><input id={`order-qty-${i}`} className="input" value={line.qty} onChange={(e) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, qty: e.target.value } : l))} type="number" min="1" required /></FormField>
                    <span className="order-price">Đơn giá <b>{productError || error ? '—' : fmtVND(prices.get(line.sku))}</b></span>
                    {shownLines.length > 1 && <button type="button" className="btn small ghost" aria-label={`Xóa dòng ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Icon name="close" size={13} />Xóa dòng</button>}
                  </div>
                ))}
              </div>
              <div className="btn-row" style={{ marginTop: 4 }}>
                <button type="button" className="btn small ghost" onClick={() => setLines((ls) => [...ls, orderLine(prodOptions[0]?.value || '')])}><Icon name="plus" size={13} />Thêm dòng</button>
              </div>
              </div>
              {!order.pending && <aside className="order-summary" aria-label="Tóm tắt đơn">
                <span>Tạm tính · {shownLines.length} dòng</span>
                <strong aria-live="polite">{fmtVND(estimate).split(/(?<=\.)/).map((group, index) =>
                  <span key={index}>{index > 0 && <wbr />}{group}</span>
                )}</strong>
                <small>{estimate == null ? 'Chưa đủ dữ liệu để tính tổng.' : 'Theo đơn giá hiện tại. Kiểm tra số tiền trên đơn sau khi tạo.'}</small>
                <button className="btn" type="submit" disabled={m.busy}>Tạo đơn</button>
              </aside>}
              </fieldset>
            </form>
          </SectionCard>}

          <SectionCard id="sales-orders" command="Xem danh sách đơn hàng" title="Đơn hàng gần nhất" desc={canWriteOrders ? "Chọn đơn để xem các thao tác phù hợp với trạng thái thanh toán." : "Chọn một đơn để xem chi tiết."}>
            <DataTable detailTitle="Chi tiết đơn hàng" caption="Đơn hàng đã tải"
              renderDetail={o => {
                const customer = o.customer_id == null ? null : customers.find(c => String(c.id) === String(o.customer_id));
                return <>
                  <dl className="record-fields">
                    {o.status && <div><dt>Trạng thái đơn</dt><dd><StatusBadge value={o.status} /></dd></div>}
                    <div><dt>Ngày đặt</dt><dd>{o.order_date || '—'}</dd></div>
                    <div><dt>Khách hàng</dt><dd>{customer?.name || '—'}</dd></div>
                    {customer?.code && <div><dt>Mã khách</dt><dd>{customer.code}</dd></div>}
                  </dl>
                  <OrderAiPanel key={o.id} order={o} />
                </>;
              }}
              columns={[
                { key: 'code', head: 'Mã đơn', render: (o) => <b>{o.code}</b> },
                { key: 'amount', head: 'Tổng tiền', align: 'right', render: (o) => fmtVND(o.amount) },
                { key: 'approval_status', head: 'Phê duyệt', searchValue: approvalOf, filterValue: approvalOf, sortValue: approvalOf, render: o => <StatusBadge value={approvalOf(o)} /> },
                { key: 'fulfillment_status', head: 'Giao hàng', filterValue: shippingOf, sortValue: shippingOf, render: o => <StatusBadge value={shippingOf(o)} /> },
                { key: 'payment_status', filterValue: paymentOf, sortValue: paymentOf, head: 'Thanh toán', render: (o) => <StatusBadge value={paymentOf(o)} /> },
                { key: 'act', head: '', render: (o) => (
                  <span className="btn-row">
                    <button type="button" className="btn small ghost" onClick={() => setAiOrder(aiOrder && aiOrder.id === o.id ? null : o)} title="Agent đã làm gì cho đơn này">AI</button>
                    {canWriteOrders && <><button type="button" className="btn small ghost" disabled={m.busy || !ordersWritable || !canCancel(o)} title={canCancel(o) ? '' : 'Chỉ hủy được đơn chưa thanh toán'} onClick={() => setConfirm({ kind: 'cancel', payload: o })}>Hủy</button>
                    <button type="button" className="btn small ghost" disabled={m.busy || !!refund.pending || !ordersWritable || !canRefund(o)} title={canRefund(o) ? '' : 'Chỉ hoàn được đơn đã thanh toán'} onClick={() => setConfirm({ kind: 'refund', payload: { ...o, idem: uuid() } })}>Hoàn</button></>}
                  </span>
                ) },
              ]}
              breakdown={{ key: 'payment_status', title: 'Tình trạng thanh toán', type: 'distribution', unit: 'đơn', updatedAt: data.synced?.orders ?? lastUpdated, stale }}
            entity="orders" rows={orders} pageSize={30} keyOf={(o) => o.id}
              empty={orderError ? <ErrorState error={orderError} onRetry={reload} /> : { title: 'Chưa có đơn hàng', hint: canWriteOrders ? 'Tạo đơn đầu tiên ở biểu mẫu phía trên.' : undefined }} />
          </SectionCard>
          {aiOrder && <OrderAiPanel order={aiOrder} onClose={() => setAiOrder(null)} />}
        </div>

        {leadsAllowed && <div className="stack">
          <SectionCard id="sales-leads" command="Tìm khách hàng tiềm năng" title="Khách hàng tiềm năng" desc="Chuyển đổi sẽ tạo khách hàng mới.">
            {canWriteLeads && <form data-unsaved={!!(ln || lp) || undefined} onSubmit={(e) => { e.preventDefault(); if (!ln.trim()) { toast('Nhập tên khách hàng', 'err'); return; } m.run('lead', { name: ln.trim(), phone: lp.trim() }).then(() => { setLn(''); setLp(''); }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tên khách hàng" htmlFor="lead-name"><input id="lead-name" className="input" value={ln} onChange={(e) => setLn(e.target.value)} placeholder="Tên khách hàng" autoComplete="off" /></FormField>
              <FormField label="Số điện thoại" htmlFor="lead-phone"><input id="lead-phone" className="input" value={lp} onChange={(e) => setLp(e.target.value)} placeholder="Số điện thoại" inputMode="tel" autoComplete="off" /></FormField>
              <button className="btn" type="submit" disabled={m.busy}>{m.busy ? 'Đang gửi…' : 'Thêm khách tiềm năng'}</button>
            </form>}
            <div style={{ height: 14 }} />
            <DataTable detailTitle="Chi tiết khách tiềm năng" caption="Khách tiềm năng đã tải"
              columns={[
                { key: 'name', head: 'Tên', render: (l) => <b>{l.name}</b> },
                { key: 'phone', head: 'SĐT' },
                { key: 'stage', head: 'Giai đoạn', render: (l) => <StatusBadge value={l.stage} /> },
                { key: 'act', head: '', render: (l) => (canWriteLeads && !leadError && l.stage !== 'won' && l.stage !== 'lost')
                  ? <button type="button" className="btn small" disabled={m.busy} onClick={() => setConfirm({ kind: 'convert', payload: { id: l.id, name: l.name } })}>Chuyển đổi</button> : '—' },
              ]}
              breakdown={{ key: 'stage', title: 'Cơ hội theo giai đoạn', type: 'distribution', unit: 'cơ hội', updatedAt: data.synced?.leads ?? lastUpdated, stale }}
            entity="leads" rows={leads} pageSize={30} keyOf={(l) => l.id}
              empty={leadError ? <ErrorState error={leadError} onRetry={reload} /> : { title: 'Chưa có khách tiềm năng' }} />
          </SectionCard>
        </div>}
      </div>

      <ConfirmDialog open={!!confirm} danger={confirm?.kind === 'cancel' || confirm?.kind === 'refund'}
        title={confirm?.kind === 'convert' ? 'Chuyển đổi khách tiềm năng?' : confirm?.kind === 'order' ? 'Xác nhận tạo đơn hàng?' : confirm?.kind === 'cancel' ? 'Xác nhận hủy đơn?' : 'Xác nhận hoàn tiền?'}
        body={orderChanged ? 'Dữ liệu đơn đã thay đổi hoặc chưa cập nhật được. Hãy tải lại trước khi tiếp tục.' : confirm?.kind === 'convert' ? `Chuyển khách tiềm năng "${confirm.payload.name}" thành khách hàng?` : confirm?.kind === 'order' ? `Tạo đơn cho ${confirm.payload.custLabel} — ${confirm.payload.items.map((it) => it.sku + ' × ' + it.qty).join(', ')}?${order.pending ? '' : ' Tạm tính theo đơn giá hiện tại: ' + fmtVND(estimateFor(confirm.payload.items)) + '.'}` : `Đơn ${confirm?.payload.code}: ${confirm?.kind === 'cancel' ? 'hủy đơn chưa thanh toán này?' : 'ghi bút toán hoàn và chờ đối soát chi trả?'}`}
        confirmLabel={confirm?.replay && confirm.kind === 'refund' ? 'Gửi lại cùng mã hoàn' : confirm?.kind === 'convert' ? 'Chuyển đổi' : confirm?.kind === 'order' ? 'Xác nhận tạo đơn' : confirm?.kind === 'cancel' ? 'Hủy đơn' : 'Hoàn đơn'}
        busy={m.busy} disabled={orderChanged} onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (orderChanged) return;
          m.run(confirm.kind, confirm.payload).catch(e2 => {
            if (confirm.kind === 'refund') setConfirm(null);
            toast(friendlyErr(e2), 'err');
          });
        }} />
    </>
  );
}
