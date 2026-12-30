import { useLinkedRows } from '../hooks/useLinkedRows.js';
import { useState } from 'react';
import { api, fmtVND, wholeVND, sumVND, timeLeft, uuid, apiUpload } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { useUnconfirmedRequest } from '../hooks/useUnconfirmedRequest.js';
import { ConfirmDialog, DataTable, ErrorState, FormField, LoadingState, KpiCard, PageHeader, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// Finance: công nợ, thanh toán, đối soát, sao kê. Toàn bộ logic nghiệp vụ giữ nguyên.
async function loadFinance(canPayExpense, { signal, previous, events } = {}) {
  const sections = await readSections({
    debts: () => api('/api/debts', { signal }),
    txs: () => api('/api/transactions', { signal }),
    held: () => api('/api/unallocated-payments', { signal }),
    kpi: () => api('/api/finance/kpis', { signal }),
    expenses: canPayExpense ? () => api('/api/expenses', { signal }) : null,
  }, previous, events, {expenses:['expense','payment','approval'], kpi:['order','approval','debt','payment','transaction'], debts:['debt','order','approval','payment'], txs:['order','approval','payment','transaction'], held:['order','payment','transaction']});
  return {
    ...sections,
    debts: sections.debts ?? [],
    txs: sections.txs ?? [],
    held: sections.held ?? [],
  };
}

const remainOf = d => {
  if (d.status === 'cancelled') return 0n;
  if (d.remain != null) return wholeVND(d.remain);
  const amount = wholeVND(d.amount), paid = wholeVND(d.paid);
  return amount == null || paid == null ? null : amount - paid;
};
const aging = { key: 'bucket', head: 'Tuổi nợ', render: d => d.bucket === 'overdue' ? 'Quá hạn 1–30 ngày'
  : d.bucket ? <StatusBadge value={d.bucket} /> : '—' };
const unknownCommit = error => ['COMMIT_UNKNOWN', 'UNKNOWN_COMMIT'].includes(error?.code);
const requiresReview = new Set(['reconcile', 'match', 'allocate-held', 'refund-held']);
const sameId = (a, b) => String(a) === String(b);
const paymentTarget = p => p.expenseId != null ? 'Chi phí #' + p.expenseId : 'Khoản nợ #' + p.debtId;
const debtVersion = row => row && JSON.stringify([row.code, row.type, row.status, String(row.customer_id), String(row.order_id),
  String(row.amount), String(row.paid), String(row.remain)]);

export default function FinanceTab({ toast, unconfirmedRequests, permissions }) {
  const canPay = !permissions || permissions.includes('payments.write');
  const canPayExpense = canPay && !!permissions?.includes('finance.read');
  const [expenseMode, setExpenseMode] = useState(false);
  const canRemind = !permissions || permissions.includes('debts.write');
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(ctx => loadFinance(canPayExpense, ctx), [canPayExpense]);
  const kpi = data?.kpi;
  const [debtId, setDebtId] = useState('');
  const [amt, setAmt] = useState('');
  const [method, setMethod] = useState('cash');
  const [csvOut, setCsvOut] = useState('');
  const [uploading, setUploading] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [reconciliation, setReconciliation] = useState(null);
  const payment = useUnconfirmedRequest(unconfirmedRequests, 'payment');
  const review = useUnconfirmedRequest(unconfirmedRequests, 'finance-reconciliation');
  const [refundRefs,setRefundRefs] = useState({});
  const [manualOrder, setManualOrder] = useState({}); // txId -> orderId text

  const m = useMutation(async (kind, payload) => {
    const sendForReview = (path, body) => review.submit({ kind, payload, bankRef: payload.bankRef, started: Date.now(), path, body }, original =>
      api(original.path, { method: 'POST', body: JSON.stringify(original.body) }),
      error => error.status >= 400 && error.status < 500 && !unknownCommit(error));
    if (kind === 'payment') {
      const result = await payment.submit(payload, (original) => api('/api/payments', {
        method: 'POST', headers: { 'Idempotency-Key': original.idem },
        body: JSON.stringify({ debt_id: original.debtId, expense_id: original.expenseId, amount: original.amt, method: original.method }),
      }));
      toast(`Đã ghi khoản thanh toán${result?.id != null ? ` #${result.id}` : ''} cho ${paymentTarget(payload)}`, 'ok');
      setDebtId(''); setAmt('');
    } else if (kind === 'remind') {
      const r = await api('/api/debts/' + payload.id + '/remind', { method: 'POST' });
      toast('Đã gửi nhắc nợ: ' + (r.sent_date || 'xong'), 'ok');
    } else if (kind === 'remind-all') {
      const r = await api('/api/debts/remind-all', { method: 'POST' });
      toast('Nhắc nợ xong: đã gửi ' + r.sent + '/' + r.total, 'ok');
    } else if (kind === 'reconcile') {
      const r = await sendForReview('/api/reconcile/run', { afterId: payload.afterId, limit: 100 });
      setReconciliation(r);
    } else if (kind === 'match') {
      await sendForReview('/api/transactions/' + payload.txId + '/match', { order_id: payload.orderId });
      toast('Đã ghép giao dịch vào đơn ' + payload.orderId, 'ok');
    } else if (kind === 'allocate-held') {
      const result = await sendForReview('/api/unallocated-payments/' + payload.id + '/allocate', { order_id: payload.orderId });
      toast(result.refund_queued ? 'Chờ hoàn phần dư ' + fmtVND(result.refund_queued) : 'Đã phân bổ khoản tiền chờ', 'ok');
    } else if (kind === 'refund-held') {
      await sendForReview('/api/unallocated-payments/' + payload.id + '/mark-refunded', { refund_ref: payload.reference });
      toast('Đã đánh dấu hoàn khoản tiền chờ', 'ok');
    }
    setConfirm(null);
    reload();
  });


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

  const debts = useLinkedRows('debts', data?.debts, toast, lastUpdated);
  if (loading && !data) return (<><PageHeader title="Tài chính" desc="Đang tải công nợ và giao dịch…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Tài chính" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const { txs, held } = data;
  const expenses = canPayExpense && Array.isArray(data.expenses) ? data.expenses : [];
  const payableExpenses = expenses.filter(row => !['done','cancelled','rejected'].includes(row.status) && remainOf(row) > 0n);
  const paymentRow = p => p.expenseId != null ? payableExpenses.find(e => sameId(e.id, p.expenseId))
    : debts.find(d => sameId(d.id, p.debtId));
  const recv = debts.filter((x) => x.type === 'receivable');
  const paya = debts.filter((x) => x.type === 'payable');
  const refunds = held.filter(row => row.status === 'refunded');
  const debits = new Map();
  if (!error && !data.errors[1] && !data.errors[2]) {
    for (const tx of txs) {
      const amount = wholeVND(tx.amount);
      if (tx.status !== 'matched' || amount == null || amount >= 0n) continue;
      for (const ref of new Set(String(tx.content || '').split(/[\s,;]+/).filter(Boolean))) {
        const key = JSON.stringify([ref, String(-amount), String(tx.matched_order_id)]);
        debits.set(key, debits.has(key) ? null : tx.bank_ref);
      }
    }
  }
  function refundReference(row) {
    const ref = debits.get(JSON.stringify([row.bank_ref, String(wholeVND(row.amount)), String(row.order_id)]));
    return ref && row.note?.startsWith(`Hoàn theo chứng từ ${ref} (`) ? ref : null;
  }
  const allocations = txs.flatMap(row => (row.allocations || []).map(payment => ({ ...payment, bank_ref: row.bank_ref })));
  const unmatched = txs.filter((x) => x.status === 'unmatched');
  const heldList = (held || []).filter((h) => ['held', 'refund_queued'].includes(String(h.status)));
  const blocked = confirm && (refreshing || !!error ||
    (confirm.kind.startsWith('remind') ? !canRemind : !canPay) ||
    (requiresReview.has(confirm.kind) && review.pending && !confirm.replay) ||
    (confirm.kind === 'payment' && confirm.payload.expenseId != null && (!canPayExpense || (!confirm.replay && data.errors[4]))) ||
    (confirm.kind === 'payment' && !payment.pending && !confirm.replay &&
      debtVersion(paymentRow(confirm.payload)) !== confirm.version) ||
    (confirm.kind === 'remind' && !recv.some(d => sameId(d.id, confirm.payload.id) && remainOf(d) === remainOf(confirm.payload) && remainOf(d) > 0n)) ||
    (confirm.kind === 'match' && !confirm.replay && (data.errors[1] || !unmatched.some(x => sameId(x.id, confirm.payload.txId) && x.bank_ref === confirm.payload.bankRef && wholeVND(x.amount) === wholeVND(confirm.payload.amount)))) ||
    (['allocate-held', 'refund-held'].includes(confirm.kind) && !confirm.replay && (data.errors[2] || !heldList.some(x => sameId(x.id, confirm.payload.id) &&
        x.status === confirm.payload.status && x.bank_ref === confirm.payload.bankRef && wholeVND(x.amount) === wholeVND(confirm.payload.amount)))) ||
    (['payment', 'remind', 'remind-all'].includes(confirm.kind) && confirm.payload?.expenseId == null && data.errors[0] && !payment.pending));
  const arTotal = sumVND(recv, remainOf);
  const apTotal = sumVND(paya, remainOf);

  const openPayment = () => {
    m.setError(null);
    const target = expenseMode ? { expenseId:debtId } : { debtId };
    const debt = paymentRow(target);
    if (!/^[1-9]\d*$/.test(debtId) || !/^[1-9]\d*$/.test(amt) ||
        !Number.isSafeInteger(Number(amt)) || (expenseMode && (!debt || data.errors[4])) ||
        (debt && (remainOf(debt) == null || wholeVND(amt) > remainOf(debt)))) {
      toast(expenseMode ? 'Kiểm tra chi phí và số tiền còn lại.' : 'Kiểm tra mã khoản nợ và số tiền còn lại.', 'err');
      return;
    }
    setConfirm({ kind: 'payment', version: debtVersion(debt), payload: { ...target, amt, method, idem: uuid() } });
  };

  return (
    <>
      <PageHeader
        shortcuts={[
          ['finance-ar', 'Phải thu'],
          ['finance-ap', 'Phải trả'],
          canPay && ['finance-record', 'Thanh toán'],
          ['finance-held', 'Chờ phân bổ'],
          canPay && ['finance-import', 'Sao kê'],
          ['finance-unmatched', 'Đối soát'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Tài chính"
        eyebrow="Dòng tiền và đối soát"
        desc="Đối soát công nợ và sao kê. Xác nhận khoản thanh toán trước khi ghi sổ."
        actions={(
          <span className="btn-row">
            {canRemind && <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => setConfirm({kind:'remind-all'})}>Nhắc tất cả</button>}
            {canPay && <button type="button" className="btn small ghost" disabled={m.busy || !!review.pending}
              onClick={() => setConfirm({ kind: 'reconcile', payload: { afterId: reconciliation?.next ?? 0 } })}>
              {reconciliation?.next != null ? 'Đối soát lô tiếp theo' : 'Chạy đối soát'}
            </button>}
            <RefreshButton onRefresh={reload} busy={refreshing} />
          </span>
        )}
      />

      {error && <ErrorState error={error} onRetry={reload} />}
      {canPay && review.pending && !review.sending && <div className="alert warn" role="status">
        <div className="alert-body">Chưa xác nhận kết quả đối soát{review.pending.bankRef ? ` cho giao dịch ${review.pending.bankRef}` : ''}. Tải lại và kiểm tra sao kê trước khi đối soát tiếp.</div>
        <button type="button" className="btn small ghost" disabled={refreshing} onClick={reload}>Tải lại sao kê</button>
        {review.pending.payload && review.pending.kind !== 'reconcile' &&
          <button type="button" className="btn small ghost" disabled={m.busy || refreshing}
            onClick={() => setConfirm({ kind: review.pending.kind, payload: review.pending.payload, replay: true })}>Xem lại giao dịch đang chờ</button>}
        <button type="button" className="btn small ghost" disabled={refreshing || !!error || !!data.errors[1] || !!data.errors[2] || !(data.synced?.txs > review.pending.started && data.synced?.held > review.pending.started)}
          onClick={review.clear}>Đã kiểm tra sao kê</button>
      </div>}
      {canPay && reconciliation && <p className="alert" role="status">
        Đã khớp {reconciliation.matched}/{reconciliation.total} giao dịch trong lô này.
        {' '}{reconciliation.next != null ? 'Còn lô giao dịch cần kiểm tra.' : 'Đã kiểm tra hết phạm vi đối soát.'}
      </p>}
      {stale && <p className="alert warn" role="status">Một số khoản chưa cập nhật. Hãy tải lại trước khi ghi sổ.</p>}
      {!data.errors.slice(0, 3).some(Boolean) && (
      <div className="stat-strip" role="group" aria-label="Tóm tắt sổ công nợ">
        <div className="stat-box stat-amount"><span>Phải thu đã tải</span><b>{fmtVND(arTotal)}</b><em>{recv.length} khoản</em></div>
        <div className="stat-box stat-amount"><span>Phải trả đã tải</span><b>{fmtVND(apTotal)}</b><em>{paya.length} khoản</em></div>
        <div className="stat-box stat-amount"><span>Tiền giữ và chờ hoàn</span><b>{fmtVND(sumVND(heldList, (h) => h.amount))}</b><em>{heldList.length} khoản</em></div>
        <div className="stat-box" data-attention={unmatched.length || undefined}><span>Giao dịch chưa khớp</span><b>{unmatched.length}</b><em>trong danh sách đã tải</em></div>
      </div>

      )}
      {data.errors[3] && data.errors[3].status !== 403 && <ErrorState error={data.errors[3]} onRetry={reload} />}
      {kpi && (
        <div className="kpis">
          <KpiCard label="Công nợ phải thu (AR)" icon="finance" value={kpi.ar == null ? '—' : fmtVND(kpi.ar)} />
          <KpiCard label="DSO" icon="clock" value={kpi.dso != null ? kpi.dso + ' ngày' : '—'} />
          {kpi.grossRevenue30d != null && <KpiCard label="Doanh thu gộp" hint="Đơn đã duyệt từ 30 ngày trước" icon="sales" value={fmtVND(kpi.grossRevenue30d)} />}
          {kpi.refundedRevenue30d != null && <KpiCard label="Giá trị đơn hoàn" hint="Giá trị điều chỉnh doanh thu cùng kỳ" icon="finance" value={fmtVND(kpi.refundedRevenue30d)} />}
          {kpi.netRevenue30d != null && <KpiCard label="Doanh thu ròng" hint="Sau khi loại đơn hoàn cùng kỳ" icon="finance" value={fmtVND(kpi.netRevenue30d)} />}
          {kpi.refunds != null && <KpiCard label="Hoàn ghi sổ" hint="Bút toán giảm thu, chưa xác nhận chuyển tiền" icon="arrowUp" value={fmtVND(kpi.refunds)} />}
          <KpiCard label="Thu ròng đã ghi sổ" icon="arrowDown" value={kpi.thu == null ? '—' : fmtVND(kpi.thu)} />
          <KpiCard label="Chi" icon="arrowUp" value={kpi.chi == null ? '—' : fmtVND(kpi.chi)} />
        </div>
      )}

      <div className="split-2">
        <SectionCard id="finance-ar" command="Tra cứu công nợ phải thu" title="Công nợ phải thu" desc="Nhắc nợ gửi một lần, không tự gửi lại.">
          <DataTable detailTitle="Khoản phải thu" caption="Các khoản phải thu gần nhất"
            columns={[
              { key: 'id', head: 'Mã nợ', align: 'right' },
              { key: 'order_id', head: 'Đơn' },
              { key: 'amount', head: 'Tổng nợ', align: 'right', render: (d) => fmtVND(d.amount) },
              aging,
              { key: 'remain', sortValue: remainOf, head: 'Còn lại',
                detailAction: (row, close) => canPay && !stale && !payment.pending && remainOf(row) > 0n &&
                  <button type="button" className="btn small" onClick={() => {
                    close(); setDebtId(String(row.id)); setAmt(String(remainOf(row)));
                    requestAnimationFrame(() => document.getElementById('pay-debt')?.focus());
                  }}>Điền vào phiếu thanh toán</button>, align: 'right', render: (d) => <b>{fmtVND(remainOf(d))}</b> },
              { key: 'due_date', head: 'Hạn trả', render: (d) => (d.due_date || '—') + (d.due_date ? ' · ' + timeLeft(d.due_date) : '') },
              { key: 'status', head: 'Trạng thái', render: (d) => <StatusBadge value={d.status} /> },
              { key: 'act', head: '', render: (d) => canRemind && <button type="button" className="btn small ghost" disabled={m.busy || !!data.errors[0] || remainOf(d) <= 0n} onClick={() => setConfirm({ kind: 'remind', payload: d })}>Nhắc nợ</button> },
            ]}
            breakdown={{ key: 'bucket', title: 'Tuổi nợ phải thu', type: 'bar', unit: 'khoản', updatedAt: data.synced?.debts ?? lastUpdated, stale }}
            entity="debts" rows={recv} pageSize={30} keyOf={(d) => d.id}
            empty={data.errors[0] ? <ErrorState error={data.errors[0]} onRetry={reload} /> : { title: 'Không có công nợ phải thu', hint: 'Đơn mới tạo sẽ sinh khoản phải thu tại đây.' }} />
        </SectionCard>

        <SectionCard id="finance-ap" command="Tra cứu công nợ phải trả" title="Công nợ phải trả" desc="Các khoản phải trả nhà cung cấp / chi phí.">
          <DataTable detailTitle="Khoản phải trả" caption="Các khoản phải trả gần nhất"
            columns={[
              { key: 'id', head: 'Mã nợ', align: 'right' },
              { key: 'order_id', head: 'Đơn' },
              { key: 'amount', head: 'Tổng nợ', align: 'right', render: (d) => fmtVND(d.amount) },
              { key: 'paid', head: 'Đã trả', align: 'right', render: (d) => fmtVND(d.paid) },
              aging,
              { key: 'remain', sortValue: remainOf, head: 'Còn lại',
                detailAction: (row, close) => canPay && !stale && !payment.pending && remainOf(row) > 0n &&
                  <button type="button" className="btn small" onClick={() => {
                    close(); setDebtId(String(row.id)); setAmt(String(remainOf(row)));
                    requestAnimationFrame(() => document.getElementById('pay-debt')?.focus());
                  }}>Điền vào phiếu thanh toán</button>, align: 'right', render: (d) => <b>{fmtVND(remainOf(d))}</b> },
              { key: 'status', head: 'Trạng thái', render: (d) => <StatusBadge value={d.status} /> },
            ]}
            breakdown={{ key: 'bucket', title: 'Tuổi nợ phải trả', type: 'bar', unit: 'khoản', updatedAt: data.synced?.debts ?? lastUpdated, stale }}
            entity="debts" rows={paya} pageSize={30} keyOf={(d) => d.id}
            empty={data.errors[0] ? <ErrorState error={data.errors[0]} onRetry={reload} /> : { title: 'Không có công nợ phải trả' }} />
        </SectionCard>
      </div>

      {canPay && <SectionCard id="finance-record" command="Mở phiếu thanh toán" title="Ghi khoản thanh toán" desc="Kiểm tra khoản nợ, số tiền và phương thức trước khi ghi sổ.">
        {payment.pending && <div className="alert warn" role="status"><div className="alert-body">{payment.sending ? 'Đang gửi thanh toán' : 'Chưa xác nhận kết quả thanh toán'} cho {paymentTarget(payment.pending)}.</div>
          <button type="button" className="btn small ghost" disabled={m.busy || payment.sending} onClick={() => setConfirm({ kind: 'payment', payload: payment.pending, replay: true })}>Xem lại khoản thanh toán đang chờ</button></div>}
        <form data-unsaved={!!(debtId || amt) || undefined} onSubmit={(e) => { e.preventDefault(); if (!payment.pending && debtId && amt) openPayment(); }}>
          <fieldset className="row workspace-fieldset" disabled={!!payment.pending || m.busy}>
          {canPayExpense && <FormField label="Loại thanh toán">
            <select className="input" value={expenseMode ? 'expense' : 'debt'}
              onChange={e => { setExpenseMode(e.target.value === 'expense'); setDebtId(''); setAmt(''); }}>
              <option value="debt">Công nợ</option><option value="expense">Chi phí</option>
            </select>
          </FormField>}
          {expenseMode ? <FormField label="Khoản chi" error={data.errors[4] ? friendlyErr(data.errors[4]) : undefined}>
            <select className="input" value={debtId} onChange={e => setDebtId(e.target.value)} required disabled={!!data.errors[4]}>
              <option value="">Chọn chi phí cần thanh toán</option>
              {payableExpenses.map(e => <option key={e.id} value={e.id}>#{e.id} · {e.code} · Còn {fmtVND(remainOf(e))}</option>)}
            </select>
          </FormField> : <FormField label="Mã khoản nợ" htmlFor="pay-debt"><input id="pay-debt" className="input" value={debtId} onChange={(e) => setDebtId(e.target.value)} placeholder="Mã khoản nợ" inputMode="numeric" pattern="[1-9][0-9]*" required /></FormField>}
          <FormField label="Số tiền (VND)" htmlFor="pay-amt"><input id="pay-amt" className="input" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder="Số tiền" type="number" min="1" required /></FormField>
          <FormField label="Phương thức" htmlFor="pay-method"><select id="pay-method" className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Tiền mặt</option><option value="bank">Ngân hàng</option><option value="ewallet">Ví điện tử</option></select></FormField>
          <button className="btn" type="submit" disabled={m.busy}>Ghi khoản thanh toán</button>
          </fieldset>
        </form>
      </SectionCard>}

      <SectionCard id="finance-held" command="Mở Tiền chờ phân bổ" title="Tiền chờ phân bổ" desc="Để xác nhận hoàn, nhập mã giao dịch chi có cùng số tiền và ghi mã khoản gốc trong nội dung sao kê.">
        <DataTable detailTitle="Tiền chờ phân bổ" caption="Khoản tiền chờ phân bổ"
          columns={[
            { key: 'bank_ref', head: 'Mã ngân hàng', render: (h) => <code>{h.bank_ref}</code> },
            { key: 'amount', head: 'Số tiền', align: 'right', render: (h) => <b>{fmtVND(h.amount)}</b> },
            { key: 'status', head: 'Trạng thái', render: (h) => <StatusBadge value={h.status} /> },
            { key: 'act', head: 'Thao tác', render: (h) => canPay && (
              <span className="btn-row">
                {h.status === 'held' && <>
                  <input type="number" min="1" className="input" placeholder="Mã đơn đích" aria-label={'Mã đơn cho ' + h.bank_ref} value={manualOrder[h.id] || ''} onChange={e=>setManualOrder({...manualOrder,[h.id]:e.target.value})}/>
                  <button type="button" className="btn small ghost" disabled={m.busy || !!review.pending || !manualOrder[h.id]} onClick={() => setConfirm({ kind: 'allocate-held', payload: { id: h.id, amount: h.amount, status: h.status, orderId: manualOrder[h.id], bankRef: h.bank_ref } })}>Phân bổ vào đơn</button>
                </>}
                <input className="input" aria-label={'Mã giao dịch chi hoàn ' + h.bank_ref} placeholder="Mã giao dịch chi hoàn" value={refundRefs[h.id] || ''} maxLength={128} onChange={e=>setRefundRefs({...refundRefs,[h.id]:e.target.value})}/>
                <button type="button" className="btn small ghost" disabled={m.busy || !!review.pending || !refundRefs[h.id]?.trim()} onClick={() => setConfirm({kind:'refund-held',payload:{id:h.id,amount:h.amount,status:h.status,bankRef:h.bank_ref,reference:refundRefs[h.id].trim()}})}>Đối chiếu hoàn tiền</button>
              </span>
            ) },
          ]}
          breakdown={{ key: 'status', title: 'Khoản giữ và chờ hoàn', type: 'distribution', unit: 'khoản', updatedAt: data.synced?.held ?? lastUpdated, stale }}
            rows={heldList} keyOf={(h) => h.id}
          empty={data.errors[2] ? <ErrorState error={data.errors[2]} onRetry={reload} /> : { title: 'Không có tiền chờ phân bổ' }} />

      </SectionCard>

      {refunds.length > 0 && <SectionCard id="finance-refunds" title="Lịch sử hoàn tiền chờ"
        desc="Chỉ hiện mã chi khi có một giao dịch đã ghép khớp với khoản gốc và chứng từ trong dữ liệu đã tải.">
        <DataTable rows={refunds} keyOf={row => row.id} detailTitle="Chi tiết khoản hoàn" caption="Khoản đã ghi nhận hoàn"
          columns={[
            { key: 'bank_ref', head: 'Mã khoản gốc' },
            { key: 'amount', head: 'Số tiền', align: 'right', render: row => fmtVND(row.amount) },
            { key: 'status', head: 'Chứng từ chi', render: row => refundReference(row)
              ? <StatusBadge tone="ok" value={'Đã đối chiếu · ' + refundReference(row)} />
              : <StatusBadge tone="warn" value="Chưa đủ dữ liệu đối chiếu" /> },
          ]} />
      </SectionCard>}

      <div className="split-2">
        {canPay && <SectionCard id="finance-import" command="Mở Nhập sao kê ngân hàng" title="Nhập sao kê ngân hàng" desc="Tải lên file sao kê định dạng bảng (CSV).">
          <div className="row">
            <FormField label="File sao kê"><input className="input" type="file" accept=".csv" onChange={uploadCsv} disabled={uploading} aria-label="Chọn file sao kê" /></FormField>
            {uploading && <span className="muted">Đang tải lên…</span>}
          </div>
          {csvOut && <div className="alert ok" role="status"><span className="alert-icon"><Icon name="check" size={18} /></span><div className="alert-body">{csvOut}</div></div>}
        </SectionCard>}

        <SectionCard id="finance-unmatched" command="Xem giao dịch chưa khớp" title="Giao dịch chưa đối soát" desc="Ghép tay vào đơn khi đối soát tự động chưa khớp.">
          <DataTable detailTitle="Chi tiết giao dịch"
            columns={[
              { key: 'bank_ref', head: 'Mã ngân hàng', render: (x) => <code>{x.bank_ref}</code> },
              { key: 'amount', head: 'Số tiền', align: 'right', render: (x) => fmtVND(x.amount) },
              { key: 'content', head: 'Nội dung' },
              { key: 'act', head: 'Thao tác', render: (x) => !canPay ? '—' : wholeVND(x.amount) < 0n ? 'Khoản chi' : (
                <span className="btn-row">
                  <input aria-label={`Mã đơn cho giao dịch ${x.bank_ref}`} className="input" style={{ width: 110, minHeight: 32 }} type="number" min="1" placeholder="Mã đơn" value={manualOrder['tx' + x.id] || ''} onChange={(e) => setManualOrder((s) => ({ ...s, ['tx' + x.id]: e.target.value }))} />
                  <button type="button" className="btn small ghost" disabled={m.busy || !!review.pending || !manualOrder['tx' + x.id]} onClick={() => setConfirm({ kind: 'match', payload: { txId: x.id, amount: x.amount, orderId: manualOrder['tx' + x.id], bankRef: x.bank_ref } })}>Ghép</button>
                </span>
              ) },
            ]}
            entity="transactions" rows={unmatched} keyOf={(x) => x.id || x.bank_ref}
            empty={data.errors[1] ? <ErrorState error={data.errors[1]} onRetry={reload} /> : { title: 'Không có giao dịch chưa đối soát', hint: 'Mọi giao dịch đã được đối soát.' }} />
        </SectionCard>
      </div>

      {allocations.length > 0 && <SectionCard title="Lịch sử phân bổ sao kê"
        desc="Một mã ngân hàng có thể thanh toán cho nhiều đơn. Mỗi dòng là một khoản đã ghi sổ trong phạm vi của bạn.">
        <DataTable caption="Phân bổ theo mã ngân hàng" rows={allocations} pageSize={10}
          keyOf={row => row.payment_id} detailTitle="Chi tiết phân bổ"
          columns={[
            { key: 'bank_ref', head: 'Mã ngân hàng' },
            { key: 'order_id', head: 'Mã đơn' },
            { key: 'payment_id', head: 'Bút toán' },
            { key: 'amount', head: 'Đã phân bổ', align: 'right', render: row => fmtVND(row.amount) },
          ]} />
      </SectionCard>}

      <ConfirmDialog open={!!confirm} disabled={Boolean(blocked)}
        title={confirm?.kind === 'payment' ? 'Xác nhận ghi khoản thanh toán?' : confirm?.kind === 'remind' ? 'Gửi nhắc nợ?' : confirm?.kind === 'match' ? 'Xác nhận ghép giao dịch?' : confirm?.kind === 'allocate-held' ? 'Xác nhận phân bổ tiền chờ?' : confirm?.kind === 'refund-held' ? 'Xác nhận đã hoàn tiền chờ?' : 'Xác nhận?'}
        body={
          blocked ? 'Đang cập nhật hoặc dữ liệu đã thay đổi. Hãy kiểm tra lại trước khi xác nhận.'
          : confirm?.kind === 'reconcile' ? 'Đối chiếu lô giao dịch chưa khớp với đơn hàng theo quy tắc hiện tại?'
          : confirm?.kind === 'remind-all' ? 'Gửi nhắc nợ cho tất cả khoản đủ điều kiện trong phạm vi của bạn?'
          : confirm?.kind === 'payment' ? `${payment.pending && !payment.sending ? 'Chưa xác nhận lần gửi trước. ' : ''}${paymentTarget(confirm.payload)} — ${fmtVND(confirm.payload.amt)} qua ${confirm.payload.method === 'cash' ? 'tiền mặt' : confirm.payload.method === 'bank' ? 'ngân hàng' : 'ví điện tử'}?`
          : confirm?.kind === 'remind' ? `Nhắc khoản nợ #${confirm.payload.id} (còn lại ${fmtVND(remainOf(confirm.payload))})?`
          : confirm?.kind === 'match' ? `Ghép giao dịch ${confirm.payload.bankRef} (${fmtVND(confirm.payload.amount)}) vào đơn #${confirm.payload.orderId}?`
          : confirm?.kind === 'allocate-held' ? `Phân bổ khoản chờ ${confirm.payload.bankRef} (${fmtVND(confirm.payload.amount)}) vào đơn #${confirm.payload.orderId}?`
          : confirm?.kind === 'refund-held' ? `Ghép khoản ${confirm.payload.bankRef} (${fmtVND(confirm.payload.amount)}) với giao dịch chi ${confirm.payload.reference}?`
          : ''}
        confirmLabel={confirm?.kind === 'payment' ? (payment.pending ? 'Gửi lại cùng mã giao dịch' : 'Ghi thanh toán') : confirm?.kind === 'remind' ? 'Gửi nhắc nợ' : 'Xác nhận'}
        busy={m.busy} onCancel={() => setConfirm(null)}
        onConfirm={() => !blocked && m.run(confirm.kind, confirm.payload).catch((e) => {
          if (e.name === 'AbortError') return;
          if (confirm.kind === 'payment' && unknownCommit(e)) {
            setConfirm(null);
            toast(friendlyErr(e), 'err');
            return;
          }
          if (requiresReview.has(confirm.kind) && (!(e.status >= 400 && e.status < 500) || unknownCommit(e))) {
            setConfirm(null);
            return;
          }
          toast(friendlyErr(e), 'err');
        })} />
    </>
  );
}
