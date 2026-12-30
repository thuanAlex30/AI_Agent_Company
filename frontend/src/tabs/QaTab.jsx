import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, KpiCard, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

export default function QaTab({ toast, permissions }) {
  const canWrite = !permissions || permissions.includes('qa.write');
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal }) => api('/api/qa-checks', { signal }), []);
  const [type, setType] = useState('order');
  const [ref, setRef] = useState('');
  const [res, setRes] = useState('pass');
  const [defect, setDefect] = useState('');
  const m = useMutation(async () => {
    await api('/api/qa-checks', { method: 'POST', body: JSON.stringify({ ref_type: type, ref_id: type === 'product' ? ref.trim() : Number(ref), result: res, defect: defect.trim() || null }) });
    toast('Đã ghi QA', 'ok'); setRef(''); setDefect(''); reload();
  });

  if (loading) return (<><PageHeader title="Chất lượng" desc="Đang tải lịch sử kiểm tra…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Chất lượng" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const rows = data || [];
  const t = rows.length, f = rows.filter((r) => r.result === 'fail').length;
  const passed = rows.filter(r => r.result === 'pass').length;
  const passPct = passed + f ? Math.round(passed / (passed + f) * 1000) / 10 : null;
  const rep = rows.filter((r) => r.repeat_of != null).length;

  return (
    <>
      <PageHeader
        shortcuts={[
          ['qa-list', 'Kết quả'],
          canWrite && ['qa-create', 'Ghi kết quả'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Chất lượng"
        eyebrow="Kiểm soát chất lượng"
        desc={canWrite ? 'Ghi nhận kết quả kiểm tra đơn hàng, vận đơn và sản phẩm.' : 'Theo dõi kết quả kiểm tra đơn hàng, vận đơn và sản phẩm.'}
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="kpis" role="group" aria-label="Chỉ số chất lượng">
        <KpiCard label="Tỷ lệ đạt" value={passPct == null ? '—' : passPct + '%'} hint="trên số lượt có kết quả" icon="qa" tone={passPct == null ? 'neutral' : passPct >= 95 ? 'ok' : passPct >= 80 ? 'warn' : 'err'} />
        <KpiCard label="Đạt / đã tải" value={`${passed}/${t}`} hint="lượt kiểm tra đã ghi" icon="chart" />
        <KpiCard label="Không đạt" value={f} hint="trong lịch sử đã tải" icon="alert" tone={f ? 'err' : 'ok'} />
        <KpiCard label="Lặp lại" value={rep} hint="kiểm tra lại sau lỗi" icon="refresh" />
      </div>

      <div className="split-main-side">
        <SectionCard id="qa-list" command="Mở Lịch sử kiểm tra" title="Lịch sử kiểm tra" desc="Lọc theo kết quả để xem các lần kiểm tra chưa đạt.">
          <DataTable detailTitle="Chi tiết kiểm tra"
            columns={[
              { key: 'ref', head: 'Ref', render: (r) => <code>{r.ref_type}#{r.ref_id}</code> },
              { key: 'result', filterValue: r => r.result, head: 'Kết quả', render: (r) => <StatusBadge value={r.result} /> },
              { key: 'defect', head: 'Lỗi phát hiện', render: (r) => r.defect || '—' },
              { key: 'repeat_of', head: 'Lặp lại của', align: 'right', render: (r) => r.repeat_of ?? '—' },
            ]}
            breakdown={{ key: 'result', title: 'Kết quả kiểm tra', type: 'distribution', unit: 'lượt', updatedAt: lastUpdated, stale }}
            entity="qa_checks" rows={rows} pageSize={20} keyOf={r => r.id ?? r.code ?? r.title}
            empty={{ title: 'Chưa có kiểm tra QA', hint: canWrite ? 'Chọn “Ghi kết quả” để thêm lần kiểm tra đầu tiên.' : 'Kết quả sẽ xuất hiện khi nhóm chất lượng ghi nhận kiểm tra.', icon: 'qa' }} />
        </SectionCard>

        {canWrite && <SectionCard id="qa-create" command="Mở Ghi kiểm tra" title="Ghi kiểm tra" desc="Nếu không đạt, ghi rõ lỗi phát hiện được.">
          <form data-unsaved={!!(ref || defect) || undefined} onSubmit={(e) => { e.preventDefault(); if (!ref.trim() || (type !== 'product' && (!/^[0-9]+$/.test(ref) || !Number.isSafeInteger(Number(ref)) || Number(ref) < 1))) { toast('Nhập mã tham chiếu hợp lệ', 'err'); return; } if (res === 'fail' && !defect.trim()) { toast('Cần mô tả lỗi khi không đạt', 'err'); return; } m.run().catch((e2) => toast(friendlyErr(e2), 'err')); }}>
            <FormField label="Đối tượng"><select className="input" value={type} onChange={(e) => { setType(e.target.value); setRef(''); }}><option value="order">Đơn hàng</option><option value="shipment">Vận đơn</option><option value="product">Sản phẩm</option></select></FormField>
            <FormField label={type === 'product' ? 'Mã SKU' : 'Mã tham chiếu'}><input className="input" value={ref} onChange={(e) => setRef(e.target.value)} type={type === 'product' ? 'text' : 'number'} min="1" required /></FormField>
            <FormField label="Kết quả"><select className="input" value={res} onChange={(e) => setRes(e.target.value)}><option value="pass">Đạt</option><option value="fail">Không đạt</option></select></FormField>
            <FormField label="Lỗi phát hiện"><input className="input" value={defect} onChange={(e) => setDefect(e.target.value)} placeholder="mô tả lỗi" /></FormField>
            <button className="btn" type="submit" disabled={m.busy} style={{ width: '100%' }}>{m.busy ? 'Đang gửi…' : 'Ghi kết quả'}</button>
          </form>
        </SectionCard>}
      </div>
    </>
  );
}
