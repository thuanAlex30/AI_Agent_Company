import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, KpiCard, LoadingState, PageHeader, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

async function loadIt({ signal } = {}) {
  const [health, rows] = await Promise.all([api('/api/it/health', { signal }), api('/api/it-incidents', { signal })]);
  return { health, rows: rows || [] };
}

export default function ItTab({ toast }) {
  const { data, loading, error, reload, lastUpdated, stale } = useQuery(loadIt, []);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [sev, setSev] = useState('p3');
  const m = useMutation(async (kind, payload) => {
    if (kind === 'create') {
      await api('/api/it-incidents', { method: 'POST', body: JSON.stringify({ code: payload.code, title: payload.title, severity: payload.sev }) });
      toast('Đã tạo incident', 'ok'); setCode(''); setTitle(''); reload();
    } else {
      await api('/api/it-incidents/' + payload.id, { method: 'PATCH', body: JSON.stringify({ status: payload.status }) });
      toast('Incident → ' + payload.status, 'ok'); reload();
    }
  });

  if (loading) return (<><PageHeader title="Công nghệ" desc="Đang kiểm tra sức khỏe hệ thống…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Công nghệ" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const { health, rows } = data;
  const openRows = rows.filter((r) => r.status !== 'resolved' && r.status !== 'closed');

  return (
    <>
      <PageHeader
        updatedAt={lastUpdated} stale={stale}
        title="Công nghệ"
        eyebrow="IT Service Management"
        desc="Sức khỏe hệ thống và sự cố IT từ API thật."
        actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Tải lại</button>}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="kpis" role="list" aria-label="Chỉ số vận hành IT">
        <KpiCard label="Incident mở" value={health?.open ?? '—'} hint="status chưa resolved" icon="it" tone={Number(health?.open) > 0 ? 'warn' : 'ok'} />
        <KpiCard label="P1 đang mở" value={health?.p1_open ?? '—'} hint="sự cố nghiêm trọng nhất" icon="alert" tone={Number(health?.p1_open) > 0 ? 'err' : 'ok'} />
        <KpiCard label="MTTR" value={health?.mttr_min != null ? health.mttr_min + ' phút' : '—'} hint="thời gian khắc phục TB" icon="clock" />
        <KpiCard label="Uptime" value={health?.uptime_estimate != null ? health.uptime_estimate + '%' : 'Chưa đo'} hint="chưa có monitoring thật" icon="chart" />
      </div>
      {health?.note && <p className="muted">{health.note} — uptime là ước tính từ API, không phải SLA cam kết.</p>}

      <div className="split-main-side">
        <SectionCard title="Sự cố" desc="Chuyển fixing → resolved theo trạng thái backend cho phép.">
          <DataTable detailTitle="Chi tiết sự cố"
            columns={[
              { key: 'code', head: 'Mã', render: (r) => <code>{r.code}</code> },
              { key: 'title', head: 'Tiêu đề' },
              { key: 'severity', filterValue: r => r.severity, head: 'Mức độ', render: (r) => <StatusBadge value={r.severity} /> },
              { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
              { key: 'act', head: '', render: (r) => (
                <span className="btn-row">
                  {r.status === 'open' && <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('patch', { id: r.id, status: 'fixing' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Fixing</button>}
                  {r.status === 'fixing' && <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('patch', { id: r.id, status: 'resolved' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Resolve</button>}
                </span>
              ) },
            ]}
            rows={rows} pageSize={20} keyOf={(r) => r.id}
            empty={{ title: 'Không có sự cố', hint: 'Hệ thống đang hoạt động ổn định.', icon: 'shield' }} />
        </SectionCard>

        <div className="stack">
          <SectionCard title="Tạo sự cố" desc="POST /api/it-incidents.">
            <form onSubmit={(e) => { e.preventDefault(); if (!code.trim() || !title.trim()) { toast('Nhập mã và tiêu đề', 'err'); return; } m.run('create', { code: code.trim(), title: title.trim(), sev }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Mã"><input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="mã (INC-...)" /></FormField>
              <FormField label="Tiêu đề"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="tiêu đề" /></FormField>
              <FormField label="Mức độ"><select className="input" value={sev} onChange={(e) => setSev(e.target.value)}><option value="p1">p1 · nghiêm trọng</option><option value="p2">p2 · cao</option><option value="p3">p3 · trung bình</option><option value="p4">p4 · thấp</option></select></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ width: '100%' }}>Tạo sự cố</button>
            </form>
          </SectionCard>

          <SectionCard title="Đang mở" desc="Sự cố chưa resolved/closed.">
            <div className="stat-box"><span>Đang xử lý</span><b>{openRows.length}</b><em>{rows.length} tổng sự cố</em></div>
          </SectionCard>
        </div>
      </div>
    </>
  );
}
