import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, KpiCard, LoadingState, PageHeader, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

export default function QaTab({ toast }) {
  const { data, loading, error, reload, lastUpdated, stale } = useQuery(({ signal }) => api('/api/qa-checks', { signal }), []);
  const [type, setType] = useState('order');
  const [ref, setRef] = useState('');
  const [res, setRes] = useState('pass');
  const [defect, setDefect] = useState('');
  const m = useMutation(async () => {
    await api('/api/qa-checks', { method: 'POST', body: JSON.stringify({ ref_type: type, ref_id: Number(ref), result: res, defect: defect.trim() || null }) });
    toast('Đã ghi QA', 'ok'); setRef(''); setDefect(''); reload();
  });

  if (loading) return (<><PageHeader title="Chất lượng" desc="Đang tải lịch sử kiểm tra…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Chất lượng" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const rows = data || [];
  const t = rows.length, f = rows.filter((r) => r.result === 'fail').length;
  const passPct = t ? Math.round((t - f) / t * 1000) / 10 : 100;
  const rep = rows.filter((r) => r.repeat_of != null).length;

  return (
    <>
      <PageHeader
        updatedAt={lastUpdated} stale={stale}
        title="Chất lượng"
        eyebrow="Quality Management"
        desc="Ghi nhận pass/fail theo ref_type backend hỗ trợ (order | shipment | product). Không chuyển state tùy ý ngoài result."
        actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Tải lại</button>}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="kpis" role="list" aria-label="Chỉ số chất lượng">
        <KpiCard label="Pass rate" value={passPct + '%'} hint="tính trên dữ liệu thật" icon="qa" tone={passPct >= 95 ? 'ok' : passPct >= 80 ? 'warn' : 'err'} />
        <KpiCard label="Pass / Tổng" value={`${t - f}/${t}`} hint="lượt kiểm tra đã ghi" icon="chart" />
        <KpiCard label="Không đạt" value={f} hint="result = fail" icon="alert" tone={f ? 'err' : 'ok'} />
        <KpiCard label="Lặp lại" value={rep} hint="kiểm tra lại sau lỗi" icon="refresh" />
      </div>

      <div className="split-main-side">
        <SectionCard title="Lịch sử kiểm tra" desc="Lọc theo kết quả để xem các lần kiểm tra chưa đạt.">
          <DataTable detailTitle="Chi tiết kiểm tra"
            columns={[
              { key: 'ref', head: 'Ref', render: (r) => <code>{r.ref_type}#{r.ref_id}</code> },
              { key: 'result', filterValue: r => r.result, head: 'Kết quả', render: (r) => <StatusBadge value={r.result} /> },
              { key: 'defect', head: 'Lỗi phát hiện', render: (r) => r.defect || '—' },
              { key: 'repeat_of', head: 'Lặp lại của', align: 'right', render: (r) => r.repeat_of ?? '—' },
            ]}
            rows={rows} pageSize={20} keyOf={r => r.id ?? r.code ?? r.title}
            empty={{ title: 'Chưa có kiểm tra QA', hint: 'Ghi lượt kiểm tra đầu tiên bằng form bên cạnh.', icon: 'qa' }} />
        </SectionCard>

        <SectionCard title="Ghi kiểm tra" desc="Nếu không đạt, ghi rõ lỗi phát hiện được.">
          <form onSubmit={(e) => { e.preventDefault(); if (!ref) { toast('Nhập ref_id', 'err'); return; } if (res === 'fail' && !defect.trim()) { toast('Fail cần nhập defect', 'err'); return; } m.run().catch((e2) => toast(friendlyErr(e2), 'err')); }}>
            <FormField label="Loại ref"><select className="input" value={type} onChange={(e) => setType(e.target.value)}><option value="order">order</option><option value="shipment">shipment</option><option value="product">product</option></select></FormField>
            <FormField label="Ref ID"><input className="input" value={ref} onChange={(e) => setRef(e.target.value)} type="number" min="1" placeholder="ref_id" /></FormField>
            <FormField label="Kết quả"><select className="input" value={res} onChange={(e) => setRes(e.target.value)}><option value="pass">pass</option><option value="fail">fail</option></select></FormField>
            <FormField label="Defect (nếu fail)"><input className="input" value={defect} onChange={(e) => setDefect(e.target.value)} placeholder="mô tả lỗi" /></FormField>
            <button className="btn" type="submit" disabled={m.busy} style={{ width: '100%' }}>{m.busy ? 'Đang gửi…' : 'Ghi kết quả'}</button>
          </form>
        </SectionCard>
      </div>
    </>
  );
}
