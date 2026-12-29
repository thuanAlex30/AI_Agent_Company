import { AnalyticsChart } from '../components/AnalyticsChart.jsx';
import { useWorkspaceValue } from '../hooks/useWorkspaceValue.js';
import { useState } from 'react';
import { useSearch, filterRows } from '../hooks/useSearch.js';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { EmptyState, ErrorState, FormField, LoadingState, PageHeader, RefreshButton, SectionCard, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

const STAGES = ['idea', 'spec', 'building', 'testing', 'released'];
const STAGE_LABEL = { idea: 'Ý tưởng', spec: 'Đặc tả', building: 'Đang xây', testing: 'Kiểm thử', released: 'Đã phát hành' };

function KanbanColumn({ stage, items }) {
  const [limit, setLimit] = useState(12);
  const remaining = Math.max(0, items.length - limit);
  return (
    <div className="kanban-col" role="group" aria-label={STAGE_LABEL[stage] || stage}>
      <div className="kanban-col-head"><b>{STAGE_LABEL[stage] || stage}</b><span className="kanban-count">{items.length}</span></div>
      {items.slice(0, limit).map((r, i) => <div className="kanban-card" key={r.id ?? r.title ?? i}>{r.title}</div>)}
      {!items.length && <div className="kanban-empty">Chưa có mục nào</div>}
      {remaining > 0 && <button type="button" className="btn small ghost" aria-label={'Xem thêm ' + (STAGE_LABEL[stage] || stage)} onClick={() => setLimit((n) => n + 12)}>Xem thêm ({remaining})</button>}
      {limit > 12 && items.length > 12 && <button type="button" className="btn small ghost" onClick={() => setLimit(12)}>Thu gọn</button>}
    </div>
  );
}

export default function ProductTab({ toast, permissions }) {
  const canWrite = !permissions || permissions.includes('productfeat.write');
  const [selected, select] = useWorkspaceValue('feature-stage', null);
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal }) => api('/api/product-features', { signal }), []);
  const [title, setTitle] = useState('');
  const m = useMutation(async () => {
    await api('/api/product-features', { method: 'POST', body: JSON.stringify({ title: title.trim() }) });
    toast('Đã tạo tính năng', 'ok'); setTitle(''); reload();
  });

  const query = useSearch();
  if (loading) return (<><PageHeader title="Sản phẩm" desc="Đang tải danh sách tính năng…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Sản phẩm" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const rows = filterRows(data || [], query, [{ key: 'title' }, { key: 'stage' }]);
  const stages = [...STAGES, ...new Set(rows.map((r) => r.stage || 'unknown').filter((s) => !STAGES.includes(s)))];

  return (
    <>
      <PageHeader
        shortcuts={[
          rows.length > 0 && ['product-board', 'Tiến độ'],
          canWrite && ['product-create', 'Thêm tính năng'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Sản phẩm"
        eyebrow="Lộ trình phát triển"
        desc="Theo dõi tiến độ từ ý tưởng đến phát hành."
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="stat-strip stage-strip" role="group" aria-label="Tóm tắt sản phẩm">
        <button type="button" className="stat-box" aria-pressed={!selected} onClick={() => select(null)}><span>Tính năng</span><b>{rows.length}</b><em>trong danh sách</em></button>
        {STAGES.map((s) => (
          <button type="button" className="stat-box" key={s} aria-pressed={selected === s}
            onClick={() => select(selected === s ? null : s)}><span>{STAGE_LABEL[s]}</span><b>{rows.filter((x) => x.stage === s).length}</b><em>tính năng</em></button>
        ))}
      </div>

      {!!rows.length && <AnalyticsChart title="Tiến độ phát triển" type="distribution" unit="tính năng"
        description="Chọn giai đoạn để lọc bảng bên dưới" selected={selected} updatedAt={lastUpdated} stale={stale}
        items={stages.map(stage => ({ id: stage, label: STAGE_LABEL[stage] || stage, value: rows.filter(r => (r.stage || 'unknown') === stage).length }))}
        onSelect={item => select(selected === item.id ? null : item.id)} />}
      {selected && <button type="button" className="btn small ghost" onClick={() => select(null)}>Xem mọi giai đoạn</button>}
      {canWrite && <SectionCard id="product-create" command="Mở Tạo tính năng" title="Tạo tính năng" desc="Nhập tên tính năng để đưa vào quy trình phát triển.">
        <form data-unsaved={!!(title) || undefined} className="row" onSubmit={(e) => { e.preventDefault(); if (!title.trim()) { toast('Nhập tên tính năng', 'err'); return; } m.run().catch((e2) => toast(friendlyErr(e2), 'err')); }}>
          <FormField label="Tên tính năng"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="tên tính năng" /></FormField>
          <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>{m.busy ? 'Đang gửi…' : 'Tạo'}</button>
        </form>
      </SectionCard>}

      {!rows.length
        ? <EmptyState title="Chưa có tính năng" hint={canWrite ? "Thêm tính năng đầu tiên bằng biểu mẫu phía trên." : "Chưa có tính năng phù hợp."} icon="product" />
        : (
          <SectionCard id="product-board" command="Mở Bảng tính năng" title="Bảng tính năng" desc="Theo dõi tiến độ theo từng giai đoạn.">
            <div className="kanban">
              {stages.filter(s => !selected || selected === s).map((s) => <KanbanColumn key={s} stage={s} items={rows.filter((x) => (x.stage || 'unknown') === s)} />)}
            </div>
          </SectionCard>
        )}
    </>
  );
}
