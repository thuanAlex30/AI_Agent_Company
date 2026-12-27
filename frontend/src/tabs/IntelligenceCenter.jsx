// IntelligenceCenter.jsx — tab "Intelligence" của AI Control Tower.
// RCA + findings + mâu thuẫn + thông tin thiếu; mọi số đọc từ DB, không suy diễn.
import { useState } from 'react';
import { api } from '../api.js';
import { useQuery } from '../hooks/useApi.js';
import { DataTable, ErrorState, KpiCard, LoadingState, SectionCard, StatusBadge } from '../components/ui.jsx';

const ISSUES = [
  { id: 'revenue_drop', label: 'Doanh thu giảm' },
  { id: 'stock_out_risk', label: 'Nguy cơ hết hàng' },
  { id: 'cash_gap', label: 'Thiếu tiền mặt' },
  { id: 'sla_breach', label: 'Vi phạm SLA' },
  { id: 'approval_backlog', label: 'Tồn phê duyệt' },
  { id: 'it_incident', label: 'Sự cố IT' },
];

const KIND_TONE = { fact: 'ok', strong_inference: 'ok', weak_inference: 'warn', hypothesis: 'warn', unknown: 'neutral' };
const CONF_TONE = { verified: 'ok', strong: 'ok', weak: 'warn', hypothesis: 'warn', unknown: 'neutral' };

// Intelligence Center nạp riêng khi mở tab (reasoning chạy trên dữ liệu thật,
// nên không gộp vào lần tải đầu tiên của Control Tower).
const loadIntelligence = (issue, signal) => api(`/api/ai/intelligence?issue=${encodeURIComponent(issue || 'revenue_drop')}`, { signal });

export default function IntelligenceCenter() {
  const [issue, setIssue] = useState('revenue_drop');
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal }) => loadIntelligence(issue, signal), [issue]);
  const rca = data?.rca || null;
  return (
    <>
      <SectionCard
        title="Phân tích nguyên nhân gốc rễ"
        desc="Central Intelligence hỏi các phòng ban liên quan, tổng hợp bằng chứng và giữ lại cả mâu thuẫn."
        actions={(
          <span className="btn-row">
            <select className="input" value={issue} onChange={(e) => setIssue(e.target.value)} aria-label="Chọn vấn đề">
              {ISSUES.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
            </select>
            <button type="button" className="btn small ghost" disabled={loading || refreshing} onClick={() => reload()}>{refreshing ? 'Đang cập nhật…' : 'Phân tích lại'}</button>
          </span>
        )}
      >
        {loading && <LoadingState />}
        {error && <ErrorState error={error} onRetry={reload} />}
        {rca && (
          <>
            <div className="kpis" role="list" aria-label="Kết luận phân tích">
              <KpiCard label="Độ tin cậy" value={rca.confidence?.label || 'unknown'} hint={rca.confidence?.score == null ? 'chưa đủ bằng chứng' : `điểm ${rca.confidence.score}`} icon="spark" tone={CONF_TONE[rca.confidence?.label] || 'neutral'} />
              <KpiCard label="Mức độ" value={rca.severity || 'unknown'} hint="tính từ dữ liệu thật" icon="alert" tone={rca.severity === 'high' ? 'err' : rca.severity === 'medium' ? 'warn' : 'neutral'} />
              <KpiCard label="Phòng ban đã hỏi" value={(rca.domains || []).length} hint={(rca.domains || []).map((d) => d.dept).join(', ') || '—'} icon="team" tone="neutral" />
              <KpiCard label="Mâu thuẫn" value={(rca.conflicts || []).length} hint="không tự chọn bên thuận tiện" icon="alert" tone={(rca.conflicts || []).length ? 'warn' : 'ok'} />
            </div>
            <pre className="muted" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{data.summary}</pre>
          </>
        )}
      </SectionCard>

      <SectionCard title="Nguyên nhân khả năng nhất" desc="Xếp theo loại bằng chứng (fact mạnh nhất) rồi độ tin cậy.">
        <DataTable detailTitle="Chi tiết phân tích"
          breakdown={{ key: 'kind', title: 'Phân loại bằng chứng', type: 'distribution', unit: 'nguyên nhân', updatedAt: lastUpdated, stale }}
            rows={rca?.likely_causes || []}
          keyOf={(r) => `${r.dept}-${r.cause}`}
          empty="Chưa đủ bằng chứng để xếp hạng nguyên nhân."
          columns={[
            { key: 'cause', head: 'Nguyên nhân' },
            { key: 'dept', head: 'Phòng' },
            { key: 'kind', head: 'Loại', render: (r) => <StatusBadge value={r.kind} tone={KIND_TONE[r.kind] || 'neutral'} /> },
            { key: 'confidence', head: 'Tin cậy', render: (r) => (r.confidence == null ? '—' : Number(r.confidence).toFixed(2)) },
            { key: 'evidence_against', head: 'Phản bác', render: (r) => ((r.evidence_against || []).length ? r.evidence_against.join('; ') : '—') },
          ]}
        />
      </SectionCard>

      <SectionCard title="Mâu thuẫn dữ liệu" desc="Hai phòng ban cho số khác nhau: giữ cả hai phía để người kiểm tra.">
        <DataTable detailTitle="Chi tiết phân tích"
          rows={rca?.conflicts || []}
          keyOf={(r) => r.group}
          empty="Không có mâu thuẫn."
          columns={[
            { key: 'group', head: 'Nhóm' },
            { key: 'sides', head: 'Các phía', render: (r) => (r.sides || []).join(' | ') },
            { key: 'resolution', head: 'Xử lý', render: (r) => <span className="muted">{r.resolution}</span> },
          ]}
        />
      </SectionCard>

      <SectionCard title="Cần điều tra tiếp" desc="Thông tin còn thiếu và việc nên kiểm tra trước khi kết luận.">
        <DataTable detailTitle="Chi tiết phân tích"
          rows={[...(rca?.missing_information || []).map((x) => ({ kind: 'thiếu dữ liệu', text: x })), ...(rca?.recommended_investigation || []).map((x) => ({ kind: 'điều tra', text: x }))]}
          keyOf={(r) => `${r.kind}-${r.text}`}
          empty="Không có."
          columns={[
            { key: 'kind', head: 'Loại', render: (r) => <StatusBadge value={r.kind} tone={r.kind === 'thiếu dữ liệu' ? 'warn' : 'neutral'} /> },
            { key: 'text', head: 'Nội dung' },
          ]}
        />
      </SectionCard>
    </>
  );
}
