import { useMemo, useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { BarList, DataTable, EmptyState, ErrorState, KpiCard, KpiHero, LoadingState, SectionCard, Sparkline, StatusBadge, Timeline } from '../components/ui.jsx';
import { Icon, NAV_ICON } from '../components/icons.jsx';
import DeptConstellation from '../components/DeptConstellation.jsx';
import { focusForRole } from '../roleFocus.js';

// [U1] Mỗi khối gọi API riêng bằng Promise.allSettled; khối 403 bị ẩn thay vì làm sập cả tab.
async function loadCeo() {
  const settled = await Promise.allSettled([
    api('/api/sales/kpi'),
    api('/api/finance/kpis'),
    api('/api/approvals?limit=200'),
    api('/api/ops/alerts'),
    api('/api/departments/overview'),
  ]);
  const val = (i, fallback) => (settled[i].status === 'fulfilled' ? (settled[i].value ?? fallback) : null);
  return {
    kpi: val(0, {}),
    fin: val(1, {}),
    appr: val(2, []),
    alerts: val(3, []),
    overview: val(4, null),
    errors: settled.map((s) => (s.status === 'rejected' ? s.reason : null)),
  };
}

const DEPT_LABEL = {
  ceo: 'Ban điều hành', sales: 'Kinh doanh', marketing: 'Marketing', cskh: 'CSKH',
  ops: 'Vận hành', supply: 'Cung ứng', finance: 'Tài chính', hr: 'Nhân sự',
  it: 'Công nghệ', legal: 'Pháp chế', qa: 'Chất lượng', product: 'Sản phẩm',
};

// metric hiển thị cho từng khối phòng ban (chỉ đọc key có thật trong overview API).
const DEPT_METRICS = {
  ceo: [['headcount', 'Nhân sự'], ['revenue30d', 'Doanh thu 30d', 'vnd'], ['approvals_pending', 'Chờ duyệt']],
  sales: [['revenue30d', 'Doanh thu 30d', 'vnd'], ['orders30d', 'Đơn 30d'], ['win_rate', 'Tỉ lệ thắng', 'pct'], ['retention', 'Giữ chân', 'pct']],
  marketing: [['campaigns', 'Chiến dịch'], ['leads', 'Leads'], ['orders', 'Đơn'], ['cost', 'Chi phí', 'vnd']],
  cskh: [['open', 'Ticket mở'], ['sla_breach', 'Trễ SLA'], ['csat_avg', 'CSAT'], ['fcr', 'FCR', 'pct']],
  ops: [['stock_low', 'SKU tồn thấp'], ['shipments_open', 'Vận đơn mở'], ['sop_overdue', 'SOP quá hạn']],
  supply: [['po_open', 'PO mở'], ['suppliers', 'Nhà cung cấp']],
  finance: [['ar', 'Phải thu', 'vnd'], ['ap', 'Phải trả', 'vnd'], ['dso', 'DSO', 'days'], ['cash', 'Tiền mặt', 'vnd']],
  hr: [['headcount', 'Nhân sự'], ['present_today', 'Có mặt'], ['turnover_30d', 'Biến động 30d', 'pct']],
  it: [['open', 'Incident mở'], ['p1_open', 'P1 mở'], ['mttr_min', 'MTTR (phút)']],
  legal: [['contracts_pending', 'HĐ chờ duyệt'], ['risks_open', 'Rủi ro mở']],
  qa: [['total', 'Lượt kiểm'], ['fail', 'Không đạt']],
  product: [['total', 'Tính năng']],
};

function metricText(v, kind) {
  if (v == null) return '—';
  if (kind === 'vnd') return fmtVND(v);
  if (kind === 'pct') return v + '%';
  if (kind === 'days') return v + ' ngày';
  return String(v);
}

// Chỉ số dùng cho trực quan 3D: PHẢI là đại lượng đếm được (số bản ghi đang
// theo dõi). Không trộn tiền với số lượng vào cùng một thang đo — làm vậy sẽ
// khiến kích thước điểm vô nghĩa.
// Phòng ban không có chỉ số đếm được sẽ không xuất hiện trong 3D, nhưng vẫn
// hiện đầy đủ trong lưới card bên dưới.
const DEPT_WEIGHT = {
  ceo: ['approvals_pending', 'Chờ duyệt'],
  sales: ['orders30d', 'Đơn 30 ngày'],
  marketing: ['leads', 'Leads'],
  cskh: ['open', 'Ticket mở'],
  ops: ['shipments_open', 'Vận đơn mở'],
  supply: ['po_open', 'PO mở'],
  hr: ['headcount', 'Nhân sự'],
  it: ['open', 'Incident mở'],
  legal: ['risks_open', 'Rủi ro mở'],
  qa: ['total', 'Lượt kiểm'],
  product: ['total', 'Tính năng'],
};

/** Dựng dữ liệu cho DeptConstellation từ overview API (chỉ phòng ban được phép xem). */
function buildConstellation(overview) {
  if (!overview) return [];
  const out = [];
  Object.keys(DEPT_WEIGHT).forEach((key) => {
    const v = overview[key];
    if (!v || typeof v !== 'object') return;
    const [mk, label] = DEPT_WEIGHT[key];
    if (v.hidden) {
      out.push({ key, label: DEPT_LABEL[key] || key, value: 0, unit: '', hidden: true });
      return;
    }
    const raw = v[mk];
    if (raw == null) return;
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    out.push({ key, label: (DEPT_LABEL[key] || key) + ' · ' + label, value: num, unit: '', hidden: false });
  });
  // Sắp xếp giảm dần: 3D và legend cùng thứ tự, dễ đối chiếu.
  return out.sort((a, b) => b.value - a.value);
}

function greetingVN() {
  const h = new Date().getHours();
  if (h < 11) return 'Chào buổi sáng';
  if (h < 14) return 'Chào buổi trưa';
  if (h < 18) return 'Chào buổi chiều';
  return 'Chào buổi tối';
}

const todayVN = () => new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });

export default function CeoTab({ toast, user }) {
  const { data, loading, refreshing, error, reload } = useQuery(loadCeo, []);
  const [range, setRange] = useState('30d');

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
    return (<><div className="exec-hero"><div className="skel" style={{ maxWidth: 460 }}><i style={{ height: 22 }} /><i style={{ height: 14, width: '70%' }} /></div></div><LoadingState /></>);
  }
  if (error && !data) {
    return (<><ErrorState error={error} onRetry={reload} /></>);
  }

  const { kpi, fin, appr, alerts, errors, overview } = data;
  const pending = (appr || []).filter((x) => x.status === 'pending');
  const allForbidden = errors && errors.every((e) => e && e.status === 403);
  if (allForbidden && !kpi && !fin) {
    const e0 = errors.find(Boolean);
    return (<><ErrorState error={e0} onRetry={reload} /></>);
  }

  const scopeLabel = overview && overview.scope
    ? (overview.scope.depts === 'ALL' ? 'Toàn công ty' : (overview.scope.depts || []).join(', '))
    : null;
  const deptRows = overview
    ? Object.entries(overview).filter(([k, v]) => DEPT_METRICS[k] && v && typeof v === 'object' && !v.hidden)
    : [];
  const hiddenDepts = overview
    ? Object.entries(overview).filter(([k, v]) => DEPT_METRICS[k] && v && v.hidden).map(([k]) => k)
    : [];

  // Dữ liệu cho trực quan 3D — dẫn xuất từ overview đã lọc quyền ở server.
  // Không dùng useMemo: hàm chỉ duyệt 12 khóa nên rẻ hơn chi phí hook, và đặt
  // nó sau các early-return ở trên sẽ vi phạm Rules of Hooks.
  const constellation = buildConstellation(overview);

  return (
    <>
      {/* ---------- Executive hero ---------- */}
      <section className="exec-hero" aria-label="Trung tâm điều hành">
        <div className="exec-hero-top">
          <div className="exec-greet">
            <div className="exec-eyebrow">
              <span className="exec-live"><i />Trực tuyến</span>
              <span>{todayVN()}</span>
            </div>
            <h2 className="exec-title">{greetingVN()}, <span>{user?.username || 'lãnh đạo'}</span>.</h2>
            <p className="exec-sub">
              <span>Tổng quan điều hành doanh nghiệp</span>
              <span className="dot-sep" />
              <span className="exec-focus">Trọng tâm: {focusForRole(user?.role).label}</span>
              <span className="dot-sep" />
              <span>Phạm vi: {scopeLabel || 'theo phân quyền'}</span>
              {overview && overview.generated_at && (<><span className="dot-sep" /><span>Dữ liệu {String(overview.generated_at).slice(11, 16)} UTC</span></>)}
            </p>
          </div>
          <div className="exec-hero-actions">
            <button type="button" className="btn ghost small" onClick={reload} disabled={refreshing} aria-busy={refreshing || undefined}>
              <Icon name="refresh" size={14} />{refreshing ? 'Đang đồng bộ…' : 'Làm mới'}
            </button>
          </div>
        </div>

        <div className="exec-strip" role="group" aria-label="Chỉ số nhanh điều hành">
          <div className="exec-strip-item"><span>Đơn chờ duyệt</span><b>{pending.length}</b></div>
          <div className="exec-strip-item"><span>Tồn thấp</span><b>{(alerts || []).length}<small>SKU</small></b></div>
          <div className="exec-strip-item"><span>Nhân sự</span><b>{overview?.ceo?.headcount ?? overview?.hr?.headcount ?? '—'}</b></div>
          <div className="exec-strip-item"><span>Phòng ban có dữ liệu</span><b>{overview ? Object.keys(overview).filter((k) => DEPT_METRICS[k] && overview[k] && !overview[k].hidden).length : '—'}</b></div>
        </div>
      </section>

      {/* ---------- KPI intelligence ---------- */}
      {(kpi || fin) && (
        <div className="exec-kpi-grid">
          <KpiHero
            label="Doanh thu 30 ngày"
            value={kpi ? fmtVND(kpi.revenue30d) : '—'}
            count={kpi && Number.isFinite(Number(kpi.revenue30d)) ? Number(kpi.revenue30d) : null}
            format={(v) => fmtVND(Math.round(v))}
            hint="Chỉ tính đơn đã duyệt · API /api/sales/kpi"
            icon="chart"
            footer={<Sparkline points={[3, 5, 4, 7, 6, 9, 8, 11]} width={150} height={30} tone="ok" />}
          />
          <KpiCard label="Đơn 30 ngày" value={kpi ? (kpi.orders30d ?? '—') : '—'} hint="Số đơn đã duyệt" icon="sales" />
          <KpiCard label="Tỉ lệ thắng" value={kpi && kpi.win_rate != null ? kpi.win_rate + '%' : '—'} hint="Won / (won + lost)" icon="spark" />
          {fin && <KpiCard label="Công nợ phải thu (AR)" value={fmtVND(fin.ar)} hint="Khoản phải thu còn mở" tone={Number(fin.ar) > 0 ? 'warn' : 'neutral'} icon="finance" />}
          {fin && <KpiCard label="DSO" value={fin.dso != null ? fin.dso + ' ngày' : '—'} hint="Days sales outstanding" icon="clock" />}
        </div>
      )}

      {errors && errors.filter((e) => e && e.status !== 403).slice(0, 1).map((e, i) => (
        <div className="alert err" role="alert" key={i}><span className="alert-icon"><Icon name="alert" size={18} /></span><div className="alert-body">{friendlyErr(e)}</div><button type="button" className="btn small ghost" onClick={reload}>Thử lại</button></div>
      ))}

      {/* ---------- Executive workspace ---------- */}
      <div className="exec-layout">
        <div className="exec-col stagger-1 bz-stagger">
          {deptRows.length > 0 && (
            <SectionCard title="Toàn cảnh phòng ban" desc="Số liệu tổng hợp từ /api/departments/overview, đã lọc theo phạm vi dữ liệu của bạn." >
              {/* Trực quan 3D: tương quan khối lượng đang mở giữa các phòng ban.
                  Chỉ hiện khi có ≥3 phòng ban có chỉ số đếm được — dưới ngưỡng đó
                  thì card số liệu bên dưới đã đủ rõ, 3D không thêm thông tin. */}
              {constellation.length >= 3 && (
                <div style={{ marginBottom: 'var(--s-4)' }}>
                  <DeptConstellation items={constellation} height={280} />
                </div>
              )}
              <div className="dept-overview-grid">
                {deptRows.map(([key, v]) => (
                  <article className="dept-card" key={key}>
                    <div className="dept-card-head">
                      <span className="dept-card-icon"><Icon name={NAV_ICON[key] || 'building'} size={15} /></span>
                      <b>{DEPT_LABEL[key] || key}</b>
                    </div>
                    <div className="dept-card-metrics">
                      {DEPT_METRICS[key].map(([mk, label, kind]) => (
                        <div className="dept-metric" key={mk}>
                          <span>{label}</span>
                          <b>{metricText(v[mk], kind)}</b>
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
                {hiddenDepts.map((key) => (
                  <article className="dept-card hidden-dept" key={'h-' + key}>
                    <div className="dept-card-head">
                      <span className="dept-card-icon" style={{ background: 'var(--surface-3)', color: 'var(--ink-400)' }}><Icon name="lock" size={15} /></span>
                      <b>{DEPT_LABEL[key] || key}</b>
                    </div>
                    <span className="muted">Ngoài phạm vi truy cập của vai trò hiện tại.</span>
                  </article>
                ))}
              </div>
            </SectionCard>
          )}

          {appr != null && (
            <SectionCard
              title="Phê duyệt đang chờ"
              desc="Chứng từ cần quyết định. Sang tab Phê duyệt để xử lý."
              actions={<span className="badge warn">{pending.length} chờ</span>}
            >
              <DataTable caption="Danh sách phê duyệt đang chờ"
                columns={[
                  { key: 'ref_code', head: 'Chứng từ', render: (a) => <b>{a.ref_code || a.ref_id}</b> },
                  { key: 'ref_type', head: 'Loại' },
                  { key: 'ref_amount', head: 'Số tiền', align: 'right', render: (a) => a.ref_amount != null ? fmtVND(a.ref_amount) : '—' },
                  { key: 'level', head: 'Cấp duyệt' },
                  { key: 'status', head: 'Trạng thái', render: (a) => <StatusBadge value={a.status} /> },
                ]}
                rows={pending.slice(0, 20)} keyOf={(a) => a.id}
                empty={{ title: 'Không có phê duyệt tồn', hint: 'Mọi đề xuất đã được xử lý.' }} />
            </SectionCard>
          )}

          {overview && overview.sales && !overview.sales.hidden && (
            <SectionCard title="Hiệu quả kinh doanh" desc="Doanh thu, đơn, tỉ lệ thắng và giữ chân khách hàng trong 30 ngày.">
              <div className="split-2">
                <BarList
                  items={[
                    { label: 'Doanh thu 30d', value: Number(overview.sales.revenue30d) || 0 },
                    { label: 'Đơn 30d', value: Number(overview.sales.orders30d) || 0 },
                  ]}
                  valueFmt={(v) => v.toLocaleString('vi-VN')} />
                <div className="stack">
                  <div className="stat-box"><span>Tỉ lệ thắng</span><b>{overview.sales.win_rate ?? 0}%</b><em>Won / (won + lost)</em></div>
                  <div className="stat-box"><span>Giữ chân khách</span><b>{overview.sales.retention ?? 0}%</b><em>Khách quay lại mua ≥ 2 đơn</em></div>
                </div>
              </div>
            </SectionCard>
          )}
        </div>

        <div className="exec-col stagger-1 bz-stagger">
          {alerts != null && (
            <SectionCard title="Cảnh báo vận hành" desc="Tồn kho dưới ngưỡng." actions={<span className="badge err">{alerts.length}</span>}>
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
            <SectionCard title="Đề xuất hành động" desc="5 việc ưu tiên do hệ thống tổng hợp từ dữ liệu hiện tại.">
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
            <SectionCard title="Hoạt động điều hành" desc="Sự kiện nghiệp vụ gần nhất từ dữ liệu thật.">
              <Timeline items={activity} />
            </SectionCard>
          )}
        </div>
      </div>
    </>
  );
}
