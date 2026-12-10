import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, EmptyState, ErrorState, LoadingState, PageHeader, SectionCard, StatusBadge } from '../components/ui.jsx';

// [U1] Mỗi khối gọi API riêng bằng Promise.allSettled; khối 403 bị ẩn thay vì làm sập cả tab.
async function loadCeo() {
  const settled = await Promise.allSettled([
    api('/api/sales/kpi'),
    api('/api/finance/kpis'),
    api('/api/approvals?limit=200'),
    api('/api/ops/alerts'),
  ]);
  const val = (i, fallback) => (settled[i].status === 'fulfilled' ? (settled[i].value ?? fallback) : null);
  return {
    kpi: val(0, {}),
    fin: val(1, {}),
    appr: val(2, []),
    alerts: val(3, []),
    errors: settled.map((s) => (s.status === 'rejected' ? s.reason : null)),
  };
}

export default function CeoTab({ toast }) {
  const { data, loading, refreshing, error, reload } = useQuery(loadCeo, []);

  if (loading && !data) return (<><PageHeader title="Tổng quan CEO" desc="KPI, phê duyệt tồn và cảnh báo vận hành từ API thật." /><LoadingState /></>);
  if (error && !data) {
    return (<><PageHeader title="Tổng quan CEO" actions={<button className="btn small ghost" onClick={reload}>Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  }

  const { kpi, fin, appr, alerts, errors } = data;
  const pending = (appr || []).filter((x) => x.status === 'pending');
  const allForbidden = errors && errors.every((e) => e && e.status === 403);
  if (allForbidden && !kpi && !fin) {
    const e0 = errors.find(Boolean);
    return (<><PageHeader title="Tổng quan CEO" actions={<button className="btn small ghost" onClick={reload}>Thử lại</button>} /><ErrorState error={e0} onRetry={reload} /></>);
  }

  return (
    <>
      <PageHeader title="Tổng quan CEO" desc="Số liệu từ hệ thống. Không có so sánh tháng trước vì dữ liệu chưa cung cấp."
        actions={<button className="btn small ghost" onClick={reload} disabled={refreshing}>{refreshing ? 'Đang tải lại…' : 'Tải lại'}</button>} />

      {kpi && (
        <div className="kpis" role="list" aria-label="KPI chính">
          <div className="kpi" role="listitem"><small>Doanh thu 30 ngày</small><strong>{fmtVND(kpi.revenue30d)}</strong></div>
          <div className="kpi" role="listitem"><small>Đơn 30 ngày</small><strong>{kpi.orders30d ?? '—'}</strong></div>
          <div className="kpi" role="listitem"><small>Tỉ lệ thắng</small><strong>{kpi.win_rate != null ? kpi.win_rate + '%' : '—'}</strong></div>
        </div>
      )}
      {fin && (
        <div className="kpis" role="list" aria-label="Chỉ số tài chính">
          <div className="kpi" role="listitem"><small>Công nợ phải thu (AR)</small><strong>{fmtVND(fin.ar)}</strong></div>
          <div className="kpi" role="listitem"><small>DSO</small><strong>{fin.dso != null ? fin.dso + ' ngày' : '—'}</strong></div>
        </div>
      )}
      {errors && errors.map((e, i) => (
        e && e.status !== 403 ? <div className="alert err" role="alert" key={i}>{friendlyErr(e)}</div> : null
      ))}

      {appr != null && (
        <SectionCard title="Phê duyệt đang chờ" desc="Sang tab Phê duyệt để xem chi tiết và quyết định.">
          <DataTable caption="Danh sách phê duyệt đang chờ"
            columns={[
              { key: 'id', head: 'STT' },
              { key: 'ref_type', head: 'Loại' },
              { key: 'ref_id', head: 'Chứng từ', render: (a) => a.ref_code || a.ref_id },
              { key: 'ref_amount', head: 'Số tiền', align: 'right', render: (a) => a.ref_amount != null ? fmtVND(a.ref_amount) : '—' },
              { key: 'level', head: 'Cấp duyệt' },
              { key: 'status', head: 'Trạng thái', render: (a) => <StatusBadge value={a.status} /> },
            ]}
            rows={pending.slice(0, 20)} keyOf={(a) => a.id}
            empty={{ title: 'Không có phê duyệt tồn', hint: 'Mọi đề xuất đã được xử lý.' }} />
        </SectionCard>
      )}

      {alerts != null && (
        <SectionCard title="Cảnh báo vận hành" desc="Tồn kho thấp.">
          {!alerts.length
            ? <EmptyState title="Kho ổn định" hint="Không có SKU nào dưới ngưỡng cảnh báo." />
            : (
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {alerts.slice(0, 10).map((p) => (
                  <li key={p.sku}><StatusBadge value="tồn thấp" tone="err" /> <b>{p.sku}</b> tồn {p.stock} ({p.name})</li>
                ))}
              </ul>
            )}
        </SectionCard>
      )}
    </>
  );
}
