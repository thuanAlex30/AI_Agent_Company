import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { BarList, DataTable, ErrorState, FormField, LoadingState, PageHeader, SectionCard, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// /api/marketing/roi trả về OBJECT tổng hợp: { campaigns, leads, orders, cost, cpo, cpo_alert, rows }.
// `rows` mới là danh sách từng chiến dịch. Không giả định đây là array.
const EMPTY_ROI = { campaigns: 0, leads: 0, orders: 0, cost: 0, cpo: null, cpo_alert: false, rows: [] };

export default function MarketingTab({ toast }) {
  const { data, loading, error, reload } = useQuery(async () => api('/api/marketing/roi'), []);
  const [name, setName] = useState('');
  const [ch, setCh] = useState('facebook');
  const [cost, setCost] = useState('');
  const m = useMutation(async () => {
    await api('/api/campaigns', { method: 'POST', body: JSON.stringify({ name: name.trim(), channel: ch, cost: Number(cost) || 0 }) });
    toast('Đã tạo chiến dịch', 'ok'); setName(''); setCost(''); reload();
  });

  if (loading) return (<><PageHeader title="Marketing" desc="Đang tải ROI chiến dịch…" /><LoadingState /></>);
  if (error) return (<><PageHeader title="Marketing" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const roi = data && typeof data === 'object' ? { ...EMPTY_ROI, ...data } : EMPTY_ROI;
  const rows = Array.isArray(roi.rows) ? roi.rows : [];

  return (
    <>
      <PageHeader
        title="Marketing"
        eyebrow="Marketing Intelligence"
        desc="Chiến dịch + ROI từ /api/marketing/roi. CPO cảnh báo khi > 200k. Không vẽ biểu đồ chuỗi thời gian vì API chưa cung cấp."
        actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Tải lại</button>}
      />

      <div className="stat-strip" aria-label="Tóm tắt marketing">
        <div className="stat-box"><span>Chiến dịch</span><b>{roi.campaigns}</b><em>trong phạm vi của bạn</em></div>
        <div className="stat-box"><span>Tổng chi phí</span><b>{fmtVND(roi.cost)}</b><em>từ ROI API</em></div>
        <div className="stat-box"><span>Leads</span><b>{roi.leads}</b><em>tổng thu được</em></div>
        <div className="stat-box"><span>Orders</span><b>{roi.orders}</b><em>quy đổi từ chiến dịch</em></div>
        <div className="stat-box"><span>CPO tổng</span><b style={{ color: roi.cpo_alert ? 'var(--err)' : undefined }}>{roi.cpo != null ? fmtVND(roi.cpo) : '—'}</b><em>{roi.cpo_alert ? 'vượt ngưỡng 200k' : 'chi phí / đơn'}</em></div>
      </div>

      <div className="split-main-side">
        <SectionCard title="ROI theo chiến dịch" desc="CPO = chi phí / đơn; cảnh báo khi vượt 200k.">
          <DataTable detailTitle="Hiệu quả chiến dịch"
            columns={[
              { key: 'name', head: 'Chiến dịch', render: (r) => <b>{r.name}</b> },
              { key: 'cost', head: 'Chi phí', align: 'right', render: (r) => fmtVND(r.cost) },
              { key: 'leads', head: 'Khách tiềm năng', align: 'right' },
              { key: 'orders', head: 'Đơn hàng', align: 'right' },
              { key: 'cpo', head: 'CPO', align: 'right', render: (r) => r.cpo != null ? <span style={{ color: r.cpo_alert ? 'var(--err)' : undefined, fontWeight: r.cpo_alert ? 700 : 500 }}>{fmtVND(r.cpo)}{r.cpo_alert ? ' ⚠' : ''}</span> : '—' },
            ]}
            rows={rows} keyOf={(r, i) => (r.campaign_id ?? r.name ?? '') + ':' + i}
            empty={{ title: 'Chưa có chiến dịch', hint: 'Tạo chiến dịch đầu tiên bằng form bên cạnh.', icon: 'marketing' }} />
        </SectionCard>

        <div className="stack">
          <SectionCard title="Tạo chiến dịch" desc="Nhập tên chiến dịch và chi phí để theo dõi kết quả.">
            <form onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { toast('Nhập tên chiến dịch', 'err'); return; } m.run().catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tên chiến dịch"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="tên chiến dịch" /></FormField>
              <FormField label="Kênh"><select className="input" value={ch} onChange={(e) => setCh(e.target.value)}><option value="facebook">facebook</option><option value="tiktok">tiktok</option><option value="zalo">zalo</option><option value="shopee">shopee</option><option value="offline">offline</option><option value="seo">seo</option></select></FormField>
              <FormField label="Chi phí (VND)"><input className="input" value={cost} onChange={(e) => setCost(e.target.value)} type="number" min="0" placeholder="Chi phí" /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ width: '100%' }}>{m.busy ? 'Đang gửi…' : 'Tạo chiến dịch'}</button>
            </form>
          </SectionCard>

          <SectionCard title="Đơn theo chiến dịch" desc="Xếp hạng theo số đơn quy đổi.">
            <BarList items={rows.map((r) => ({ label: r.name || ('#' + r.campaign_id), value: Number(r.orders) || 0 }))} />
          </SectionCard>
        </div>
      </div>
    </>
  );
}
