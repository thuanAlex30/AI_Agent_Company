import { useMemo, useState } from 'react';
import { api, fmtVND, uuid } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { BarList, ConfirmDialog, DataTable, ErrorState, FormField, LoadingState, PageHeader, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

async function loadOps() {
  const settled = await Promise.allSettled([api('/api/products'), api('/api/shipments'), api('/api/purchase-orders')]);
  const val = (i) => (settled[i].status === 'fulfilled' ? (settled[i].value || []) : []);
  const firstErr = settled.find((s) => s.status === 'rejected');
  return { stock: val(0), ships: val(1), pos: val(2), firstErr: firstErr ? firstErr.reason : null };
}

export default function OpsTab({ toast }) {
  const { data, loading, error, reload } = useQuery(loadOps, []);
  const [sku, setSku] = useState('CF-SUA-01');
  const [qty, setQty] = useState(10);
  const [poCode, setPoCode] = useState('');
  const [poAmt, setPoAmt] = useState('');
  const [confirm, setConfirm] = useState(null);
  const m = useMutation(async (kind, payload) => {
    if (kind === 'in') {
      await api('/api/stock/in', { method: 'POST', headers: { 'Idempotency-Key': uuid() }, body: JSON.stringify({ sku: payload.sku, qty: Number(payload.qty) }) });
      toast('Đã nhập kho ' + payload.sku, 'ok');
    } else if (kind === 'out') {
      await api('/api/stock/out', { method: 'POST', headers: { 'Idempotency-Key': uuid() }, body: JSON.stringify({ sku: payload.sku, qty: Number(payload.qty) }) });
      toast('Đã xuất kho ' + payload.sku, 'ok');
    } else if (kind === 'ship') {
      await api('/api/shipments/' + payload.id, { method: 'PATCH', body: JSON.stringify({ status: payload.next }) });
      toast('Vận đơn → ' + payload.next, 'ok');
    } else if (kind === 'po') {
      await api('/api/purchase-orders', { method: 'POST', headers: { 'Idempotency-Key': uuid() }, body: JSON.stringify({ code: payload.code, amount: Number(payload.amt) }) });
      toast('Đã tạo PO ' + payload.code, 'ok'); setPoCode(''); setPoAmt('');
    } else if (kind === 'receive') {
      await api('/api/purchase-orders/' + payload.id + '/receive', { method: 'POST', body: JSON.stringify({ items: [] }) });
      toast('Đã receive ' + payload.code, 'ok');
    }
    setConfirm(null);
    reload();
  });

  const stock = useMemo(() => (data && data.stock) || [], [data]);
  const distribution = useMemo(() => {
    const top = [...stock].sort((a, b) => Number(b.stock) - Number(a.stock)).slice(0, 8);
    return top.map((p) => ({ label: p.sku, value: Number(p.stock) || 0 }));
  }, [stock]);

  if (loading) return (<><PageHeader title="Kho & Vận hành" desc="Đang tải tồn kho, vận đơn và đơn mua…" /><LoadingState /></>);
  if (error) return (<><PageHeader title="Kho & Vận hành" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const { ships, pos, firstErr } = data;
  const low = stock.filter((p) => Number(p.stock) <= Number(p.stock_alert));

  return (
    <>
      <PageHeader
        title="Kho & Vận hành"
        eyebrow="Operations Control"
        desc="Tồn kho, nhập/xuất, vận đơn và đơn mua. Tồn kho do backend tính — giao diện không ước lượng."
        actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Tải lại</button>}
      />

      {firstErr && (
        <div className="alert err" role="alert">
          <span className="alert-icon"><Icon name="alert" size={18} /></span>
          <div className="alert-body">Một phần dữ liệu không tải được: {friendlyErr(firstErr)}</div>
          <button type="button" className="btn small ghost" onClick={reload}>Thử lại</button>
        </div>
      )}

      <div className="stat-strip" aria-label="Tóm tắt vận hành">
        <div className="stat-box"><span>SKU theo dõi</span><b>{stock.length}</b><em>từ /api/products</em></div>
        <div className="stat-box"><span>Tồn thấp</span><b style={{ color: low.length ? 'var(--err)' : undefined }}>{low.length}</b><em>≤ ngưỡng cảnh báo</em></div>
        <div className="stat-box"><span>Vận đơn</span><b>{ships.length}</b><em>{ships.filter((s) => s.status === 'pending' || s.status === 'shipping').length} đang chạy</em></div>
        <div className="stat-box"><span>Đơn mua</span><b>{pos.length}</b><em>{pos.filter((p) => p.status === 'draft' || p.status === 'pending_approval').length} chờ xử lý</em></div>
      </div>

      {!!low.length && (
        <div className="alert warn" role="status">
          <span className="alert-icon"><Icon name="alert" size={18} /></span>
          <div className="alert-body"><strong>Cảnh báo tồn thấp</strong>{low.slice(0, 8).map((p) => p.sku).join(', ')}{low.length > 8 ? ` (+${low.length - 8})` : ''}</div>
        </div>
      )}

      <div className="split-main-side">
        <SectionCard title="Tồn kho hiện tại" desc="Từ /api/products. Cột tồn màu đỏ khi chạm ngưỡng cảnh báo.">
          <DataTable caption="Tồn kho hiện tại"
            columns={[
              { key: 'sku', head: 'SKU', render: (p) => <code>{p.sku}</code> },
              { key: 'name', head: 'Tên' },
              { key: 'stock', head: 'Tồn', align: 'right', render: (p) => Number(p.stock) <= Number(p.stock_alert) ? <StatusBadge value={'tồn ' + p.stock} tone="err" /> : <b className="num-tight">{p.stock}</b> },
              { key: 'alert', head: 'Ngưỡng', align: 'right', render: (p) => p.stock_alert },
            ]}
            rows={stock} keyOf={(p) => p.sku}
            empty={{ title: 'Chưa có sản phẩm', hint: 'Kho liên hệ IT nếu API trống bất thường.' }} />
        </SectionCard>

        <div className="stack">
          <SectionCard title="Phân bố tồn kho" desc="Top SKU theo số lượng tồn.">
            <BarList items={distribution} valueFmt={(v) => v.toLocaleString('vi-VN')} />
          </SectionCard>

          <SectionCard title="Nhập / Xuất kho" desc="Mọi thao tác đều xác nhận SKU, số lượng và loại giao dịch trước khi gửi.">
            <form className="row" onSubmit={(e) => e.preventDefault()}>
              <FormField label="SKU"><input className="input" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU" /></FormField>
              <FormField label="Số lượng"><input className="input" style={{ width: 110 }} value={qty} onChange={(e) => setQty(e.target.value)} type="number" min="1" /></FormField>
              <span className="btn-row" style={{ marginBottom: 8 }}>
                <button type="button" className="btn" disabled={m.busy || !sku.trim()} onClick={() => setConfirm({ kind: 'in', payload: { sku: sku.trim(), qty } })}>Nhập kho</button>
                <button type="button" className="btn ghost" disabled={m.busy || !sku.trim()} onClick={() => setConfirm({ kind: 'out', payload: { sku: sku.trim(), qty } })}>Xuất kho</button>
              </span>
            </form>
          </SectionCard>

          <SectionCard title="Tạo đơn mua" desc="PO mới ở trạng thái nháp, duyệt theo workflow backend.">
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (!poCode.trim()) { toast('Nhập mã PO', 'err'); return; } setConfirm({ kind: 'po', payload: { code: poCode.trim(), amt: poAmt } }); }}>
              <FormField label="Mã PO"><input className="input" value={poCode} onChange={(e) => setPoCode(e.target.value)} placeholder="mã PO" /></FormField>
              <FormField label="Giá trị"><input className="input" style={{ width: 140 }} value={poAmt} onChange={(e) => setPoAmt(e.target.value)} type="number" min="0" placeholder="amount" /></FormField>
              <button className="btn" type="submit" disabled={m.busy}>Tạo PO</button>
            </form>
          </SectionCard>
        </div>
      </div>

      <div className="split-2">
        <SectionCard title="Vận đơn" desc="Chỉ chuyển pending → shipping → done theo state machine backend.">
          <DataTable
            columns={[
              { key: 'id', head: 'ID', align: 'right' },
              { key: 'order_id', head: 'Đơn' },
              { key: 'status', head: 'Trạng thái', render: (s) => <StatusBadge value={s.status} /> },
              { key: 'act', head: '', render: (s) => {
                const next = s.status === 'pending' ? 'shipping' : s.status === 'shipping' ? 'done' : null;
                return next ? <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => setConfirm({ kind: 'ship', payload: { ...s, next } })}>→ {next}</button> : '—';
              } },
            ]}
            rows={ships} keyOf={(s) => s.id} pageSize={10}
            empty={{ title: 'Chưa có vận đơn', hint: 'Đơn mới tạo sẽ sinh shipment tại đây.' }} />
        </SectionCard>

        <SectionCard title="Đơn mua hàng" desc="Nhập hàng tăng tồn kho theo items backend trả về.">
          <DataTable
            columns={[
              { key: 'code', head: 'Mã', render: (p) => <b>{p.code}</b> },
              { key: 'amount', head: 'Số tiền', align: 'right', render: (p) => fmtVND(p.amount) },
              { key: 'status', head: 'Trạng thái', render: (p) => <StatusBadge value={p.status} /> },
              { key: 'act', head: '', render: (p) => <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => setConfirm({ kind: 'receive', payload: p })}>Nhập hàng</button> },
            ]}
            rows={pos} keyOf={(p) => p.id} pageSize={10}
            empty={{ title: 'Chưa có PO', hint: 'Tạo PO đầu tiên bằng form phía trên.' }} />
        </SectionCard>
      </div>

      <ConfirmDialog open={!!confirm}
        title={confirm?.kind === 'in' ? 'Xác nhận nhập kho?' : confirm?.kind === 'out' ? 'Xác nhận xuất kho?' : confirm?.kind === 'ship' ? 'Chuyển trạng thái vận đơn?' : confirm?.kind === 'po' ? 'Xác nhận tạo PO?' : 'Xác nhận receive PO?'}
        body={confirm?.kind === 'in' || confirm?.kind === 'out' ? `${confirm?.kind === 'in' ? 'Nhập' : 'Xuất'} ${confirm?.payload.qty} × ${confirm?.payload.sku}?` : confirm?.kind === 'ship' ? `Vận đơn #${confirm?.payload.id} → ${confirm?.payload.next}?` : confirm?.kind === 'po' ? `Tạo PO ${confirm?.payload.code} — ${fmtVND(confirm?.payload.amt || 0)}?` : `Receive PO ${confirm?.payload.code}? Tồn kho sẽ tăng theo items backend trả về.`}
        confirmLabel="Xác nhận" busy={m.busy} onCancel={() => setConfirm(null)}
        onConfirm={() => m.run(confirm.kind, confirm.payload).catch((e) => toast(friendlyErr(e), 'err'))} />
    </>
  );
}
