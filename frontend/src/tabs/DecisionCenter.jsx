// DecisionCenter.jsx — tab "Quyết định" của AI Control Tower.
// Chỉ hiển thị quyết định mức 3–4 đang chờ người phê duyệt; AI không tự nâng mức tự chủ.
import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { ConfirmDialog, DataTable, ErrorState, LoadingState, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';

const KIND_TONE = { fact: 'ok', strong_inference: 'ok', weak_inference: 'warn', hypothesis: 'warn', unknown: 'neutral' };
const CONF_TONE = { verified: 'ok', strong: 'ok', weak: 'warn', hypothesis: 'warn', unknown: 'neutral' };

function structured(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

function DecisionOptions({ decision }) {
  const options = structured(decision.alternatives);
  const impact = structured(decision.impact);
  const risks = structured(decision.risks);
  const strings = values => Array.isArray(values) ? values.filter(v => typeof v === 'string') : [];
  return <>
    {typeof impact?.note === 'string' && <p>Tác động{impact.quantified === false && ' chưa định lượng'} · {impact.note}</p>}
    {Array.isArray(options) && options.filter(o => typeof o?.title === 'string').map((option, index) =>
      <details className="decision-option" key={index}>
        <summary>{option.title}</summary>
        {typeof option.expected_benefit === 'string' && <p>{option.expected_benefit}</p>}
        {typeof option.time_to_impact === 'string' && <p>Thời gian dự kiến · {option.time_to_impact}</p>}
        {option.insufficient && typeof option.why === 'string' && <p>{option.why}</p>}
        {strings(option.risks).map((r, i) => <p key={i}>Rủi ro · {r}</p>)}
      </details>)}
    {strings(risks).map((r, i) => <p key={i}>{r}</p>)}
    {Array.isArray(risks?.conflicts) && risks.conflicts.length > 0 && <p>Có {risks.conflicts.length} mâu thuẫn cần xác minh.</p>}
    {strings(risks?.missing).map((r, i) => <p key={i}>Cần bổ sung · {r}</p>)}
  </>;
}

export default function DecisionCenter({ toast, onChanged, canDecide = false }) {
  const { data, loading, error, reload, lastUpdated, stale } = useQuery(({ signal }) => api('/api/ai/decisions?needs_approval=1', { signal }), []);
  const [open, setOpen] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const detail = useQuery(({ signal }) => (open ? api(`/api/ai/decisions/${open}`, { signal }) : Promise.resolve(null)), [open]);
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
        {!loading && data && (
          <DataTable
            breakdown={{ key: 'governance_level', title: 'Hồ sơ chờ theo cấp quản trị', type: 'bar', unit: 'hồ sơ', updatedAt: lastUpdated, stale }}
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
                    {canDecide && <>
                      <button type="button" className="btn small" disabled={m.busy} onClick={() => { m.setError(null); setConfirm({ row: r, decision: 'accepted' }); }}>Chấp nhận</button>
                      <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => { m.setError(null); setConfirm({ row: r, decision: 'rejected' }); }}>Từ chối</button>
                    </>}
                  </span>
                ),
              },
            ]}
          />
        )}
      </SectionCard>
      {open && (
        <SectionCard title={`Chi tiết quyết định #${open}`} desc="Bằng chứng, nguyên nhân và phương án liên quan." actions={<button type="button" className="btn small ghost" onClick={() => setOpen(null)}>Đóng</button>}>
          {detail.loading && <LoadingState />}
          {detail.error && <ErrorState error={detail.error} onRetry={detail.reload} />}
          {detail.data && String(detail.data.decision?.id) === String(open) && (
            <>
              <DataTable
                rows={detail.data.findings || []}
                keyOf={(r) => r.id}
                empty="Chưa ghi finding nào cho quyết định này."
                columns={[
                  { key: 'dept_code', head: 'Phòng' },
                  { key: 'finding', head: 'Phát hiện' },
                  { key: 'kind', head: 'Loại', render: (r) => <StatusBadge value={r.kind} tone={KIND_TONE[r.kind] || 'neutral'} /> },
                  { key: 'source_system', head: 'Nguồn' },
                ]}
              />
              <DecisionOptions decision={detail.data.decision} />
            </>
          )}
        </SectionCard>
      )}
      <ConfirmDialog open={!!confirm} danger={confirm?.decision === 'rejected'}
        title={confirm?.decision === 'accepted' ? 'Chấp nhận quyết định?' : 'Từ chối quyết định?'}
        body={confirm && <><p>{confirm.row.code} · {confirm.row.problem}</p>{m.error && <div className="alert err" role="alert">{friendlyErr(m.error)}</div>}</>}
        disabled={!canDecide || stale || !data?.some(r => r.id === confirm?.row.id && r.governance_level === confirm.row.governance_level && r.problem === confirm.row.problem)} busy={m.busy} onCancel={() => setConfirm(null)}
        onConfirm={() => m.run(confirm.row.id, confirm.decision).then(() => setConfirm(null)).catch(() => {})} />
    </>
  );
}
