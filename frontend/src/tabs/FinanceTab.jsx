import { useState } from 'react';
import { api, fmtVND, timeLeft, uuid, apiUpload } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { useUnconfirmedRequest } from '../hooks/useUnconfirmedRequest.js';
import { ConfirmDialog, DataTable, ErrorState, FormField, LoadingState, PageHeader, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// Finance: công nợ, thanh toán, đối soát, sao kê. Toàn bộ logic nghiệp vụ giữ nguyên.
async function loadFinance({ signal, previous } = {}) {
  const sections = await readSections({
    debts: api('/api/debts', { signal }),
    txs: api('/api/transactions', { signal }),
    held: api('/api/unallocated-payments', { signal }),
  }, previous);
  return {
    ...sections,
    debts: sections.debts ?? [],
    txs: sections.txs ?? [],
    held: sections.held ?? [],
  };
}

const remainOf = (d) => d.status === 'cancelled' ? 0 : Number(d.amount || 0) - Number(d.paid || 0);
const sum = (rows, f) => rows.reduce((s, r) => s + Number(f(r) || 0), 0);

export default function FinanceTab({ toast, unconfirmedRequests }) {
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(loadFinance, []);
  const [kpi, setKpi] = useState(null);
  const [debtId, setDebtId] = useState('');
  const [amt, setAmt] = useState('');
  const [method, setMethod] = useState('cash');
  const [csvOut, setCsvOut] = useState('');
  const [uploading, setUploading] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const payment = useUnconfirmedRequest(unconfirmedRequests, 'payment');
  const [refundRefs,setRefundRefs] = useState({});
  const [manualOrder, setManualOrder] = useState({}); // txId -> orderId text

  const m = useMutation(async (kind, payload) => {
    if (kind === 'payment') {
      const result = await payment.submit(payload, (original) => api('/api/payments', {
        method: 'POST', headers: { 'Idempotency-Key': original.idem },
        body: JSON.stringify({ debt_id: Number(original.debtId), amount: Number(original.amt), method: original.method }),
      }));
      toast(`Đã ghi khoản thanh toán${result?.id != null ? ` #${result.id}` : ''} cho khoản nợ #${payload.debtId}`, 'ok');
      setDebtId(''); setAmt('');
    } else if (kind === 'remind') {
      const r = await api('/api/debts/' + payload.id + '/remind', { method: 'POST' });
      toast('Đã gửi nhắc nợ: ' + (r.sent_date || 'xong'), 'ok');
    } else if (kind === 'remind-all') {
      const r = await api('/api/debts/remind-all', { method: 'POST' });
      toast('Nhắc nợ xong: đã gửi ' + r.sent + '/' + r.total, 'ok');
    } else if (kind === 'reconcile') {
      const r = await api('/api/reconcile/run', { method: 'POST' });
      toast('Đối soát xong: đã khớp ' + r.matched + '/' + r.total, 'ok');
    } else if (kind === 'match') {
      await api('/api/transactions/' + payload.txId + '/match', { method: 'POST', body: JSON.stringify({ order_id: Number(payload.orderId) }) });
      toast('Đã ghép giao dịch vào đơn ' + payload.orderId, 'ok');
    } else if (kind === 'allocate-held') {
      const result = await api('/api/unallocated-payments/' + payload.id + '/allocate', { method: 'POST', body: JSON.stringify({ order_id: Number(payload.orderId) }) });
      toast(result.refund_queued ? 'Chờ hoàn phần dư ' + fmtVND(result.refund_queued) : 'Đã phân bổ khoản tiền chờ', 'ok');
    } else if (kind === 'refund-held') {
      await api('/api/unallocated-payments/' + payload.id + '/mark-refunded', { method: 'POST', body: JSON.stringify({refund_ref:payload.reference}) });
      toast('Đã đánh dấu hoàn khoản tiền chờ', 'ok');
    }
    setKpi(null);
    setConfirm(null);
    reload();
  });

  async function loadKpi() {
    setKpi(null);
    try { setKpi(await api('/api/finance/kpis')); } catch (e) { toast(friendlyErr(e), 'err'); }
  }

  async function uploadCsv(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) { toast('Chọn file CSV trước', 'err'); return; }
    setUploading(true);
    try {
      const fd = new FormData(); fd.append('file', f);
      const out = await apiUpload('/api/transactions/import-csv', fd);
      const skipped = out.skipped ?? 0, invalid = out.invalid ?? 0, total = out.total ?? out.imported ?? 0;
      setCsvOut(`Kết quả nhập: ${out.imported} dòng mới / bỏ qua ${skipped}${invalid ? ' / không hợp lệ ' + invalid : ''} / tổng ${total}`);
      toast('Nhập sao kê xong', 'ok');
      reload();
    } catch (err) { toast(friendlyErr(err), 'err'); } finally { setUploading(false); }
  }

  if (loading && !data) return (<><PageHeader title="Tài chính" desc="Đang tải công nợ và giao dịch…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Tài chính" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const { debts, txs, held } = data;
  const recv = debts.filter((x) => x.type === 'receivable');
  const paya = debts.filter((x) => x.type === 'payable');
  const unmatched = txs.filter((x) => x.status === 'unmatched');
  const heldList = (held || []).filter((h) => ['held', 'refund_queued'].includes(String(h.status)));
  const blocked = confirm && (refreshing || !!error ||
    (confirm.kind === 'match' && (data.errors[1] || !unmatched.some(x => x.id === confirm.payload.txId))) ||
    (['allocate-held', 'refund-held'].includes(confirm.kind) && (data.errors[2] || !heldList.some(x => x.id === confirm.payload.id))) ||
    (['payment', 'remind', 'remind-all'].includes(confirm.kind) && data.errors[0] && !payment.pending));
  const arTotal = sum(recv, remainOf);
  const apTotal = sum(paya, remainOf);

  const openPayment = () => {
    m.setError(null);
    setConfirm({ kind: 'payment', payload: { debtId, amt, method, idem: uuid() } });
  };

  return (
    <>
      <PageHeader
        updatedAt={lastUpdated} stale={stale}
        title="Tài chính"
        eyebrow="Finance Workspace"
        desc="Công nợ, thanh toán, đối soát và nhập sao kê. Thanh toán là nghiệp vụ ghi sổ — luôn xác nhận trước khi gửi."
        actions={(
          <span className="btn-row">
            <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => setConfirm({kind:'remind-all'})}>Nhắc tất cả</button>
            <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => setConfirm({kind:'reconcile'})}>Chạy đối soát</button>
            <button type="button" className="btn small ghost" onClick={loadKpi}>Chỉ số</button>
            <button type="button" className="btn small ghost" onClick={reload} disabled={refreshing}><Icon name="refresh" size={14} />{refreshing ? 'Đang tải…' : 'Tải lại'}</button>
          </span>
        )}
      />

      {error && <ErrorState error={error} onRetry={reload} />}
      {stale && <p className="alert warn" role="status">Một số khoản chưa cập nhật. Hãy tải lại trước khi ghi sổ.</p>}
      {!data?.errors?.some(Boolean) && (
      <div className="stat-strip" aria-label="Tóm tắt sổ công nợ">
        <div className="stat-box"><span>Phải thu còn lại</span><b>{fmtVND(arTotal)}</b><em>{recv.length} khoản</em></div>
        <div className="stat-box"><span>Phải trả còn lại</span><b>{fmtVND(apTotal)}</b><em>{paya.length} khoản</em></div>
        <div className="stat-box"><span>Tiền chờ phân bổ</span><b>{fmtVND(sum(heldList, (h) => h.amount))}</b><em>{heldList.length} khoản</em></div>
        <div className="stat-box"><span>Giao dịch chưa khớp</span><b>{unmatched.length}</b><em>cần đối soát</em></div>
        {kpi && <div className="stat-box"><span>DSO</span><b>{kpi.dso != null ? kpi.dso + ' ngày' : '—'}</b><em>số ngày thu tiền bình quân</em></div>}
      </div>

      )}
      {kpi && (
        <div className="kpis">
          <div className="kpi"><div className="kpi-top"><span className="kpi-label">Công nợ phải thu (AR)</span><span className="kpi-icon"><Icon name="finance" size={15} /></span></div><div className="kpi-value">{kpi.ar == null ? '—' : fmtVND(kpi.ar)}</div></div>
          <div className="kpi"><div className="kpi-top"><span className="kpi-label">DSO</span><span className="kpi-icon"><Icon name="clock" size={15} /></span></div><div className="kpi-value">{kpi.dso != null ? kpi.dso + ' ngày' : '—'}</div></div>
          <div className="kpi"><div className="kpi-top"><span className="kpi-label">Thu</span><span className="kpi-icon"><Icon name="arrowDown" size={15} /></span></div><div className="kpi-value">{kpi.thu == null ? '—' : fmtVND(kpi.thu)}</div></div>
          <div className="kpi"><div className="kpi-top"><span className="kpi-label">Chi</span><span className="kpi-icon"><Icon name="arrowUp" size={15} /></span></div><div className="kpi-value">{kpi.chi == null ? '—' : fmtVND(kpi.chi)}</div></div>
        </div>
      )}

      <div className="split-2">
        <SectionCard title="Công nợ phải thu" desc="Nhắc nợ gửi một lần, không tự gửi lại.">
          <DataTable detailTitle="Khoản phải thu" caption="Các khoản phải thu gần nhất"
            columns={[
              { key: 'id', head: 'Mã nợ', align: 'right' },
              { key: 'order_id', head: 'Đơn' },
              { key: 'amount', head: 'Tổng nợ', align: 'right', render: (d) => fmtVND(d.amount) },
              { key: 'remain', sortValue: remainOf, head: 'Còn lại', align: 'right', render: (d) => <b>{fmtVND(remainOf(d))}</b> },
              { key: 'due_date', head: 'Hạn trả', render: (d) => (d.due_date || '—') + (d.due_date ? ' · ' + timeLeft(d.due_date) : '') },
              { key: 'status', head: 'Trạng thái', render: (d) => <StatusBadge value={d.status} /> },
              { key: 'act', head: '', render: (d) => <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => setConfirm({ kind: 'remind', payload: d })}>Nhắc nợ</button> },
            ]}
            rows={recv} pageSize={30} keyOf={(d) => d.id}
            empty={data.errors[0] ? <ErrorState error={data.errors[0]} onRetry={reload} /> : { title: 'Không có công nợ phải thu', hint: 'Đơn mới tạo sẽ sinh khoản phải thu tại đây.' }} />
        </SectionCard>

        <SectionCard title="Công nợ phải trả" desc="Các khoản phải trả nhà cung cấp / chi phí.">
          <DataTable detailTitle="Khoản phải trả" caption="Các khoản phải trả gần nhất"
            columns={[
              { key: 'id', head: 'Mã nợ', align: 'right' },
              { key: 'order_id', head: 'Đơn' },
              { key: 'amount', head: 'Tổng nợ', align: 'right', render: (d) => fmtVND(d.amount) },
              { key: 'paid', head: 'Đã trả', align: 'right', render: (d) => fmtVND(d.paid) },
              { key: 'remain', sortValue: remainOf, head: 'Còn lại', align: 'right', render: (d) => <b>{fmtVND(remainOf(d))}</b> },
              { key: 'status', head: 'Trạng thái', render: (d) => <StatusBadge value={d.status} /> },
            ]}
            rows={paya} pageSize={30} keyOf={(d) => d.id}
            empty={data.errors[0] ? <ErrorState error={data.errors[0]} onRetry={reload} /> : { title: 'Không có công nợ phải trả' }} />
        </SectionCard>
      </div>

      <SectionCard title="Ghi khoản thanh toán" desc="Kiểm tra khoản nợ, số tiền và phương thức trước khi ghi sổ.">
        {payment.pending && <div className="alert warn" role="status"><div className="alert-body">{payment.sending ? 'Đang gửi thanh toán' : 'Chưa xác nhận kết quả thanh toán'} cho khoản nợ #{payment.pending.debtId}.</div>
          <button type="button" className="btn small ghost" disabled={m.busy || payment.sending} onClick={() => setConfirm({ kind: 'payment', payload: payment.pending })}>Xem lại khoản thanh toán đang chờ</button></div>}
        <form onSubmit={(e) => { e.preventDefault(); if (!payment.pending && debtId && amt) openPayment(); }}>
          <fieldset className="row workspace-fieldset" disabled={!!payment.pending || m.busy}>
          <FormField label="Mã khoản nợ" htmlFor="pay-debt"><input id="pay-debt" className="input" value={debtId} onChange={(e) => setDebtId(e.target.value)} placeholder="Mã khoản nợ" type="number" min="1" required /></FormField>
          <FormField label="Số tiền (VND)" htmlFor="pay-amt"><input id="pay-amt" className="input" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="Số tiền" type="number" min="1" required /></FormField>
          <FormField label="Phương thức" htmlFor="pay-method"><select id="pay-method" className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Tiền mặt</option><option value="bank">Ngân hàng</option><option value="ewallet">Ví điện tử</option></select></FormField>
          <button className="btn" type="submit" disabled={m.busy}>Ghi khoản thanh toán</button>
          </fieldset>
        </form>
      </SectionCard>

      <SectionCard title="Tiền chờ phân bổ" desc="Để xác nhận hoàn, nhập mã giao dịch chi có cùng số tiền và ghi mã khoản gốc trong nội dung sao kê.">
        <DataTable detailTitle="Tiền chờ phân bổ" caption="Khoản tiền chờ phân bổ"
          columns={[
            { key: 'bank_ref', head: 'Mã ngân hàng', render: (h) => <code>{h.bank_ref}</code> },
            { key: 'amount', head: 'Số tiền', align: 'right', render: (h) => <b>{fmtVND(h.amount)}</b> },
            { key: 'status', head: 'Trạng thái', render: (h) => <StatusBadge value={h.status} /> },
            { key: 'act', head: 'Thao tác', render: (h) => (
              <span className="btn-row">
                {h.status === 'held' && <>
                  <input type="number" min="1" className="input" placeholder="Mã đơn đích" aria-label={'Mã đơn cho ' + h.bank_ref} value={manualOrder[h.id] || ''} onChange={e=>setManualOrder({...manualOrder,[h.id]:e.target.value})}/>
                  <button type="button" className="btn small ghost" disabled={m.busy || !manualOrder[h.id]} onClick={() => setConfirm({ kind: 'allocate-held', payload: { id: h.id, orderId: manualOrder[h.id], bankRef: h.bank_ref } })}>Phân bổ vào đơn</button>
                </>}
                <input className="input" aria-label={'Mã giao dịch chi hoàn ' + h.bank_ref} placeholder="Mã giao dịch chi hoàn" value={refundRefs[h.id] || ''} maxLength={128} onChange={e=>setRefundRefs({...refundRefs,[h.id]:e.target.value})}/>
                <button type="button" className="btn small ghost" disabled={m.busy || !refundRefs[h.id]?.trim()} onClick={() => setConfirm({kind:'refund-held',payload:{id:h.id,bankRef:h.bank_ref,reference:refundRefs[h.id].trim()}})}>Đối chiếu hoàn tiền</button>
              </span>
            ) },
          ]}
          rows={heldList} keyOf={(h) => h.id}
          empty={data.errors[2] ? <ErrorState error={data.errors[2]} onRetry={reload} /> : { title: 'Không có tiền chờ phân bổ' }} />

      </SectionCard>

      <div className="split-2">
        <SectionCard title="Nhập sao kê ngân hàng" desc="Tải lên file sao kê định dạng bảng (CSV).">
          <div className="row">
            <FormField label="File sao kê"><input className="input" type="file" accept=".csv" onChange={uploadCsv} disabled={uploading} aria-label="Chọn file sao kê" /></FormField>
            {uploading && <span className="muted">Đang tải lên…</span>}
          </div>
          {csvOut && <div className="alert ok" role="status"><span className="alert-icon"><Icon name="check" size={18} /></span><div className="alert-body">{csvOut}</div></div>}
        </SectionCard>

        <SectionCard title="Giao dịch chưa đối soát" desc="Ghép tay vào đơn khi đối soát tự động chưa khớp.">
          <DataTable detailTitle="Chi tiết giao dịch"
            columns={[
              { key: 'bank_ref', head: 'Mã ngân hàng', render: (x) => <code>{x.bank_ref}</code> },
              { key: 'amount', head: 'Số tiền', align: 'right', render: (x) => fmtVND(x.amount) },
              { key: 'content', head: 'Nội dung' },
              { key: 'act', head: 'Thao tác', render: (x) => Number(x.amount) < 0 ? 'Khoản chi' : (
                <span className="btn-row">
                  <input aria-label={`Mã đơn cho giao dịch ${x.bank_ref}`} className="input" style={{ width: 110, minHeight: 32 }} type="number" min="1" placeholder="Mã đơn" value={manualOrder['tx' + x.id] || ''} onChange={(e) => setManualOrder((s) => ({ ...s, ['tx' + x.id]: e.target.value }))} />
                  <button type="button" className="btn small ghost" disabled={m.busy || !manualOrder['tx' + x.id]} onClick={() => setConfirm({ kind: 'match', payload: { txId: x.id, orderId: manualOrder['tx' + x.id], bankRef: x.bank_ref } })}>Ghép</button>
                </span>
              ) },
            ]}
            rows={unmatched} keyOf={(x) => x.id || x.bank_ref}
            empty={data.errors[1] ? <ErrorState error={data.errors[1]} onRetry={reload} /> : { title: 'Không có giao dịch chưa đối soát', hint: 'Mọi giao dịch đã được đối soát.' }} />
        </SectionCard>
      </div>

      <ConfirmDialog open={!!confirm} disabled={Boolean(blocked)}
        title={confirm?.kind === 'payment' ? 'Xác nhận ghi khoản thanh toán?' : confirm?.kind === 'remind' ? 'Gửi nhắc nợ?' : confirm?.kind === 'match' ? 'Xác nhận ghép giao dịch?' : confirm?.kind === 'allocate-held' ? 'Xác nhận phân bổ tiền chờ?' : confirm?.kind === 'refund-held' ? 'Xác nhận đã hoàn tiền chờ?' : 'Xác nhận?'}
        body={
          blocked ? 'Đang cập nhật hoặc dữ liệu đã thay đổi. Hãy kiểm tra lại trước khi xác nhận.'
          : confirm?.kind === 'reconcile' ? 'Đối chiếu các giao dịch chưa khớp với đơn hàng theo quy tắc hiện tại?'
          : confirm?.kind === 'remind-all' ? 'Gửi nhắc nợ cho tất cả khoản đủ điều kiện trong phạm vi của bạn?'
          : confirm?.kind === 'payment' ? `Khoản nợ #${confirm.payload.debtId} — ${fmtVND(confirm.payload.amt)} qua ${confirm.payload.method === 'cash' ? 'tiền mặt' : confirm.payload.method === 'bank' ? 'ngân hàng' : 'ví điện tử'}?`
          : confirm?.kind === 'remind' ? `Nhắc khoản nợ #${confirm.payload.id} (còn lại ${fmtVND(remainOf(confirm.payload))})?`
          : confirm?.kind === 'match' ? `Ghép giao dịch ${confirm.payload.bankRef} vào đơn #${confirm.payload.orderId}?`
          : confirm?.kind === 'allocate-held' ? `Phân bổ khoản chờ ${confirm.payload.bankRef} vào đơn #${confirm.payload.orderId}?`
          : confirm?.kind === 'refund-held' ? `Ghép khoản ${confirm.payload.bankRef} với giao dịch chi ${confirm.payload.reference}?`
          : ''}
        confirmLabel={confirm?.kind === 'payment' ? 'Ghi thanh toán' : confirm?.kind === 'remind' ? 'Gửi nhắc nợ' : 'Xác nhận'}
        busy={m.busy} onCancel={() => setConfirm(null)}
        onConfirm={() => m.run(confirm.kind, confirm.payload).catch((e) => toast(friendlyErr(e), 'err'))} />
    </>
  );
}
