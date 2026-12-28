// DeptOverview.jsx — khối "Toàn cảnh phòng ban" của Dashboard CEO.
// Chỉ đọc key CÓ THẬT trong /api/departments/overview (đã lọc quyền ở server),
// không suy diễn thêm số liệu; phòng ban ngoài phạm vi hiện thẻ khóa.
import { SectionCard } from '../components/ui.jsx';
import { Icon, NAV_ICON } from '../components/icons.jsx';
import DeptConstellation from '../components/DeptConstellation.jsx';
import { fmtVND } from '../api.js';

const DEPT_LABEL = {
  ceo: 'Ban điều hành', sales: 'Kinh doanh', marketing: 'Marketing', cskh: 'CSKH',
  ops: 'Vận hành', supply: 'Cung ứng', finance: 'Tài chính', hr: 'Nhân sự',
  it: 'Công nghệ', legal: 'Pháp chế', qa: 'Chất lượng', product: 'Sản phẩm',
};

// metric hiển thị cho từng khối phòng ban (chỉ đọc key có thật trong overview API).
export const DEPT_METRICS = {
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
// theo dõi). Không trộn tiền với số lượng vào cùng một thang đo.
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
    if (v.status === 'error' || v.error) return;
    const raw = v[mk];
    if (raw == null) return;
    const num = Number(raw);
    if (!Number.isFinite(num)) return;
    out.push({ key, label: (DEPT_LABEL[key] || key) + ' · ' + label, value: num, unit: '', hidden: false });
  });
  // Sắp xếp giảm dần: 3D và legend cùng thứ tự, dễ đối chiếu.
  return out.sort((a, b) => b.value - a.value);
}

export default function DeptOverview({ overview, busy, onRetry }) {
  const deptRows = overview
    ? Object.entries(overview).filter(([k, v]) => DEPT_METRICS[k] && v && typeof v === 'object' && !v.hidden)
    : [];
  const hiddenDepts = overview
    ? Object.entries(overview).filter(([k, v]) => DEPT_METRICS[k] && v && v.hidden).map(([k]) => k)
    : [];
  if (!deptRows.length && !hiddenDepts.length) return null;
  const constellation = buildConstellation(overview);

  return (
    <SectionCard title="Toàn cảnh phòng ban" desc="Các chỉ số chính của từng phòng ban trong phạm vi bạn được xem.">
      {/* Trực quan 3D: tương quan khối lượng đang mở giữa các phòng ban.
          Chỉ hiện khi có ≥3 phòng ban có chỉ số đếm được — dưới ngưỡng đó
          thì card số liệu bên dưới đã đủ rõ, 3D không thêm thông tin. */}
      {constellation.filter(item => !item.hidden).length >= 3 && (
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
            {(v.status === 'error' || v.error) && <p className="muted" role="status">
              {v.updatedAt ? 'Dữ liệu cũ lúc ' + new Date(v.updatedAt).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }) : 'Tạm thời không tải được dữ liệu.'}
              {onRetry && <button type="button" className="btn small ghost" disabled={busy} onClick={onRetry}>Thử lại</button>}
            </p>}
            {((v.status !== 'error' && !v.error) || v.updatedAt) && <div className="dept-card-metrics">
              {DEPT_METRICS[key].map(([mk, label, kind]) => (
                <div className="dept-metric" key={mk}>
                  <span>{label}</span>
                  <b>{metricText(v[mk], kind)}</b>
                </div>
              ))}
            </div>}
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
  );
}
