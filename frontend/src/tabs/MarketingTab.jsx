import { AnalyticsChart } from '../components/AnalyticsChart.jsx';
import { useWorkspaceValue } from '../hooks/useWorkspaceValue.js';
import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, RefreshButton, SectionCard, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// /api/marketing/roi trả về OBJECT tổng hợp: { campaigns, leads, orders, cost, cpo, cpo_alert, rows }.
// `rows` mới là danh sách từng chiến dịch. Không giả định đây là array.

export default function MarketingTab({ toast, permissions }) {
  const canWrite = !permissions || permissions.includes('campaigns.write');
  const [campaign, choose] = useWorkspaceValue('campaign-filter', null);
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal }) => api('/api/marketing/roi', { signal }), []);
  const [name, setName] = useState('');
  const [ch, setCh] = useState('facebook');
  const [cost, setCost] = useState('');
  const m = useMutation(async () => {
    await api('/api/campaigns', { method: 'POST', body: JSON.stringify({ name: name.trim(), channel: ch, cost: Number(cost) || 0 }) });
    toast('Đã tạo chiến dịch', 'ok'); setName(''); setCost(''); reload();
  });

  if (loading) return (<><PageHeader title="Marketing" desc="Đang tải ROI chiến dịch…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Marketing" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const roi = data && typeof data === 'object' ? data : {};
  const rows = Array.isArray(roi.rows) ? roi.rows : [];
  const key = r => String(r.campaign_id ?? r.id ?? r.name);
  const ranking = rows.filter(r => r.orders != null).sort((a,b) => b.orders - a.orders).slice(0, 10);

  return (
    <>
      <PageHeader
        shortcuts={[
          ['marketing-roi', 'Hiệu quả'],
          canWrite && ['marketing-create', 'Lập chiến dịch'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Marketing"
        eyebrow="Đo lường chiến dịch"
        desc="So sánh chi phí, số đơn và hiệu quả từng chiến dịch."
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="stat-strip" role="group" aria-label="Tóm tắt marketing">
        <div className="stat-box"><span>Chiến dịch</span><b>{roi.campaigns ?? '—'}</b><em>trong phạm vi của bạn</em></div>
        <div className="stat-box stat-amount"><span>Tổng chi phí</span><b>{roi.cost == null ? '—' : fmtVND(roi.cost)}</b><em>các chiến dịch đã tải</em></div>
        <div className="stat-box"><span>Khách tiềm năng</span><b>{roi.leads ?? '—'}</b><em>tổng thu được</em></div>
        <div className="stat-box"><span>Đơn hàng</span><b>{roi.orders ?? '—'}</b><em>quy đổi từ chiến dịch</em></div>
        <div className="stat-box stat-amount"><span>CPO tổng</span><b style={{ color: roi.cpo_alert ? 'var(--err)' : undefined }}>{roi.cpo != null ? fmtVND(roi.cpo) : '—'}</b><em>{roi.cpo_alert ? 'vượt ngưỡng 200k' : 'chi phí / đơn'}</em></div>
      </div>

      <div className="split-main-side">
        <SectionCard id="marketing-roi" command="Mở Hiệu quả theo chiến dịch" title="Hiệu quả theo chiến dịch" desc="Cảnh báo khi chi phí mỗi đơn vượt 200.000đ.">
          {campaign && <div className="tbl-tools"><button type="button" className="btn small ghost" onClick={() => choose(null)}>Tất cả chiến dịch</button></div>}
          <DataTable detailTitle="Hiệu quả chiến dịch"
            columns={[
              { key: 'name', head: 'Chiến dịch', render: (r) => <b>{r.name}</b> },
              { key: 'cost', head: 'Chi phí', align: 'right', render: (r) => r.cost == null ? '—' : fmtVND(r.cost) },
              { key: 'leads', head: 'Khách tiềm năng', align: 'right' },
              { key: 'orders', head: 'Đơn hàng', align: 'right' },
              { key: 'cpo', head: 'CPO', align: 'right', render: (r) => r.cpo != null ? <span style={{ color: r.cpo_alert ? 'var(--err)' : undefined, fontWeight: r.cpo_alert ? 700 : 500 }}>{fmtVND(r.cpo)}{r.cpo_alert ? ' ⚠' : ''}</span> : '—' },
            ]}
            rows={campaign ? rows.filter(r => key(r) === campaign) : rows} keyOf={key}
            empty={{ title: 'Chưa có chiến dịch', hint: canWrite ? 'Chọn “Lập chiến dịch” để bắt đầu.' : 'Chiến dịch sẽ xuất hiện khi nhóm tiếp thị tạo mới.', icon: 'marketing' }} />
        </SectionCard>

        <div className="stack">
          {canWrite && <SectionCard id="marketing-create" command="Mở Tạo chiến dịch" title="Tạo chiến dịch" desc="Nhập tên chiến dịch và chi phí để theo dõi kết quả.">
            <form data-unsaved={!!(name || cost) || undefined} onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { toast('Nhập tên chiến dịch', 'err'); return; } m.run().catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tên chiến dịch"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="tên chiến dịch" /></FormField>
              <FormField label="Kênh"><select className="input" value={ch} onChange={(e) => setCh(e.target.value)}><option value="facebook">facebook</option><option value="tiktok">tiktok</option><option value="zalo">zalo</option><option value="shopee">shopee</option><option value="offline">offline</option><option value="seo">seo</option></select></FormField>
              <FormField label="Chi phí (VND)"><input className="input" value={cost} onChange={(e) => setCost(e.target.value)} type="number" min="0" placeholder="Chi phí" /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ width: '100%' }}>{m.busy ? 'Đang gửi…' : 'Tạo chiến dịch'}</button>
            </form>
          </SectionCard>}

          <AnalyticsChart type="bar" title="Đơn theo chiến dịch" description="Tối đa 10 chiến dịch có nhiều đơn quy đổi nhất"
            items={ranking.map(r => ({ id: key(r), label: r.name || '#' + key(r), value: r.orders }))}
            selected={campaign} onSelect={r => choose(r.id === campaign ? null : r.id)} unit="đơn" updatedAt={lastUpdated} stale={stale} />
        </div>
      </div>
    </>
  );
}
