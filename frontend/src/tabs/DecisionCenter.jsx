// DecisionCenter.jsx — tab "Quyết định" của AI Control Tower.
// Chỉ hiển thị quyết định mức 3–4 đang chờ người phê duyệt; AI không tự nâng mức tự chủ.
import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, LoadingState, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';

const KIND_TONE = { fact: 'ok', strong_inference: 'ok', weak_inference: 'warn', hypothesis: 'warn', unknown: 'neutral' };
const CONF_TONE = { verified: 'ok', strong: 'ok', weak: 'warn', hypothesis: 'warn', unknown: 'neutral' };

export default function DecisionCenter({ toast, onChanged }) {
  const { data, loading, error, reload } = useQuery(() => api('/api/ai/decisions?needs_approval=1'), []);
  const [open, setOpen] = useState(null);
  const detail = useQuery(() => (open ? api(`/api/ai/decisions/${open}`) : Promise.resolve(null)), [open]);
  const m = useMutation(async (id, decision) => {
    await api(`/api/ai/decisions/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
    toast(decision === 'accepted' ? 'Đã chấp nhận quyết định' : 'Đã từ chối quyết định', 'ok');
    reload(); onChanged?.();
  });
  return (
    <>
      <SectionCard title="Quyết định cần thẩm quyền" desc="Mức 3–4 phải có người phê duyệt. AI không tự nâng mức tự chủ.">
        {loading && <LoadingState />}
        {error && <ErrorState error={error} onRetry={reload} />}
        {!loading && !error && (
          <DataTable
            rows={data || []}
            keyOf={(r) => r.id}
            empty="Không có quyết định nào đang chờ."
            columns={[
              { key: 'code', head: 'Mã', render: (r) => <code>{r.code}</code> },
              { key: 'problem', head: 'Vấn đề' },
              { key: 'dept_code', head: 'Phòng' },
              { key: 'governance_level', head: 'Mức', render: (r) => <StatusBadge value={`L${r.governance_level}`} tone={r.governance_level >= 4 ? 'err' : 'warn'} /> },
              { key: 'priority_score', head: 'Ưu tiên' },
              { key: 'confidence', head: 'Tin cậy', render: (r) => <StatusBadge value={r.confidence || 'unknown'} tone={CONF_TONE[r.confidence] || 'neutral'} /> },
              {
                key: 'act', head: '', render: (r) => (
                  <span className="btn-row">
                    <button type="button" className="btn small ghost" onClick={() => setOpen(r.id)}>Xem</button>
                    <button type="button" className="btn small" disabled={m.busy} onClick={() => m.run(r.id, 'accepted').catch((e) => toast(friendlyErr(e), 'err'))}>Chấp nhận</button>
                    <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run(r.id, 'rejected').catch((e) => toast(friendlyErr(e), 'err'))}>Từ chối</button>
                  </span>
                ),
              },
            ]}
          />
        )}
      </SectionCard>
      {open && (
        <SectionCard title={`Chi tiết quyết định #${open}`} desc="Bằng chứng, nguyên nhân, phương án — tất cả từ DB.">
          {detail.loading && <LoadingState />}
          {detail.error && <ErrorState error={detail.error} onRetry={detail.reload} />}
          {detail.data && (
            <>
              <DataTable
                rows={detail.data.findings || []}
                keyOf={(r) => r.id}
                empty="Chưa ghi finding nào cho quyết định này."
                columns={[
                  { key: 'dept_code', head: 'Phòng' },
                  { key: 'finding', head: 'Finding' },
                  { key: 'kind', head: 'Loại', render: (r) => <StatusBadge value={r.kind} tone={KIND_TONE[r.kind] || 'neutral'} /> },
                  { key: 'source_system', head: 'Nguồn' },
                ]}
              />
              <pre className="muted" style={{ whiteSpace: 'pre-wrap', fontSize: 12, marginTop: 12 }}>
                {JSON.stringify({ alternatives: detail.data.decision?.alternatives, impact: detail.data.decision?.impact, risks: detail.data.decision?.risks }, null, 2)}
              </pre>
            </>
          )}
        </SectionCard>
      )}
    </>
  );
}
