import { fullScope } from './roleDashboardData.js';
import SalesTrend from '../components/SalesTrend.jsx';
import { useMemo } from 'react';
import { api, fmtVND } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, EmptyState, ErrorState, KpiCard, KpiHero, LoadingState, PageHeader, SectionLinks, SectionCard, StatusBadge, Timeline } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';
import { focusForRole } from '../roleFocus.js';
import DeptOverview, { DEPT_METRICS } from './DeptOverview.jsx';

// [U1] Mỗi khối gọi API riêng bằng Promise.allSettled; khối 403 bị ẩn thay vì làm sập cả tab.
const ceoEvents = {
  kpi: ['order', 'approval', 'payment', 'lead'], fin: ['order', 'approval', 'debt', 'payment', 'transaction'],
  appr: ['approval'], alerts: ['stock', 'order'],
  overview: ['order', 'approval', 'stock', 'debt', 'ticket', 'shipment', 'payment', 'transaction', 'purchase', 'hr',
    'lead', 'campaign', 'incident', 'risk', 'qa', 'feature', 'sop', 'contract'],
};

function retainDepartmentData(overview, previous) {
  const updatedAt = overview?.generated_at || new Date().toISOString();
  const departments = {};
  for (const key of Object.keys(DEPT_METRICS)) {
    const current = overview?.[key];
    if (!current || current.hidden) continue;
    const old = previous?.[key];
    departments[key] = current.status === 'error' || current.error
      ? { ...(old?.updatedAt && !old.hidden ? old : {}), status: 'error' }
      : { ...current, updatedAt };
  }
  return { ...overview, ...departments };
}

async function loadCeo({ signal, previous, events, source }, permissions, scope) {
  const can = permission => !permissions || permissions.includes(permission);
  const requests = {
    kpi: () => api('/api/sales/kpi', { signal }),
    fin: () => api('/api/finance/kpis', { signal }),
    appr: () => api('/api/approvals?limit=200', { signal }),
    alerts: () => api('/api/ops/alerts', { signal }),
    overview: async () => retainDepartmentData(await api('/api/departments/overview', { signal }), previous?.overview),
  };
  const needs = { kpi: 'sales.kpi.read', fin: 'finance.read', appr: 'approvals.read', alerts: 'ops.alerts.read', overview: 'departments.overview.read' };
  for (const key of Object.keys(requests)) {
    if (!can(needs[key]) || (key === 'overview' && scope && !fullScope(scope))) delete requests[key];
  }
  if (!Object.keys(requests).length) throw Object.assign(new Error('Không có quyền xem tổng quan'), { status: 403 });
  const sections = await readSections(requests, previous, events, ceoEvents, source);
  return {
    ...sections,
    kpi: sections.kpi ?? null,
    fin: sections.fin ?? null,
    appr: sections.appr ?? null,
    alerts: sections.alerts ?? null,
    overview: sections.overview ?? null,
  };
}


function greetingVN() {
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hourCycle: 'h23' }));
  if (h < 11) return 'Chào buổi sáng';
  if (h < 14) return 'Chào buổi trưa';
  if (h < 18) return 'Chào buổi chiều';
  return 'Chào buổi tối';
}

const todayVN = () => new Date().toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });

export default function CeoTab({ toast, user, permissions, scope, onNavigate }) {
  const { data, loading, refreshing, error, reload, stale } = useQuery(context => loadCeo(context, permissions, scope), [permissions, scope, user?.id]);


  const activity = useMemo(() => {
    if (!data) return [];
    const items = [];
    (data.appr || []).filter((a) => a.status === 'pending').slice(0, 6).forEach((a) => {
      items.push({
        key: 'ap-' + a.id, tone: 'warn',
        title: 'Chờ duyệt ' + (a.ref_code || ('#' + a.ref_id)),
        desc: (a.ref_type || 'chứng từ') + (a.ref_amount != null ? ' · ' + fmtVND(a.ref_amount) : '') + (a.requester_username ? ' · ' + a.requester_username : ''),
        meta: a.created_at ? String(a.created_at).replace('T', ' ').slice(0, 16) : 'Cấp duyệt ' + (a.level ?? '—'),
      });
    });
    (data.alerts || []).slice(0, 4).forEach((p) => {
      items.push({ key: 'al-' + p.sku, tone: 'err', title: 'Tồn kho thấp · ' + p.sku, desc: `${p.name || ''} còn ${p.stock}`, meta: 'Ngưỡng cảnh báo của kho' });
    });
    return items;
  }, [data]);

  const suggestion = (data && data.overview && data.overview.agent_suggestion) || [];

  if (loading && !data) {
    return <><PageHeader title="Tổng quan CEO" /><LoadingState label="Đang tải dữ liệu điều hành…" /></>;
  }
  if (error && !data) {
    return <><PageHeader title="Tổng quan CEO" /><ErrorState error={error} onRetry={reload} /></>;
  }

  const { kpi, fin, appr, alerts, errors, overview } = data;
  const pending = (appr || []).filter((x) => x.status === 'pending');
  const allForbidden = errors && errors.every((e) => e && e.status === 403);
  if (allForbidden && !kpi && !fin) {
    const e0 = errors.find(Boolean);
    return <><PageHeader title="Tổng quan CEO" /><ErrorState error={e0} onRetry={reload} /></>;
  }

  const scopeLabel = overview && overview.scope
    ? (overview.scope.depts === 'ALL' ? 'Toàn công ty' : (overview.scope.depts || []).join(', '))
    : null;

  return (
    <>
      {/* ---------- Executive hero ---------- */}
      <section className="exec-hero" aria-labelledby="ceo-title">
        <div className="exec-hero-top">
          <div className="exec-greet">
            <div className="exec-eyebrow">
              <span>{todayVN()}</span>
              {overview?.generated_at && <time dateTime={overview.generated_at}>Dữ liệu {String(overview.generated_at).slice(11, 16)} UTC</time>}
            </div>
            <h1 id="ceo-title" className="exec-title">Tổng quan CEO</h1>
            <p className="exec-sub">
              <span>{greetingVN()}, {user?.username || 'lãnh đạo'}</span>
              <span className="dot-sep" aria-hidden="true" />
              <span className="exec-focus">Trọng tâm: {focusForRole(user?.role).label}</span>
              <span className="dot-sep" aria-hidden="true" />
              <span>Phạm vi: {scopeLabel || 'theo phân quyền'}</span>
            </p>
          </div>
          <div className="exec-hero-actions">
            <button type="button" className="btn ghost small" onClick={reload} disabled={refreshing} aria-busy={refreshing || undefined}>
              <Icon name="refresh" size={14} />{refreshing ? 'Đang đồng bộ…' : 'Làm mới'}
            </button>
          </div>
        </div>

        <dl className="exec-strip exec-metrics" aria-label="Chỉ số nhanh điều hành">
          <div className="exec-strip-item" data-attention={appr && pending.length || undefined}><dt>Chờ duyệt · tối đa 200 đề xuất</dt><dd>{appr == null ? '—' : pending.length}</dd></div>
          <div className="exec-strip-item" data-attention={alerts?.length || undefined}><dt>Tồn thấp (SKU)</dt><dd>{alerts?.length ?? '—'}</dd></div>
          <div className="exec-strip-item"><dt>Nhân sự</dt><dd>{overview?.ceo?.headcount ?? overview?.hr?.headcount ?? '—'}</dd></div>
          <div className="exec-strip-item"><dt>Phòng ban có dữ liệu</dt><dd>{overview ? Object.keys(overview).filter((k) => DEPT_METRICS[k] && overview[k] && !overview[k].hidden && overview[k].status !== 'error').length : '—'}</dd></div>
        </dl>
      </section>

      {/* ---------- KPI intelligence ---------- */}
      {(kpi || fin) && (
        <div className="exec-kpi-grid" role="group" aria-label="Chỉ số kinh doanh và tài chính">
          <KpiHero
            label="Doanh thu từ 30 ngày trước"
            value={kpi?.revenue30d != null ? fmtVND(kpi.revenue30d) : '—'}
            hint="Chỉ tính đơn đã duyệt"
            icon="chart"
          />
          <div className="exec-kpi-side">
            <KpiCard label="Đơn từ 30 ngày trước" value={kpi?.orders30d ?? '—'} hint="Số đơn đã duyệt" icon="sales" />
            <KpiCard label="Tỉ lệ thắng" value={kpi?.win_rate != null ? kpi.win_rate + '%' : '—'} hint="Cơ hội đã thắng trên tổng số cơ hội trong phạm vi" icon="spark" />
            {fin && <KpiCard label="Công nợ phải thu (AR)" value={fin.ar == null ? '—' : fmtVND(fin.ar)} hint="Khoản phải thu còn mở" tone={Number(fin.ar) > 0 ? 'warn' : 'neutral'} icon="finance" />}
            {fin && <KpiCard label="DSO" value={fin.dso != null ? fin.dso + ' ngày' : '—'} hint="Số ngày thu tiền bình quân" icon="clock" />}
          </div>
        </div>
      )}

      {errors && errors.filter((e) => e && e.status !== 403).slice(0, 1).map((e, i) => (
        <div className="alert err" role="alert" key={i}><span className="alert-icon"><Icon name="alert" size={18} /></span><div className="alert-body">{friendlyErr(e)}</div><button type="button" className="btn small ghost" onClick={reload}>Thử lại</button></div>
      ))}

      {error && <ErrorState error={error} onRetry={reload} />}
      {stale && <p role="status" className="alert warn">Một số chỉ số đang dùng dữ liệu lần cập nhật trước.</p>}
      {permissions?.includes('sales.kpi.read') && <SalesTrend canReadOrders={permissions.includes('orders.read')} />}
      <SectionLinks links={[
          appr != null && ['ceo-pending', 'Chờ duyệt'],
          alerts != null && ['ceo-alerts', 'Cảnh báo'],
          suggestion.length > 0 && ['ceo-suggest', 'Việc ưu tiên'],
          activity.length > 0 && ['ceo-activity', 'Hoạt động'],
        ]} />
      <div className="exec-layout">
        <div className="exec-col stagger-1 bz-stagger">
          <DeptOverview overview={overview} busy={refreshing} onRetry={() => reload('overview')} />

          {appr != null && (
            <SectionCard id="ceo-pending" command="Mở Phê duyệt đang chờ"
              title="Phê duyệt đang chờ"
              desc="Trong tối đa 200 đề xuất gần nhất."
              actions={onNavigate && permissions?.includes('approvals.read') && <button className="btn small ghost" onClick={() => onNavigate('approvals')}>Mở hàng chờ</button>}
            >
              <DataTable detailTitle="Chứng từ chờ duyệt" caption="Danh sách phê duyệt đang chờ"
                columns={[
                  { key: 'ref_code', head: 'Chứng từ', render: (a) => <b>{a.ref_code || a.ref_id}</b> },
                  { key: 'ref_type', head: 'Loại' },
                  { key: 'ref_amount', head: 'Số tiền', align: 'right', render: (a) => a.ref_amount != null ? fmtVND(a.ref_amount) : '—' },
                  { key: 'level', head: 'Cấp duyệt' },
                  { key: 'status', head: 'Trạng thái', render: (a) => <StatusBadge value={a.status} /> },
                ]}
                rows={pending} pageSize={20} keyOf={(a) => a.id}
                empty={{ title: 'Không có phê duyệt tồn', hint: 'Không có đề xuất chờ duyệt trong danh sách đã tải.' }} />
            </SectionCard>
          )}

          {overview && overview.sales && !overview.sales.hidden && overview.sales.status !== 'error' && (
            <SectionCard title="Hiệu quả kinh doanh" desc="Tỷ lệ chốt và khách hàng quay lại theo số liệu phòng kinh doanh.">
              <div className="split-2">
                <div className="stack">
                  <div className="stat-box stat-amount"><span>Doanh thu 30 ngày</span><b>{overview.sales.revenue30d == null ? '—' : fmtVND(overview.sales.revenue30d)}</b></div>
                  <div className="stat-box"><span>Số đơn 30 ngày</span><b>{overview.sales.orders30d ?? '—'}</b></div>
                </div>
                <div className="stack">
                  <div className="stat-box"><span>Tỉ lệ thắng</span><b>{overview.sales.win_rate == null ? '—' : overview.sales.win_rate + '%'}</b><em>Tỷ lệ chuyển đổi trong các cơ hội đã chốt</em></div>
                  <div className="stat-box"><span>Giữ chân khách</span><b>{overview.sales.retention == null ? '—' : overview.sales.retention + '%'}</b><em>Khách quay lại mua ≥ 2 đơn</em></div>
                </div>
              </div>
            </SectionCard>
          )}
        </div>

        <div className="exec-col stagger-1 bz-stagger">
          {alerts != null && (
            <SectionCard id="ceo-alerts" command="Xem cảnh báo vận hành" title="Cảnh báo vận hành" desc="Tồn kho dưới ngưỡng." actions={<span className="badge err">{alerts.length}</span>}>
              {!alerts.length
                ? <EmptyState title="Kho ổn định" hint="Không có SKU nào dưới ngưỡng cảnh báo." icon="ops" />
                : (
                  <ul className="alert-list">
                    {alerts.slice(0, 8).map((p) => (
                      <li key={p.sku}>
                        <StatusBadge value="tồn thấp" tone="err" dot={false} />
                        <span className="alert-item-main"><b>{p.sku}</b> còn {p.stock}<br /><span className="alert-item-meta">{p.name}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
            </SectionCard>
          )}

          {suggestion.length > 0 && (
            <SectionCard id="ceo-suggest" command="Mở Đề xuất hành động" title="Đề xuất hành động" desc="5 việc ưu tiên do hệ thống tổng hợp từ dữ liệu hiện tại.">
              <ul className="suggest-list">
                {suggestion.slice(0, 5).map((s, i) => (
                  <li key={i}>
                    <span className="suggest-idx">{i + 1}</span>
                    <div className="suggest-main">
                      <div className="suggest-title">{s.title}</div>
                      <div className="suggest-why">{s.why}</div>
                      <div className="suggest-meta">
                        {s.raci && <span className="chip raci">R {s.raci.R} · A {s.raci.A}</span>}
                        {s.api && <span className="chip api">{s.api}</span>}
                        {s.deadline && <span className="chip"><Icon name="clock" size={10} />{s.deadline}</span>}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}

          {activity.length > 0 && (
            <SectionCard id="ceo-activity" command="Mở Hoạt động điều hành" title="Hoạt động điều hành" desc="Các sự kiện nghiệp vụ gần nhất.">
              <Timeline items={activity} />
            </SectionCard>
          )}
        </div>
      </div>
    </>
  );
}
