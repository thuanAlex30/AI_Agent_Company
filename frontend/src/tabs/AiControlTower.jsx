import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, KpiCard, LoadingState, PageHeader, SectionCard, StatusBadge, Tabs, useMutation, EmptyState } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

async function loadTower() {
  const tower = await api('/api/ai/control-tower');
  // Model service co the offline: khong duoc lam hong Control Tower.
  let model = null;
  try { model = await api('/api/ai/model-status'); } catch { model = { reachable: false, degraded: true }; }
  return { ...tower, model_status: model };
}

// Intelligence Center nap rieng khi mo tab (reasoning chay tren du lieu that,
// nen khong gop vao lan tai dau tien cua Control Tower).
async function loadIntelligence(issue) {
  return api(`/api/ai/intelligence?issue=${encodeURIComponent(issue || 'revenue_drop')}`);
}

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

const STATUS_TONE = { critical: 'err', attention: 'warn', ok: 'ok', unknown: 'neutral', error: 'err', not_registered: 'neutral', online: 'ok', degraded: 'warn', offline: 'err', disabled: 'neutral' };

/** Trang thai that tu DB: khong hien "online" neu chua dang ky. */
function AgentGrid({ agents }) {
  if (!agents || !agents.length) return <EmptyState title="Chưa có agent nào được đăng ký" hint="Agent được đăng ký khi backend khởi động." />;
  return (
    <div className="agent-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
      {agents.map((a) => (
        <div key={a.key} className="card" style={{ padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong>{a.name}</strong>
            <StatusBadge value={a.status} tone={STATUS_TONE[a.status] || 'neutral'} />
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{a.dept} · {a.modelTier}</div>
          {a.circuit_state && <div className="muted" style={{ fontSize: 12 }}>circuit: {a.circuit_state}</div>}
          {a.budget && <div className="muted" style={{ fontSize: 12 }}>token: {a.budget.used}/{a.budget.daily}</div>}
        </div>
      ))}
    </div>
  );
}

/** Intelligence Center: RCA + findings + mau thuan + thong tin thieu. */
function IntelligenceCenter() {
  const [issue, setIssue] = useState('revenue_drop');
  const { data, loading, error, reload } = useQuery(() => loadIntelligence(issue), [issue]);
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
            <button type="button" className="btn small ghost" onClick={() => reload()}>Phân tích lại</button>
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
        <DataTable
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
        <DataTable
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
        <DataTable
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

/** Decision Center: quyet dinh dang cho nguoi, co uu tien + phuong an. */
function DecisionCenter({ toast, onChanged }) {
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

export default function AiControlTower({ toast }) {
  const { data, loading, error, reload } = useQuery(loadTower, []);
  const [tab, setTab] = useState('overview');
  const m = useMutation(async (kind, payload) => {
    if (kind === 'takeover') {
      await api(`/api/ai/fallback/${payload.id}/takeover`, { method: 'POST', body: JSON.stringify({ note: 'Tiep quan tu Control Tower' }) });
      toast('Đã tiếp quản', 'ok'); reload();
    } else if (kind === 'reconcile') {
      const r = await api('/api/ai/reconcile', { method: 'POST', body: JSON.stringify({}) });
      toast(`Đối soát: ${r.requeued || 0} task đưa lại hàng đợi, ${r.keptHuman || 0} giữ cho người`, 'ok'); reload();
    } else if (kind === 'orchestrate') {
      const r = await api('/api/ai/orchestrate/run', { method: 'POST', body: JSON.stringify({ limit: 10 }) });
      toast(`Đã xử lý ${r.claimed || 0} sự kiện`, 'ok'); reload();
    } else if (kind === 'work') {
      const r = await api('/api/ai/tasks/run', { method: 'POST', body: JSON.stringify({ limit: 10 }) });
      const done = (r.results || []).filter((x) => x.status === 'completed').length;
      const human = (r.results || []).filter((x) => x.status === 'needs_human' || x.status === 'requires_human').length;
      toast(`Chạy ${r.claimed || 0} nhiệm vụ: ${done} hoàn thành có xác minh, ${human} chuyển người`, 'ok'); reload();
    }
  });

  if (loading) return (<><PageHeader title="AI Control Tower" desc="Đang đọc trạng thái điều hành…" /><LoadingState /></>);
  if (error) return (<><PageHeader title="AI Control Tower" /><ErrorState error={error} onRetry={reload} /></>);

  const h = data.health || {};
  const model = data.model_status || null;
  const tasks = data.tasks || {};
  const actions = data.actions || {};
  const fallback = data.fallback || [];
  // V15.2: pham vi du lieu do BACKEND quyet dinh. Frontend chi HIEN THI dung
  // pham vi do (khong tu mo rong, khong tu loc lai theo quyen doan tu ten role).
  const healthScope = h.scope || null;
  const learningScope = data.learning_center?.scope || null;
  const scopeText = (s) => (!s ? null
    : s.level === 'enterprise' ? 'Toàn doanh nghiệp'
      : Array.isArray(s.depts) && s.depts.length ? `Phòng ban: ${s.depts.join(', ')}`
        : 'Không có phạm vi phòng ban');

  return (
    <>
      <PageHeader
        title="AI Control Tower"
        eyebrow="AI Operating System"
        desc={`Trạng thái AI điều hành, việc đang chạy, hành động đã thực thi và hàng đợi tiếp quản của người.${scopeText(healthScope) ? ` Phạm vi dữ liệu của bạn: ${scopeText(healthScope)}.` : ''}`}
        actions={(
          <span className="btn-row">
            <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('orchestrate').catch((e) => toast(friendlyErr(e), 'err'))}><Icon name="refresh" size={14} />Chạy 1 vòng</button>
            <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('work').catch((e) => toast(friendlyErr(e), 'err'))}><Icon name="spark" size={14} />Thực thi nhiệm vụ</button>
            <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('reconcile').catch((e) => toast(friendlyErr(e), 'err'))}><Icon name="refresh" size={14} />Đối soát</button>
          </span>
        )}
      />

      <div className="kpis" role="list" aria-label="Chỉ số AI vận hành">
        <KpiCard label="Trạng thái AI" value={h.status || '—'} hint="healthy / degraded" icon="spark" tone={h.status === 'healthy' ? 'ok' : 'warn'} />
        <KpiCard label="Model" value={model?.model ? String(model.model).split('/').pop() : '—'} hint={model ? (model.available ? `${model.provider || 'llm'} · sẵn sàng` : 'AI không sẵn sàng — chạy chế độ suy giảm') : 'chưa đọc được'} icon="spark" tone={model?.available ? 'ok' : 'warn'} />
        <KpiCard label="Sự kiện chờ" value={h.events?.pending ?? '—'} hint="ai_events pending" icon="refresh" tone={Number(h.events?.dead) > 0 ? 'err' : 'neutral'} />
        <KpiCard label="Task quá hạn" value={tasks.overdue ?? '—'} hint="quá SLA" icon="clock" tone={Number(tasks.overdue) > 0 ? 'err' : 'ok'} />
        <KpiCard label="Cần người tiếp quản" value={h.fallback?.open ?? '—'} hint="human fallback" icon="alert" tone={Number(h.fallback?.open) > 0 ? 'warn' : 'ok'} />
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        ariaLabel="Chọn mục AI"
        items={[
          { id: 'overview', label: 'Điều hành' },
          { id: 'intelligence', label: 'Intelligence' },
          { id: 'decisions', label: `Quyết định (${data.decision_center?.needs_approval ?? 0})` },
          { id: 'risk', label: `Rủi ro (${data.risk_center?.items?.length ?? 0})` },
          { id: 'workforce', label: 'AI Workforce' },
          { id: 'learning', label: 'Học' },
          { id: 'agents', label: `Agents (${(data.agents || []).length})` },
          { id: 'tasks', label: 'Nhiệm vụ' },
          { id: 'actions', label: 'Hành động AI' },
          { id: 'fallback', label: `Tiếp quản (${fallback.length})` },
        ]}
      />

      {tab === 'overview' && (
        <>
          <SectionCard title="Vấn đề đang phát sinh" desc="Kế hoạch AI đã tạo từ dữ liệu thật (ai_plans).">
            <DataTable
              rows={data.plans || []}
              keyOf={(r) => r.id}
              empty="Chưa có kế hoạch nào. Central AI tạo kế hoạch khi có sự kiện điều hành."
              columns={[
                { key: 'code', head: 'Mã', render: (r) => <code>{r.code}</code> },
                { key: 'objective', head: 'Mục tiêu' },
                { key: 'dept_code', head: 'Phòng' },
                { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
                { key: 'created_at', head: 'Lúc', render: (r) => String(r.created_at || '').slice(0, 16).replace('T', ' ') },
              ]}
            />
          </SectionCard>
          <SectionCard title="Sức khỏe AI" desc="Circuit breaker và hàng đợi sự kiện.">
            <DataTable
              rows={h.agents || []}
              keyOf={(r) => r.key}
              empty="Chưa có agent được đăng ký."
              columns={[
                { key: 'key', head: 'Agent', render: (r) => <code>{r.key}</code> },
                { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} tone={STATUS_TONE[r.status] || 'neutral'} /> },
                { key: 'circuit_state', head: 'Circuit', render: (r) => <StatusBadge value={r.circuit_state || '—'} tone={r.circuit_state === 'open' ? 'err' : 'ok'} /> },
                { key: 'consecutive_failures', head: 'Lỗi liên tiếp' },
                { key: 'last_heartbeat_at', head: 'Nhịp tim', render: (r) => (r.last_heartbeat_at ? String(r.last_heartbeat_at).slice(0, 16).replace('T', ' ') : '—') },
              ]}
            />
          </SectionCard>
        </>
      )}

      {tab === 'intelligence' && <IntelligenceCenter />}

      {tab === 'decisions' && <DecisionCenter toast={toast} onChanged={reload} />}

      {tab === 'risk' && (
        <SectionCard title="Enterprise Risk Center" desc="Finding mâu thuẫn hoặc bằng chứng yếu trong 7 ngày (theo phạm vi phòng ban của bạn).">
          <div className="kpis" role="list" aria-label="Chỉ số rủi ro">
            <KpiCard label="Mục rủi ro" value={data.risk_center?.items?.length ?? 0} hint="finding cần xem" icon="alert" tone={(data.risk_center?.items?.length ?? 0) ? 'warn' : 'ok'} />
            <KpiCard label="Mâu thuẫn" value={data.risk_center?.conflicts ?? 0} hint="số liệu không khớp" icon="alert" tone={(data.risk_center?.conflicts ?? 0) ? 'err' : 'ok'} />
            <KpiCard label="Bằng chứng yếu" value={data.risk_center?.low_evidence ?? 0} hint="hypothesis/unknown" icon="spark" tone="neutral" />
            <KpiCard label="AR quá hạn" value={data.risk_center?.financial_exposure?.ar_overdue ?? '—'} hint={data.risk_center?.financial_exposure?.ar_overdue_count == null ? 'chưa có dữ liệu' : `${data.risk_center.financial_exposure.ar_overdue_count} khoản`} icon="clock" tone={Number(data.risk_center?.financial_exposure?.ar_overdue) > 0 ? 'err' : 'ok'} />
          </div>
          <DataTable
            rows={data.risk_center?.items || []}
            keyOf={(r) => r.id}
            empty="Không có rủi ro nào được ghi nhận."
            columns={[
              { key: 'dept_code', head: 'Phòng' },
              { key: 'agent_key', head: 'Agent' },
              { key: 'finding', head: 'Phát hiện' },
              { key: 'kind', head: 'Loại', render: (r) => <StatusBadge value={r.kind} tone={KIND_TONE[r.kind] || 'neutral'} /> },
              { key: 'confidence', head: 'Tin cậy', render: (r) => (r.confidence == null ? '—' : Number(r.confidence).toFixed(2)) },
              { key: 'observed_at', head: 'Lúc', render: (r) => String(r.observed_at || '').slice(0, 16).replace('T', ' ') },
            ]}
          />
        </SectionCard>
      )}

      {tab === 'workforce' && (
        <>
          <SectionCard title="AI Workforce Center" desc="Agent trong phạm vi của bạn: trạng thái, circuit, ngân sách token đọc từ DB. Agent ngoài phạm vi không hiển thị chi tiết.">
            <div className="kpis" role="list" aria-label="Chỉ số lực lượng AI">
              <KpiCard label="Agent" value={data.ai_workforce?.agents_total ?? 0} hint="trong phạm vi của bạn" icon="team" tone="neutral" />
              <KpiCard label="Hàng đợi" value={data.ai_workforce?.queue_depth ?? 0} hint="task chờ nhận" icon="refresh" tone="neutral" />
              <KpiCard label="Cần người" value={data.ai_workforce?.escalation_open ?? 0} hint="fallback đang mở" icon="alert" tone={(data.ai_workforce?.escalation_open ?? 0) ? 'warn' : 'ok'} />
            </div>
            <DataTable
              rows={data.ai_workforce?.agents || []}
              keyOf={(r) => r.key}
              empty="Chưa có agent nào."
              columns={[
                { key: 'key', head: 'Agent', render: (r) => <code>{r.key}</code> },
                { key: 'dept', head: 'Phòng' },
                { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} tone={STATUS_TONE[r.status] || 'neutral'} /> },
                { key: 'circuit_state', head: 'Circuit', render: (r) => <StatusBadge value={r.circuit_state || '—'} tone={r.circuit_state === 'open' ? 'err' : 'ok'} /> },
                { key: 'budget', head: 'Token', render: (r) => (r.budget ? `${r.budget.used}/${r.budget.daily}` : '—') },
                { key: 'last_heartbeat_at', head: 'Nhịp tim', render: (r) => (r.last_heartbeat_at ? String(r.last_heartbeat_at).slice(0, 16).replace('T', ' ') : '—') },
              ]}
            />
          </SectionCard>
        </>
      )}

      {tab === 'learning' && (
        <SectionCard title="Learning Center" desc={`Đo bằng kết quả thật trong DB — tỷ lệ null nghĩa là chưa đủ mẫu, không phải 0.${scopeText(learningScope) ? ` Phạm vi: ${scopeText(learningScope)}.` : ''}`}>
          {learningScope && learningScope.level !== 'enterprise' && (
            <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
              Các chỉ số dưới đây chỉ tính trên dữ liệu thuộc {scopeText(learningScope)} — không phải số liệu toàn doanh nghiệp.
            </p>
          )}
          <div className="kpis" role="list" aria-label="Chỉ số học">
            {[['execution_success_rate', 'Thực thi thành công'], ['verification_success_rate', 'Xác minh thành công'],
              ['decision_acceptance_rate', 'Quyết định được nhận'], ['diagnosis_accuracy', 'Chẩn đoán đúng'],
              ['replanning_effectiveness', 'Hiệu quả replan'], ['escalation_frequency', 'Tỷ lệ chuyển người'],
              ['false_positive_rate', 'Báo động sai'], ['time_to_resolution_min', 'Phút đến khi xong'],
              ['cost_per_completed_objective', 'Chi phí/mục tiêu']].map(([k, label]) => {
              const v = data.learning_center?.[k];
              return <KpiCard key={k} label={label} value={v == null ? 'chưa đủ dữ liệu' : (typeof v === 'number' ? Math.round(v * 100) / 100 : v)} hint={`mẫu: ${data.learning_center?.samples?.[k] ?? 0}`} icon="spark" tone={v == null ? 'neutral' : 'ok'} />;
            })}
          </div>
          <DataTable
            rows={data.learning_center?.agent_performance || []}
            keyOf={(r) => r.agent}
            empty="Chưa có dữ liệu hiệu quả theo agent."
            columns={[
              { key: 'agent', head: 'Agent' },
              { key: 'total', head: 'Tổng task' },
              { key: 'completed', head: 'Xong' },
              { key: 'failed', head: 'Lỗi' },
              { key: 'verified', head: 'Có xác minh' },
              { key: 'success_rate', head: 'Tỷ lệ', render: (r) => (r.success_rate == null ? 'chưa đủ dữ liệu' : `${Math.round(r.success_rate * 100)}%`) },
              { key: 'effectiveness', head: 'Hiệu quả', render: (r) => (r.effectiveness == null ? 'chưa đủ dữ liệu' : `${Math.round(r.effectiveness * 100)}%`) },
            ]}
          />
          <p className="muted" style={{ fontSize: 12 }}>
            Policy drift: {data.learning_center?.policy_drift_blocked ? 'đã chặn' : 'chưa rõ'} · lần cố đổi chính sách: {data.learning_center?.policy_drift_attempts ?? 0}.
            Học không được phép sửa permission matrix, hạn mức tài chính hay tool allowlist.
          </p>
        </SectionCard>
      )}

      {tab === 'agents' && (
        <SectionCard title="Department AI + Central Orchestrator" desc="Trạng thái lấy từ DB (không tự nhận 'online'). Chỉ agent trong phạm vi phòng ban của bạn được hiển thị chi tiết.">
          <AgentGrid agents={data.agents} />
        </SectionCard>
      )}

      {tab === 'tasks' && (
        <SectionCard title="Nhiệm vụ AI Workforce" desc="AI giao việc cho agent hoặc nhân sự; SLA theo dõi tự động.">
          <DataTable
            rows={tasks.recent || []}
            keyOf={(r) => r.id}
            empty="Chưa có nhiệm vụ nào."
            columns={[
              { key: 'code', head: 'Mã', render: (r) => <code>{r.code}</code> },
              { key: 'objective', head: 'Mục tiêu' },
              { key: 'dept_code', head: 'Phòng' },
              { key: 'assignee_agent', head: 'Giao cho', render: (r) => r.assignee_agent || (r.assignee_user ? `user#${r.assignee_user}` : '—') },
              { key: 'priority', head: 'Ưu tiên', render: (r) => <StatusBadge value={r.priority} /> },
              { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
              { key: 'sla_due_at', head: 'SLA', render: (r) => (r.sla_due_at ? String(r.sla_due_at).slice(0, 16).replace('T', ' ') : '—') },
            ]}
          />
        </SectionCard>
      )}

      {tab === 'actions' && (
        <>
          <SectionCard title="Hành động AI đã thực thi" desc="Mỗi hành động có policy decision + kết quả xác minh (ai_actions).">
            <DataTable
              rows={actions.recent || []}
              keyOf={(r) => r.id}
              empty="Chưa có hành động nào."
              columns={[
                { key: 'tool', head: 'Tool', render: (r) => <code>{r.tool}</code> },
                { key: 'agent_key', head: 'Agent' },
                { key: 'autonomy_level', head: 'Mức', render: (r) => `L${r.autonomy_level}` },
                { key: 'status', head: 'Kết quả', render: (r) => <StatusBadge value={r.status} tone={r.status === 'executed' ? 'ok' : (r.status === 'denied' ? 'err' : 'warn')} /> },
                { key: 'created_at', head: 'Lúc', render: (r) => String(r.created_at || '').slice(0, 16).replace('T', ' ') },
              ]}
            />
          </SectionCard>
          <SectionCard title="Bị chặn bởi policy" desc="AI đã cố làm nhưng không được phép (không được tự mở quyền).">
            <DataTable
              rows={actions.blocked || []}
              keyOf={(r) => r.id}
              empty="Không có hành động nào bị chặn."
              columns={[
                { key: 'tool', head: 'Tool', render: (r) => <code>{r.tool}</code> },
                { key: 'agent_key', head: 'Agent' },
                { key: 'status', head: 'Lý do', render: (r) => <StatusBadge value={r.status} tone={r.status === 'requires_human' ? 'warn' : 'err'} /> },
                { key: 'error', head: 'Chi tiết', render: (r) => <span className="muted">{r.error || '—'}</span> },
              ]}
            />
          </SectionCard>
        </>
      )}

      {tab === 'fallback' && (
        <SectionCard title="Human Fallback" desc="Việc AI không làm được / cần người có thẩm quyền. Tiếp quản sẽ gán cho bạn.">
          <DataTable
            rows={fallback}
            keyOf={(r) => r.id}
            empty="Không có việc nào cần người tiếp quản."
            columns={[
              { key: 'id', head: '#', render: (r) => <code>#{r.id}</code> },
              { key: 'agent_key', head: 'Agent' },
              { key: 'reason', head: 'Lý do' },
              { key: 'severity', head: 'Mức', render: (r) => <StatusBadge value={r.severity} /> },
              { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} tone={r.status === 'taken_over' ? 'warn' : 'err'} /> },
              {
                key: 'act', head: '', render: (r) => (r.status === 'open' ? (
                  <button type="button" className="btn small" disabled={m.busy} onClick={() => m.run('takeover', { id: r.id }).catch((e) => toast(friendlyErr(e), 'err'))}>Tiếp quản</button>
                ) : '—'),
              },
            ]}
          />
        </SectionCard>
      )}
    </>
  );
}
