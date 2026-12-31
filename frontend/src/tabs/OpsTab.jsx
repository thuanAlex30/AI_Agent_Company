import { useLinkedRows } from '../hooks/useLinkedRows.js';
import { useMemo, useState } from 'react';
import { api, fmtVND, uuid } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { useUnconfirmedRequest } from '../hooks/useUnconfirmedRequest.js';
import { BarList, ConfirmDialog, DataTable, ErrorState, FormField, LoadingState, PageHeader, Pager, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

async function loadOps(access, { signal, previous, events } = {}) {
  const sections = await readSections({
    stock: () => api('/api/products', { signal }),
    ships: access.ships ? () => api('/api/shipments', { signal }) : null,
    pos: access.pos ? () => api('/api/purchase-orders', { signal }) : null,
  }, previous, events, {'stock':['order','stock','approval'],'ships':['order','shipment'],'pos':['approval','stock','purchase']});
  return {
    ...sections,
    stock: sections.stock ?? [],
    ships: sections.ships ?? [],
    pos: sections.pos ?? [],
  };
}

function stockTone(label) {
  return label === 'Hết hàng' ? 'err' : label === 'Tồn thấp' ? 'warn' : label === 'Trên ngưỡng' ? 'ok' : undefined;
}

function stockLabel(product) {
  const valid = value => value != null && String(value).trim() !== '' && Number.isFinite(Number(value));
  if (!valid(product.stock)) return 'Chưa có dữ liệu';
  if (Number(product.stock) === 0) return 'Hết hàng';
  if (!valid(product.stock_alert)) return 'Chưa có ngưỡng';
  return isLow(product) ? 'Tồn thấp' : 'Trên ngưỡng';
}

const isLow = (product) => product.stock != null && product.stock_alert != null && Number(product.stock) <= Number(product.stock_alert);
const movementTopics = ['stock', 'order', 'purchase', 'approval'];
const movementTitles = { in: 'Nhập kho', out: 'Xuất kho', adjust: 'Điều chỉnh' };
const movementTime = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });

function emptyLine() {
  return { key: uuid(), sku: '', qty: '' };
}

function ReceiptDialog({ purchase = false, order, stock, available, busy, onCancel, onReceive }) {
  const [lines, setLines] = useState(() => purchase ? [] : [emptyLine()]);
  const remaining = order.items?.length ? new Map(order.items.map(row =>
    [row.sku, Number(row.qty) - Number(row.received_qty)])) : null;
  const choices = remaining ? stock.filter(p => remaining.get(p.sku) > 0) : stock;
  const [idem, setIdem] = useState(uuid);
  const selected = new Set(lines.map(line => line.sku));
  const valid = selected.size === lines.length && lines.every(({ sku, qty }) =>
    choices.some(product => product.sku === sku) && (!remaining || Number(qty) <= remaining.get(sku)) && /^[0-9]+$/.test(qty) &&
    Number.isSafeInteger(Number(qty)) && Number(qty) > 0);
  function change(next) {
    setLines(next);
    setIdem(uuid());
  }
  function update(key, field, value) {
    change(lines.map(line => line.key === key ? { ...line, [field]: value } : line));
  }
  return (
    <ConfirmDialog open title={(purchase ? 'Tạo đơn mua · ' : 'Nhập hàng · ') + order.code} confirmLabel={purchase ? 'Xác nhận tạo đơn mua' : 'Xác nhận nhập hàng'}
      busy={busy} disabled={!available || !valid} onCancel={onCancel}
      onConfirm={() => onReceive({ ...order, idem, items: !lines.length ? undefined : lines.map(({ sku, qty }) => ({ sku, qty: Number(qty) })) })}
      body={<div className="stack" data-unsaved={lines.some(l => l.sku || l.qty) || undefined}>
        {purchase ? <p>Giá trị {fmtVND(order.amt)}. {lines.length ? 'Có thể nhận hàng nhiều lần theo số lượng đã đặt.' : 'Đơn không có mặt hàng chỉ nhận được một lần.'}</p>
          : remaining ? <p>Nhập số lượng thực nhận. Khi nhận đủ hàng, hệ thống sẽ đóng đơn và ghi công nợ {fmtVND(order.amount)}.</p>
          : <p>Kiểm tra toàn bộ hàng thực nhận. Xác nhận sẽ tăng tồn kho, đóng đơn mua và ghi công nợ {fmtVND(order.amount)}.</p>}
        {!available && <p role="alert">Dữ liệu đơn mua hoặc tồn kho đã thay đổi. Hãy đóng và tải lại.</p>}
        {lines.map(({ key, sku, qty }, i) => (
          <div className="row" key={key}>
            <FormField label={'Sản phẩm ' + (i + 1)}>
              <select className="input" value={sku} disabled={busy} onChange={e => update(key, 'sku', e.target.value)}>
                <option value="">Chọn SKU</option>
                {choices.map(p => <option key={p.sku} value={p.sku} disabled={p.sku !== sku && selected.has(p.sku)}>{p.sku} · {p.name}{remaining && ` · còn ${remaining.get(p.sku)}`}</option>)}
              </select>
            </FormField>
            <FormField label={(purchase ? 'Số lượng đặt ' : 'Số lượng nhận ') + (i + 1)}>
              <input className="input" type="number" min="1" step="1" max={remaining?.get(sku)} value={qty} disabled={busy} onChange={e => update(key, 'qty', e.target.value)} />
            </FormField>
            {(purchase || lines.length > 1) && <button type="button" className="btn small ghost" disabled={busy} onClick={() => change(lines.filter(line => line.key !== key))}>Bỏ dòng {i + 1}</button>}
          </div>
        ))}
        {lines.length < choices.length && <button type="button" className="btn small ghost" disabled={busy || !valid} onClick={() => change([...lines, emptyLine()])}>Thêm sản phẩm</button>}
      </div>} />
  );
}

export default function OpsTab({ toast, permissions, scope, unconfirmedRequests }) {
  const shipsAllowed = !permissions || permissions.includes('shipments.read');
  const posAllowed = !permissions || permissions.includes('purchase_orders.read');
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(params =>
    loadOps({ ships: shipsAllowed, pos: posAllowed }, params), [shipsAllowed, posAllowed]);
  const [sku, setSku] = useState('');
  const [qty, setQty] = useState('');
  const [adjust, setAdjust] = useState(false);
  const [reason, setReason] = useState('');
  const [movementPage, setMovementPage] = useState(1);
  const [poCode, setPoCode] = useState('');
  const [poAmt, setPoAmt] = useState('');
  const [confirm, setConfirm] = useState(null);
  const operation = useUnconfirmedRequest(unconfirmedRequests, 'ops');
  const receipt = useUnconfirmedRequest(unconfirmedRequests, 'po-receipt');
  const inSupply = !scope?.denied && (scope?.all_depts === true || (Array.isArray(scope?.depts) && scope.depts.includes('supply')));
  const canWriteStock = inSupply && permissions?.includes('stock.write');
  const canReadMovements = inSupply && permissions?.includes('ops.alerts.read');
  const movements = useQuery(({ signal }) => canReadMovements
    ? api('/api/stock/movements?page=' + movementPage + '&limit=20', { signal })
    : null, [canReadMovements, movementPage], { topics: movementTopics });
  const canWritePo = !permissions || permissions.includes('po.write');
  const canWriteShipment = !permissions || permissions.includes('shipments.write');
  const m = useMutation(async (kind, payload) => {
    if (['in', 'out', 'adjust', 'po'].includes(kind)) {
      await operation.submit({ kind, payload }, (original) => {
        const item = original.payload;
        const purchase = original.kind === 'po';
        return api(purchase ? '/api/purchase-orders' : `/api/stock/${original.kind}`, {
          method: 'POST', headers: { 'Idempotency-Key': item.idem },
          body: JSON.stringify(purchase ? { code: item.code, amount: Number(item.amt), items: item.items }
            : { sku: item.sku, qty: Number(item.qty), ref_code: item.ref_code }),
        });
      });
      if (kind === 'po') { toast('Đã tạo PO ' + payload.code, 'ok'); setPoCode(''); setPoAmt(''); }
      else {
        toast('Đã ghi nhận ' + movementTitles[kind].toLowerCase() + ' ' + payload.sku, 'ok');
        setSku(''); setQty(''); setReason(''); setAdjust(false);
      }
    } else if (kind === 'ship') {
      await api('/api/shipments/' + payload.id, { method: 'PATCH', body: JSON.stringify({ status: payload.next }) });
      toast('Vận đơn → ' + payload.next, 'ok');
    } else if (kind === 'receive') {
      const result = await receipt.submit(payload, original => api('/api/purchase-orders/' + original.id + '/receive', {
        method: 'POST', headers: { 'Idempotency-Key': original.idem }, body: JSON.stringify({ items: original.items }),
      }), e => ['CONFLICT', 'VALIDATION', 'APPROVAL_REQUIRED', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED'].includes(e?.code));
      toast((result?.partial ? 'Đã nhận một phần đơn ' : 'Đã ghi nhận nhập hàng cho ') + payload.code, 'ok');
    }
    setConfirm(null);
    reload();
    if (canReadMovements && (movementTitles[kind] || kind === 'receive')) {
      if (movementPage === 1) movements.reload();
      else setMovementPage(1);
    }
  });

  const stock = useMemo(() => (data && data.stock) || [], [data]);
  const distribution = useMemo(() => {
    const top = stock.filter(p => p.stock != null && Number.isFinite(Number(p.stock)))
      .sort((a, b) => Number(b.stock) - Number(a.stock)).slice(0, 8);
    return top.map((p) => ({ label: p.sku, value: Number(p.stock) }));
  }, [stock]);

  const ships = useLinkedRows('shipments', data?.ships, toast, lastUpdated);
  if (loading) return (<><PageHeader title="Kho & Vận hành" desc="Đang tải tồn kho, vận đơn và đơn mua…" /><LoadingState /></>);
  if (!data) return (<><PageHeader title="Kho & Vận hành" /><ErrorState error={error} onRetry={reload} /></>);
  const { pos, errors } = data;
  const [stockError, shipmentError, purchaseError] = errors;
  const low = stock.filter(isLow);
  const canReceive = p => canWritePo && !error && !stockError && !purchaseError && stock.length > 0
    && ['approved', 'sent'].includes(p.status);
  const shippingChanged = confirm?.kind === 'ship' && (!canWriteShipment || !!error || !!shipmentError ||
    !ships.some(s => s.id === confirm.payload.id && s.status === confirm.payload.status));
  function submit(kind, payload) {
    m.run(kind, payload).catch(e => {
      toast(friendlyErr(e), 'err');
      if (kind === 'ship' || kind === 'receive') reload();
    });
  }
  const selected = stock.find(p => p.sku === sku);
  const validStock = selected && !stockError && !error && !refreshing && /^-?[0-9]+$/.test(qty) && Number.isSafeInteger(Number(qty)) &&
    (adjust ? Number(qty) !== 0 && reason.trim() : Number(qty) > 0);
  const validPoAmount = /^[0-9]+$/.test(poAmt) && Number.isSafeInteger(Number(poAmt)) && Number(poAmt) > 0;
  const shortage = selected?.stock != null && Math.abs(Number(qty)) > Number(selected.stock);
  const stockBusy = m.busy || !!operation.pending || !validStock;
  function openStock(kind) {
    setConfirm({ kind, payload: { sku, qty: Number(qty), idem: uuid(), ref_code: adjust ? reason.trim() : undefined } });
  }

  return (
    <>
      <PageHeader
        shortcuts={[
          ['ops-stock', 'Tồn kho'],
          canWriteStock && ['ops-movement', 'Nhập và xuất'],
          canReadMovements && ['ops-history', 'Lịch sử kho'],
          shipsAllowed && ['ops-shipping', 'Vận đơn'],
          posAllowed && ['ops-po', 'Đơn mua'],
          canWritePo && ['ops-create', 'Lập đơn mua'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Kho & Vận hành"
        eyebrow="Điều phối hàng hóa"
        desc="Theo dõi tồn kho, nhập xuất, vận đơn và đơn mua hàng."
        actions={<RefreshButton onRefresh={() => { reload(); if (canReadMovements) movements.reload(); }} busy={refreshing || movements.refreshing} />}
      />

      {error && <ErrorState error={error} onRetry={reload} />}
      {receipt.pending && <div className="alert warn" role="status">
        <div className="alert-body">{receipt.sending ? 'Đang gửi phiếu nhập' : 'Chưa xác nhận kết quả nhập hàng'} · {receipt.pending.code}</div>
        <button type="button" className="btn small ghost" disabled={!canWritePo || receipt.sending || m.busy}
          onClick={() => setConfirm({ kind: 'receive', payload: receipt.pending })}>Xem lại phiếu nhập</button>
      </div>}
      {operation.pending && <div className="alert warn" role="status"><div className="alert-body">{operation.sending ? 'Đang gửi giao dịch…' : 'Chưa xác nhận kết quả giao dịch trước đó.'}</div>
        <button type="button" className="btn small ghost" disabled={operation.sending || m.busy} onClick={() => setConfirm(operation.pending)}>Xem lại giao dịch đang chờ</button></div>}

      <div className="stat-strip" role="group" aria-label="Tóm tắt vận hành">
        <div className="stat-box"><span>SKU theo dõi</span><b>{stockError ? '—' : stock.length}</b><em>trong danh sách đã tải</em></div>
        <div className="stat-box"><span>Tồn thấp</span><b style={{ color: low.length ? 'var(--err)' : undefined }}>{stockError ? '—' : low.length}</b><em>≤ ngưỡng cảnh báo</em></div>
        {shipsAllowed && <div className="stat-box"><span>Vận đơn</span><b>{shipmentError ? '—' : ships.length}</b><em>{shipmentError ? 'Chưa tải được vận đơn' : `${ships.filter((s) => s.status === 'pending' || s.status === 'shipping').length} đang chạy`}</em></div>}
        {posAllowed && <div className="stat-box"><span>Đơn mua</span><b>{purchaseError ? '—' : pos.length}</b><em>{purchaseError ? 'Chưa tải được đơn mua' : `${pos.filter((p) => p.status === 'draft' || p.status === 'pending_approval').length} chờ xử lý`}</em></div>}
      </div>

      {!!low.length && (
        <div className="alert warn" role="status">
          <span className="alert-icon"><Icon name="alert" size={18} /></span>
          <div className="alert-body"><strong>Cảnh báo tồn thấp</strong>{low.slice(0, 8).map((p) => p.sku).join(', ')}{low.length > 8 ? ` (+${low.length - 8})` : ''}</div>
        </div>
      )}

      <div className="split-main-side">
        <SectionCard id="ops-stock" command="Tra tồn kho theo SKU" title="Tồn kho hiện tại">
          {stockError && !stock.length ? <ErrorState error={stockError} onRetry={reload} /> : <DataTable detailTitle="Chi tiết tồn kho" caption="Tồn kho hiện tại"
            columns={[
              { key: 'sku', head: 'SKU', render: (p) => <code>{p.sku}</code> },
              { key: 'name', head: 'Tên' },
              { key: 'stock', filterValue: stockLabel, head: 'Tồn', align: 'right', render: p => {
                const label = stockLabel(p);
                const tone = stockTone(label) || 'neutral';
                return <StatusBadge value={label === 'Chưa có dữ liệu' ? label : `${p.stock} · ${label}`} tone={tone} />;
              } },
              { key: 'stock_alert', head: 'Ngưỡng', align: 'right', render: (p) => p.stock_alert ?? '—' },
            ]}
            breakdown={{ key: 'stock', tone: stockTone, title: 'Tồn kho theo ngưỡng cảnh báo', type: 'distribution', unit: 'SKU', updatedAt: data.synced?.stock ?? lastUpdated, stale }}
            rows={stock} keyOf={(p) => p.sku}
            empty={{ title: 'Chưa có sản phẩm' }} />}
        </SectionCard>

        <div className="stack">
          {!stockError && <SectionCard title="Phân bố tồn kho" desc="8 SKU có lượng tồn cao nhất trong danh sách đã tải.">
            <BarList items={distribution} valueFmt={(v) => v.toLocaleString('vi-VN')} />
          </SectionCard>}

          {canWriteStock && <SectionCard id="ops-movement" command="Mở Nhập / Xuất kho" title="Nhập / Xuất kho" desc="Kho Cung ứng · Kiểm tra SKU và số lượng trước khi xác nhận.">
            <form data-unsaved={!!(sku || qty || reason) || undefined} className="row" onSubmit={(e) => e.preventDefault()}>
              <FormField label="SKU"><select className="input" value={sku} onChange={e => setSku(e.target.value)}>
                <option value="">Chọn SKU</option>
                {stock.map(p => <option key={p.sku} value={p.sku}>{p.sku} · {p.name}</option>)}
              </select></FormField>
              <label><input type="checkbox" checked={adjust} onChange={e => { setAdjust(e.target.checked); setQty(''); setReason(''); }} /> Điều chỉnh tồn kho</label>
              <FormField label={adjust ? 'Chênh lệch (tăng +, giảm −)' : 'Số lượng'}><input className="input" value={qty} onChange={(e) => setQty(e.target.value)} type="number" step="1" min={adjust ? undefined : 1} /></FormField>
              {adjust && <FormField label="Lý do điều chỉnh"><input className="input" maxLength={200} value={reason} onChange={e => setReason(e.target.value)} required /></FormField>}
              {shortage && (!adjust || Number(qty) < 0) && <span role="status">Tồn kho hiện tại chỉ còn {selected.stock}, không đủ để xuất.</span>}
              <span className="btn-row" style={{ marginBottom: 8 }}>
                {adjust ? <button type="button" className="btn" disabled={stockBusy || (shortage && Number(qty) < 0)} onClick={() => openStock('adjust')}>Điều chỉnh</button> : <>
                  <button type="button" className="btn" disabled={stockBusy} onClick={() => openStock('in')}>Nhập kho</button>
                  <button type="button" className="btn ghost" disabled={stockBusy || shortage} onClick={() => openStock('out')}>Xuất kho</button>
                </>}
              </span>
            </form>
          </SectionCard>}

          {canWritePo && <SectionCard id="ops-create" command="Mở Tạo đơn mua" title="Tạo đơn mua" desc="Đơn mới được lưu ở trạng thái nháp trước khi phê duyệt.">
            <form data-unsaved={!!(poCode || poAmt) || undefined} className="row" onSubmit={(e) => { e.preventDefault(); if (poCode.trim() && validPoAmount && !operation.pending) setConfirm({ kind: 'po', payload: { code: poCode.trim(), amt: Number(poAmt), idem: uuid() } }); }}>
              <FormField label="Mã đơn mua"><input className="input" value={poCode} onChange={(e) => setPoCode(e.target.value)} required /></FormField>
              <FormField label="Giá trị (VND)"><input className="input" value={poAmt} onChange={(e) => setPoAmt(e.target.value)} type="number" min="1" required /></FormField>
              <button className="btn" type="submit" disabled={m.busy || !!operation.pending || !validPoAmount}>Tạo đơn mua</button>
            </form>
          </SectionCard>}
        </div>
      </div>

      {canReadMovements && <SectionCard id="ops-history" title="Lịch sử kho" command="Xem lịch sử kho" desc="Kho Cung ứng · Giờ Việt Nam · Số lượng có dấu theo từng giao dịch.">
        {movements.error && <ErrorState error={movements.error} onRetry={movements.reload} />}
        {movements.loading && <LoadingState />}
        {movements.data && <>
          <DataTable caption="Lịch sử kho" detailTitle="Chi tiết giao dịch kho" pageSize={0}
            rows={movements.data.items} keyOf={row => row.id} columns={[
              { key: 'created_at', head: 'Thời điểm', render: row => row.created_at ? movementTime.format(new Date(row.created_at)) : '—' },
              { key: 'product_sku', head: 'SKU' },
              { key: 'type', head: 'Giao dịch', render: row => movementTitles[row.type] ?? row.type },
              { key: 'qty', head: 'Số lượng', align: 'right' },
              { key: 'ref_code', head: 'Chứng từ / lý do' },
              { key: 'order_id', head: 'Đơn hàng' },
            ]} empty={{ title: 'Chưa có giao dịch kho' }} />
          <Pager page={movementPage} pageSize={20} total={movements.data.total} onPage={setMovementPage} />
        </>}
      </SectionCard>}

      {(shipsAllowed || posAllowed) && <div className={shipsAllowed && posAllowed ? 'split-2' : 'stack'}>
        {shipsAllowed && <SectionCard id="ops-shipping" command="Theo dõi vận đơn" title="Vận đơn" desc="Bắt đầu giao khi đang chờ và xác nhận hoàn tất khi đã giao hàng.">
          {shipmentError && !ships.length ? <ErrorState error={shipmentError} onRetry={reload} /> : <DataTable detailTitle="Chi tiết giao hàng"
            columns={[
              { key: 'id', head: 'ID', align: 'right' },
              { key: 'order_id', head: 'Đơn' },
              { key: 'status', head: 'Trạng thái', render: (s) => <StatusBadge value={s.status} /> },
              { key: 'act', head: '', render: (s) => {
                const next = s.status === 'pending' ? 'shipping' : s.status === 'shipping' ? 'done' : null;
                return next && canWriteShipment ? <button type="button" className="btn small ghost" disabled={m.busy || !!error || !!shipmentError} onClick={() => setConfirm({ kind: 'ship', payload: { ...s, next } })}>{next === 'shipping' ? 'Bắt đầu giao' : 'Hoàn tất giao'}</button> : '—';
              } },
            ]}
            breakdown={{ key: 'status', title: 'Tình trạng giao hàng', type: 'distribution', unit: 'vận đơn', updatedAt: data.synced?.ships ?? lastUpdated, stale }}
            entity="shipments" rows={ships} keyOf={(s) => s.id} pageSize={10}
            empty={{ title: 'Chưa có vận đơn' }} />}
        </SectionCard>}
        {posAllowed && <SectionCard id="ops-po" command="Xem đơn mua hàng" title="Đơn mua hàng" desc="Chỉ nhận hàng cho đơn đã duyệt hoặc đã gửi. Cần tải được danh sách sản phẩm.">
          {purchaseError && !pos.length ? <ErrorState error={purchaseError} onRetry={reload} /> : <DataTable detailTitle="Chi tiết đơn mua"
            columns={[
              { key: 'code', head: 'Mã', render: (p) => <b>{p.code}</b> },
              { key: 'amount', head: 'Số tiền', align: 'right', render: (p) => fmtVND(p.amount) },
              { key: 'status', head: 'Trạng thái', render: (p) => <StatusBadge value={p.status} /> },
              { key: 'act', head: '', render: (p) => canWritePo ? <button type="button" className="btn small ghost" disabled={m.busy || !!receipt.pending || !canReceive(p)} onClick={() => setConfirm({ kind: 'receive', payload: p })}>Nhập hàng</button> : '—' },
            ]}
            breakdown={{ key: 'status', title: 'Tiến độ mua hàng', type: 'distribution', unit: 'đơn mua', updatedAt: data.synced?.pos ?? lastUpdated, stale }}
            entity="purchase_orders" rows={pos} keyOf={(p) => p.id} pageSize={10}
            empty={{ title: 'Chưa có đơn mua' }} />}
        </SectionCard>}
      </div>}

      {confirm?.kind === 'po' && (!operation.pending || (operation.sending && confirm !== operation.pending)) ? (
        <ReceiptDialog purchase order={confirm.payload} stock={stock} available={canWritePo && !error}
          busy={m.busy} onCancel={() => setConfirm(null)} onReceive={payload => submit('po', payload)} />
      ) : confirm?.kind === 'receive' && receipt.pending && (!receipt.sending || confirm.payload === receipt.pending) ? (
        <ConfirmDialog open title={'Phiếu nhập · ' + receipt.pending.code} confirmLabel="Gửi lại phiếu cũ"
          busy={m.busy || receipt.sending} disabled={!canWritePo} onCancel={() => setConfirm(null)}
          onConfirm={() => submit('receive', receipt.pending)}
          body={<div className="stack">
            <p role="status">{receipt.sending ? 'Đang gửi phiếu nhập…' : 'Chưa xác nhận kết quả. Gửi lại cùng mã để kiểm tra hoặc hoàn tất nhập hàng.'}</p>
            <p>{receipt.pending.items.map(item => item.sku + ' × ' + item.qty).join(', ')}</p>
          </div>} />
      ) : confirm?.kind === 'receive' ? (
        <ReceiptDialog order={confirm.payload} stock={stock} busy={m.busy}
          available={pos.some(p => p.id === confirm.payload.id && p.amount === confirm.payload.amount && p.status === confirm.payload.status && JSON.stringify(p.items) === JSON.stringify(confirm.payload.items) && canReceive(p))}
          onCancel={() => setConfirm(null)} onReceive={payload => submit('receive', payload)} />
      ) : <ConfirmDialog open={!!confirm}
        title={movementTitles[confirm?.kind] ? 'Xác nhận ' + movementTitles[confirm.kind].toLowerCase() + '?' : confirm?.kind === 'ship' ? 'Chuyển trạng thái vận đơn?' : 'Xác nhận tạo đơn mua?'}
        body={movementTitles[confirm?.kind] ? `${movementTitles[confirm.kind]} ${confirm.payload.qty} × ${confirm.payload.sku}${confirm.payload.ref_code ? ' · ' + confirm.payload.ref_code : ''}?` : confirm?.kind === 'ship' ? `Vận đơn #${confirm.payload.id} → ${confirm.payload.next}?` : `Tạo đơn mua ${confirm?.payload.code} — ${fmtVND(confirm?.payload.amt)}${confirm?.payload.items?.map(item => ` · ${item.sku} × ${item.qty}`).join('') ?? ''}?`}
        confirmLabel="Xác nhận" busy={m.busy} disabled={shippingChanged || (confirm?.kind === 'po' && !canWritePo) || (!!movementTitles[confirm?.kind] && !canWriteStock)} onCancel={() => setConfirm(null)}
        onConfirm={() => submit(confirm.kind, confirm.payload)} />}
    </>
  );
}
