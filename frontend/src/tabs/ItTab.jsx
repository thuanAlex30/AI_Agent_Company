import { useState } from 'react';
import { api } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, KpiCard, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

export default function ItTab({ toast, permissions, scope }) {
  const canWrite = !permissions || permissions.includes('it.write');
  const canViewHealth = !permissions || (permissions.includes('it.health.read') && (scope?.all_depts || scope?.depts === 'ALL'));
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal, previous }) =>
    readSections({
      rows: api('/api/it-incidents', { signal }),
      health: canViewHealth ? api('/api/it/health', { signal }) : null,
    }, previous), [canViewHealth]);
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
  const { health, rows = [] } = data;
  const openRows = rows.filter((r) => r.status !== 'resolved' && r.status !== 'closed');

  return (
    <>
      <PageHeader
        shortcuts={[
          ['it-incidents', 'Danh sách sự cố'],
          ['it-open', 'Cần theo dõi'],
          canWrite && ['it-create', 'Báo sự cố'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Công nghệ"
        eyebrow="Vận hành hệ thống"
        desc="Theo dõi sự cố và thời gian khắc phục trong phạm vi phụ trách."
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      {data.errors.filter(e => e && e.status !== 403).map((e, i) => <ErrorState key={i} error={e} onRetry={reload} />)}
      {health && <div className="kpis" role="list" aria-label="Chỉ số vận hành IT">
        <KpiCard label="Sự cố chưa đóng" value={health?.open ?? '—'} hint="đang mở hoặc khắc phục" icon="it" tone={Number(health?.open) > 0 ? 'warn' : 'ok'} />
        <KpiCard label="P1 đang mở" value={health?.p1_open ?? '—'} hint="sự cố nghiêm trọng nhất" icon="alert" tone={Number(health?.p1_open) > 0 ? 'err' : 'ok'} />
        <KpiCard label="MTTR" value={health?.mttr_min != null ? health.mttr_min + ' phút' : '—'} hint="thời gian khắc phục trung bình" icon="clock" />
      </div>}
      {health?.note && <p className="muted">{health.note} — uptime là ước tính từ API, không phải SLA cam kết.</p>}

      <div className="split-main-side">
        <SectionCard id="it-incidents" command="Mở Sự cố" title="Sự cố" desc="Tiếp nhận xử lý và xác nhận khi đã khắc phục.">
          <DataTable detailTitle="Chi tiết sự cố"
            columns={[
              { key: 'code', head: 'Mã', render: (r) => <code>{r.code}</code> },
              { key: 'title', head: 'Tiêu đề' },
              { key: 'severity', filterValue: r => r.severity, head: 'Mức độ', render: (r) => <StatusBadge value={r.severity} /> },
              { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
              { key: 'act', head: '', render: (r) => canWrite && (
                <span className="btn-row">
                  {r.status === 'open' && <button type="button" className="btn small ghost" disabled={m.busy || stale} onClick={() => m.run('patch', { id: r.id, status: 'fixing' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Xử lý</button>}
                  {r.status === 'fixing' && <button type="button" className="btn small ghost" disabled={m.busy || stale} onClick={() => m.run('patch', { id: r.id, status: 'resolved' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Đã khắc phục</button>}
                </span>
              ) },
            ]}
            breakdown={{ key: 'severity', title: 'Mức độ sự cố', type: 'bar', unit: 'sự cố', updatedAt: lastUpdated, stale }}
            entity="it_incidents" rows={rows} pageSize={20} keyOf={(r) => r.id}
            empty={{ title: 'Không có sự cố', hint: 'Chưa có bản ghi trong phạm vi này.', icon: 'shield' }} />
        </SectionCard>

        <div className="stack">
          {canWrite && <SectionCard id="it-create" command="Mở Tạo sự cố" title="Tạo sự cố">
            <form data-unsaved={!!(code || title) || undefined} onSubmit={(e) => { e.preventDefault(); if (!code.trim() || !title.trim()) { toast('Nhập mã và tiêu đề', 'err'); return; } m.run('create', { code: code.trim(), title: title.trim(), sev }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Mã"><input className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Ví dụ INC-001" /></FormField>
              <FormField label="Tiêu đề"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Tóm tắt sự cố" /></FormField>
              <FormField label="Mức độ"><select className="input" value={sev} onChange={(e) => setSev(e.target.value)}><option value="p1">P1 · nghiêm trọng</option><option value="p2">P2 · cao</option><option value="p3">P3 · trung bình</option><option value="p4">P4 · thấp</option></select></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ width: '100%' }}>Tạo sự cố</button>
            </form>
          </SectionCard>}

          <SectionCard id="it-open" command="Mở Đang mở" title="Đang mở" desc="Sự cố cần tiếp tục theo dõi.">
            <div className="stat-box"><span>Đang xử lý</span><b>{openRows.length}</b><em>{rows.length} tổng sự cố</em></div>
          </SectionCard>
        </div>
      </div>
    </>
  );
}
