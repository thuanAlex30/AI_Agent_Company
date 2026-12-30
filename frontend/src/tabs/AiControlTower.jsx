import { AnalyticsChart } from '../components/AnalyticsChart.jsx';
import { useState } from 'react';
import { api } from '../api.js';
import { useUnconfirmedRequest } from '../hooks/useUnconfirmedRequest.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { ConfirmDialog, DataTable, Drawer, Timeline, ErrorState, KpiCard, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, statusLabel, Tabs, useMutation, EmptyState } from '../components/ui.jsx';
import { useSearch, normText } from '../hooks/useSearch.js';
import { Icon } from '../components/icons.jsx';
import IntelligenceCenter from './IntelligenceCenter.jsx';
import DecisionCenter from './DecisionCenter.jsx';

async function loadTower({ signal, previous } = {}) {
  const historyRequestedAt = Date.now();
  const [tower, model] = await Promise.all([
    api('/api/ai/control-tower', { signal }),
    previous?.errors?.[1]?.status === 403 ? { error: previous.errors[1] } : api('/api/ai/model-status', { signal }).then(value => ({ value }), error => {
      if (error.status === 401 || error.code === 'AUTH_EXPIRED') throw error;
      return { error };
    }),
  ]);
  return { ...tower, historyRequestedAt, model_status: model.value ?? null, errors: [null, model.error ?? null] };
}

const taskTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
});
function displayTime(value) {
  const stamp = value && Date.parse(value);
  return Number.isFinite(stamp) ? taskTime.format(stamp) : '—';
}

function verificationLabel(task) {
  if (task.status === 'completed' && displayTime(task.verified_at) !== '—') return 'Đã xác minh';
  if (task.status === 'verification_pending') return 'Chờ xác minh';
  return task.requires_verification === false ? 'Không yêu cầu' : 'Chưa có xác nhận';
}

const KIND_TONE = { fact: 'ok', strong_inference: 'ok', weak_inference: 'warn', hypothesis: 'warn', unknown: 'neutral' };
const CONF_TONE = { verified: 'ok', strong: 'ok', weak: 'warn', hypothesis: 'warn', unknown: 'neutral' };

const STATUS_TONE = { stale: 'warn', critical: 'err', attention: 'warn', ok: 'ok', unknown: 'neutral', error: 'err', not_registered: 'neutral', online: 'ok', degraded: 'warn', offline: 'err', disabled: 'neutral' };
const ACTIONS = {
  orchestrate: { title: 'Chạy 1 vòng', description: 'Gửi yêu cầu xử lý tối đa 10 sự kiện đang chờ.', permission: 'ai.orchestrate', icon: 'refresh' },
  work: { title: 'Thực thi nhiệm vụ', description: 'Gửi yêu cầu thực thi tối đa 10 nhiệm vụ đang chờ theo quyền của từng nhiệm vụ.', permission: 'ai.orchestrate', icon: 'spark' },
  reconcile: { title: 'Đối soát', description: 'Đối soát việc đang xử lý để xác định việc cần đưa về hàng đợi và việc tiếp tục do người phụ trách.', permission: 'ai.reconcile', icon: 'refresh' },
  takeover: { title: 'Tiếp quản', permission: 'ai.takeover', icon: 'alert' },
};

/** Trang thai that tu DB: khong hien "online" neu chua dang ky. */
function measuredAgents(agents, stamp, stale) {
  return (agents || []).map(agent => {
    if (agent.status !== 'online') return agent;
    const age = Date.parse(stamp) - Date.parse(agent.last_heartbeat_at);
    // Only present an online sample if it is within two monitoring intervals.
    if (!Number.isFinite(age) || age < 0) return { ...agent, status: 'unknown' };
    return !stale && age <= 90000 ? agent : { ...agent, status: 'stale' };
  });
}

function AgentGrid({ agents = [], tasks = null, executions = [] }) {
  const [selected, setSelected] = useState(null);
  const [status, setStatus] = useState('');
  const query = normText(useSearch()).trim();
  const visible = agents.filter(a => (!status || a.status === status) &&
    normText([a.key, a.name, a.dept, a.modelTier].join(' ')).includes(query));
  const agent = agents.find(a => a.key === selected);
  const history = agent ? executions.filter(a => a.agent_key === agent.key) : [];
  const recentByAgent = new Map();
  for (const task of tasks || []) {
    if (task.assignee_agent) recentByAgent.set(task.assignee_agent, (recentByAgent.get(task.assignee_agent) || 0) + 1);
  }
  const related = agent ? (tasks || []).filter(t => t.assignee_agent === agent.key) : [];
  if (!agents.length) return <EmptyState title="Chưa có tác nhân nào được đăng ký" />;
  return <>
    <div className="tbl-tools">
      <span className="tbl-count" aria-live="polite">{visible.length} / {agents.length} tác nhân</span>
      <select className="record-select" aria-label="Lọc trạng thái tác nhân" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">Tất cả trạng thái</option>
        {[...new Set([...agents.map(a => a.status), status].filter(Boolean))].map(v => <option value={v} key={v}>{statusLabel(v)}</option>)}
      </select>
    </div>
    {!visible.length && <EmptyState title="Không có tác nhân phù hợp" hint="Thay đổi bộ lọc hoặc từ khóa tìm nhanh." />}
    {!!visible.length && <div className="bi-split">
      <AnalyticsChart type="matrix" title="Liên lạc với tác nhân" description="Chọn tác nhân để xem nhiệm vụ và lịch sử thực thi"
        selected={selected} onSelect={p => setSelected(p.id)} items={visible.map(a => ({
          id: a.key, label: (a.name || a.key) + " · " + statusLabel(a.status), value: tasks ? (recentByAgent.get(a.key) || 0) : null,
          detail: [a.dept, a.modelTier, a.circuit_state && 'Ngắt mạch · ' + a.circuit_state].filter(Boolean).join(' · '),
          tone: STATUS_TONE[a.status],
        }))} unit="việc gần đây" />
      {visible.some(a => a.budget?.used != null && a.budget.daily > 0) && <AnalyticsChart
        type="bar" title="Tỷ lệ ngân sách đã dùng" unit="%" selected={selected} onSelect={p => setSelected(p.id)}
        items={visible.filter(a => a.budget?.used != null && a.budget.daily > 0).map(a => ({
          id: a.key, label: a.name || a.key, value: Math.round(a.budget.used * 1000 / a.budget.daily) / 10,
          detail: a.budget.used + ' / ' + a.budget.daily + ' token', tone: a.budget.used >= a.budget.daily ? 'warn' : undefined,
        }))} />}
    </div>}
    {agent && <Drawer open title={agent.name || agent.key} onClose={() => setSelected(null)}>
      <dl className="record-fields">
        <div><dt>Mã tác nhân</dt><dd>{agent.key}</dd></div>
        <div><dt>Phòng ban</dt><dd>{agent.dept || '—'}</dd></div>
        <div><dt>Trạng thái</dt><dd><StatusBadge value={agent.status} tone={STATUS_TONE[agent.status] || 'neutral'} /></dd></div>
        <div><dt>Nhóm mô hình</dt><dd>{agent.modelTier || '—'}</dd></div>
        <div><dt>Ngắt mạch</dt><dd>{agent.circuit_state || '—'}</dd></div>
        {agent.budget?.used != null && agent.budget.daily > 0 && <div>
          <dt>Ngân sách token</dt><dd>{agent.budget.used} / {agent.budget.daily}
            <meter aria-label="Lượng token đã sử dụng" min="0" max={agent.budget.daily} value={agent.budget.used} />
          </dd>
        </div>}
        {agent.last_heartbeat_at && <div><dt>Tín hiệu gần nhất</dt><dd>{String(agent.last_heartbeat_at).replace('T', ' ').slice(0, 19)}</dd></div>}
      </dl>
      <h3>Nhiệm vụ gần đây</h3>
      {related.length ? <Timeline items={related.map(t => ({
        key: t.id, title: [t.code, t.objective].filter(Boolean).join(' · '), meta: [t.status, t.updated_at || t.created_at].filter(Boolean).join(' · '),
        tone: t.status === 'failed' ? 'danger' : t.status === 'completed' ? 'ok' : 'info',
      }))} /> : <p className="muted">{tasks ? 'Chưa có nhiệm vụ liên quan trong dữ liệu đã tải.' : 'Chưa có dữ liệu nhiệm vụ.'}</p>}
      {history.length > 0 && <><h3>Lần thực thi gần đây</h3><Timeline items={history.map(a => ({
        key: a.id, title: a.tool, meta: [a.status, a.created_at].filter(Boolean).join(' · '),
        tone: a.status === 'executed' ? 'ok' : 'warn',
      }))} /></>}
    </Drawer>}
  </>;
}

export default function AiControlTower({ toast, permissions = [], unconfirmedRequests }) {
  const review = useUnconfirmedRequest(unconfirmedRequests, 'ai-review');
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(loadTower, [], { pollMs: 45000 });
  const [tab, setTab] = useState('overview');
  const [confirmation, setConfirmation] = useState(null);
  const permits = (action) => permissions.includes(ACTIONS[action].permission);
  const openAction = (kind, payload) => { m.setError(null); setConfirmation({ kind, payload }); };
  const m = useMutation((kind, payload) => {
    if (review.pending) return;
    return review.submit({ kind, started:Date.now() }, async () => runAction(kind, payload),
      err => err.status >= 400 && err.status < 500 && err.code !== 'COMMIT_UNKNOWN');
  });
  function checkResult(result) {
    if (result?.results?.some(row => row.status === 'unknown')) {
      throw Object.assign(new Error(), { code:'COMMIT_UNKNOWN' });
    }
  }
  async function runAction(kind, payload) {
    if (kind === 'takeover') {
      await api(`/api/ai/fallback/${payload.id}/takeover`, { method: 'POST', body: JSON.stringify({ note: 'Tiep quan tu Control Tower' }) });
      toast('Đã tiếp quản', 'ok'); reload();
    } else if (kind === 'reconcile') {
      const r = await api('/api/ai/reconcile', { method: 'POST', body: JSON.stringify({}) });
      toast(`Đối soát: ${r.requeued || 0} task đưa lại hàng đợi, ${r.keptHuman || 0} giữ cho người`, 'ok'); reload();
    } else if (kind === 'orchestrate') {
      const r = await api('/api/ai/orchestrate/run', { method: 'POST', body: JSON.stringify({ limit: 10 }) });
      checkResult(r);
      const failed = r.results?.filter(row => ['failed','dead','dead_letter','stale'].includes(row.status)).length;
      toast(`Đã nhận ${r.claimed ?? 0} sự kiện${failed ? ', ' + failed + ' chưa xử lý thành công' : ''}`, failed ? 'warn' : 'ok'); reload();
    } else if (kind === 'work') {
      const r = await api('/api/ai/tasks/run', { method: 'POST', body: JSON.stringify({ limit: 10 }) });
      checkResult(r);
      const done = (r.results || []).filter((x) => x.status === 'completed').length;
      const human = (r.results || []).filter((x) => x.status === 'needs_human' || x.status === 'requires_human').length;
      toast(`Chạy ${r.claimed || 0} nhiệm vụ: ${done} hoàn thành có xác minh, ${human} chuyển người`, 'ok'); reload();
    }
  }

  if (loading) return (<><PageHeader title="AI Control Tower" desc="Đang đọc trạng thái điều hành…" /><LoadingState /></>);
  if (!data) return (<><PageHeader title="AI Control Tower" /><ErrorState error={error} onRetry={reload} /></>);

  const h = data.health || {};
  const model = data.model_status || null;
  const tasks = data.tasks || {};
  const actions = data.actions || {};
  const fallback = data.fallback || [];
  const agents = list => measuredAgents(list, data.generated_at, stale);
  const measured = agents(data.agents);
  const healthy = !error && !data.errors?.[1] && model?.available === true && h.status === 'healthy' && measured.some(a => a.status === 'online') &&
    !measured.some(a => ['offline','degraded','error','stale','unknown'].includes(a.status) || a.circuit_state === 'open');
  const openCount = Array.isArray(data.fallback) ? fallback.filter(f => f.status === 'open').length : null;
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
        eyebrow="Điều hành tự động"
        updatedAt={lastUpdated} stale={stale}
        title="AI Control Tower"
        desc="Theo dõi tình trạng AI, quyết định cần duyệt và công việc cần người tiếp quản."
        meta={scopeText(healthScope)}
        actions={(
          <span className="btn-row">
            <RefreshButton onRefresh={reload} busy={refreshing} />
            {['orchestrate', 'work', 'reconcile'].filter(permits).map((kind) => (
              <button key={kind} type="button" className="btn small ghost" disabled={m.busy || !!review.pending || stale || !!error} onClick={() => openAction(kind)}>
                <Icon name={ACTIONS[kind].icon} size={14} />{ACTIONS[kind].title}
              </button>
            ))}
          </span>
        )}
      />

      {error && <ErrorState error={error} onRetry={reload} />}
      {review.pending && !review.sending && <div role="status" className="alert warn">
        <div className="alert-body">Chưa xác nhận kết quả thao tác “{ACTIONS[review.pending.kind]?.title}”. Tải lại và kiểm tra lịch sử trước khi chạy tiếp.</div>
        <button type="button" className="btn small ghost" disabled={refreshing || stale || !!error || !(data.historyRequestedAt > review.pending.started)}
          onClick={review.clear}>Đã kiểm tra lịch sử</button>
      </div>}
      <div className="kpis" role="group" aria-label="Chỉ số AI vận hành">
        <KpiCard label="Trạng thái AI" value={stale ? 'Dữ liệu cũ' : { healthy: healthy ? 'Ổn định' : 'Chưa đủ tín hiệu', degraded: 'Suy giảm' }[h.status] || h.status || 'Chưa xác định'} icon="spark" tone={stale ? 'warn' : healthy ? 'ok' : h.status ? 'warn' : 'neutral'} />
        <KpiCard label="Mô hình" value={model?.model ? String(model.model).split('/').pop() : '—'} hint={model?.available != null ? (model.available ? 'Sẵn sàng' : 'Không sẵn sàng') : 'Chưa tải được trạng thái'} icon="spark" tone={model?.available != null ? model.available ? 'ok' : 'warn' : 'neutral'} />
        <KpiCard label="Sự kiện chờ" value={h.events?.pending ?? '—'} icon="refresh" tone={Number(h.events?.dead) > 0 ? 'err' : 'neutral'} />
        <KpiCard label="Nhiệm vụ quá hạn" value={tasks.overdue ?? '—'} icon="clock" tone={Number(tasks.overdue) > 0 ? 'err' : 'neutral'} />
        <KpiCard label="Cần người tiếp quản" value={h.fallback?.open ?? '—'} icon="alert" tone={Number(h.fallback?.open) > 0 ? 'warn' : 'neutral'} />
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        ariaLabel="Chọn mục AI"
        panelId="ai-tower-panel"
        items={[
          { id: 'overview', label: 'Điều hành' },
          ...(permissions.includes('ai.tasks.read') ? [
            { id: 'intelligence', label: 'Phân tích' },
            { id: 'decisions', label: 'Quyết định', count: data.decision_center?.needs_approval },
          ] : []),
          { id: 'risk', label: 'Rủi ro', count: data.risk_center?.items?.length },
          { id: 'workforce', label: 'AI Workforce' },
          { id: 'learning', label: 'Học' },
          { id: 'agents', label: 'Agents', count: data.agents?.length },
          { id: 'tasks', label: 'Nhiệm vụ' },
          { id: 'actions', label: 'Hành động AI' },
          { id: 'fallback', label: 'Tiếp quản', count: fallback.length },
        ]}
      />

      <div id="ai-tower-panel" role="tabpanel" aria-labelledby={`ai-tower-panel-tab-${tab}`} className="page-stack workspace-tab-panel">
      {tab === 'overview' && (
        <div className="tower-overview">
          <nav className="tower-priorities" aria-label="Điều hành công việc">
            <button type="button" data-attention={openCount > 0 || undefined} onClick={() => setTab('fallback')}><span>Cần tiếp quản</span><strong>{openCount ?? '—'}</strong></button>
            <button type="button" data-attention={tasks.overdue > 0 || undefined} onClick={() => setTab('tasks')}><span>Nhiệm vụ quá hạn</span><strong>{tasks.overdue ?? '—'}</strong></button>
            {permissions.includes('ai.tasks.read') && <button type="button" onClick={() => setTab('decisions')}><span>Chờ quyết định</span><strong>{data.decision_center?.needs_approval ?? '—'}</strong></button>}
            <button type="button" onClick={() => setTab('workforce')}><span>Hàng đợi gần đây</span><strong>{data.ai_workforce?.queue_depth ?? '—'}</strong></button>
          </nav>
          <SectionCard title="Kế hoạch đang theo dõi" desc="Chọn kế hoạch để xem mục tiêu, phòng ban và tiến độ.">
            <DataTable detailTitle="Chi tiết kế hoạch"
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
          <SectionCard title="Sức khỏe AI" desc="Trạng thái liên lạc và cơ chế ngắt khi có lỗi.">
            <DataTable detailTitle="Tình trạng tác nhân"
              breakdown={{ key: 'status', title: 'Trạng thái liên lạc', type: 'distribution', unit: 'tác nhân', updatedAt: lastUpdated, stale }}
            rows={agents(h.agents)}
              keyOf={(r) => r.key}
              empty="Chưa có agent được đăng ký."
              columns={[
                { key: 'key', head: 'Tác nhân', render: (r) => <code>{r.key}</code> },
                { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} tone={STATUS_TONE[r.status] || 'neutral'} /> },
                { key: 'circuit_state', head: 'Circuit', render: (r) => <StatusBadge value={r.circuit_state || '—'} tone={r.circuit_state === 'open' ? 'err' : r.circuit_state === 'closed' ? 'ok' : 'neutral'} /> },
                { key: 'consecutive_failures', head: 'Lỗi liên tiếp' },
                { key: 'last_heartbeat_at', head: 'Tín hiệu gần nhất', render: (r) => (r.last_heartbeat_at ? String(r.last_heartbeat_at).slice(0, 16).replace('T', ' ') : '—') },
              ]}
            />
          </SectionCard>
        </div>
      )}

      {tab === 'intelligence' && <IntelligenceCenter />}

      {tab === 'decisions' && <DecisionCenter toast={toast} onChanged={reload} canDecide={permits('takeover')} />}

      {tab === 'risk' && (
        <SectionCard title="Enterprise Risk Center" desc="Finding mâu thuẫn hoặc bằng chứng yếu trong 7 ngày (theo phạm vi phòng ban của bạn).">
          <div className="kpis" role="list" aria-label="Chỉ số rủi ro">
            <KpiCard label="Mục rủi ro" value={data.risk_center?.items?.length ?? '—'} hint="finding cần xem" icon="alert" tone={(data.risk_center?.items?.length ?? 0) ? 'warn' : 'ok'} />
            <KpiCard label="Mâu thuẫn" value={data.risk_center?.conflicts ?? '—'} hint="số liệu không khớp" icon="alert" tone={(data.risk_center?.conflicts ?? 0) ? 'err' : 'ok'} />
            <KpiCard label="Bằng chứng yếu" value={data.risk_center?.low_evidence ?? '—'} hint="hypothesis/unknown" icon="spark" tone="neutral" />
            <KpiCard label="AR quá hạn" value={data.risk_center?.financial_exposure?.ar_overdue ?? '—'} hint={data.risk_center?.financial_exposure?.ar_overdue_count == null ? 'chưa có dữ liệu' : `${data.risk_center.financial_exposure.ar_overdue_count} khoản`} icon="clock" tone={Number(data.risk_center?.financial_exposure?.ar_overdue) > 0 ? 'err' : 'ok'} />
          </div>
          <DataTable detailTitle="Chi tiết rủi ro"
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
          <SectionCard title="Lực lượng AI" desc="Tình trạng kết nối, ngắt mạch và hạn mức token trong phạm vi phụ trách.">
            <div className="kpis" role="list" aria-label="Chỉ số lực lượng AI">
              <KpiCard label="Agent" value={data.ai_workforce?.agents_total ?? '—'} hint="trong phạm vi của bạn" icon="team" tone="neutral" />
              <KpiCard label="Hàng đợi" value={data.ai_workforce?.queue_depth ?? '—'} hint="nhiệm vụ chờ nhận" icon="refresh" tone="neutral" />
              <KpiCard label="Cần người" value={openCount ?? '—'} hint="fallback đang mở" icon="alert" tone={openCount == null ? 'neutral' : openCount ? 'warn' : 'ok'} />
            </div>
            <DataTable detailTitle="Chi tiết tác nhân"
              rows={agents(data.ai_workforce?.agents)}
              keyOf={(r) => r.key}
              empty="Chưa có agent nào."
              columns={[
                { key: 'key', head: 'Agent', render: (r) => <code>{r.key}</code> },
                { key: 'dept', head: 'Phòng' },
                { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} tone={STATUS_TONE[r.status] || 'neutral'} /> },
                { key: 'circuit_state', head: 'Circuit', render: (r) => <StatusBadge value={r.circuit_state || '—'} tone={r.circuit_state === 'open' ? 'err' : r.circuit_state === 'closed' ? 'ok' : 'neutral'} /> },
                { key: 'budget', sortValue: r => Number(r.budget?.used ?? -1), head: 'Token', render: (r) => (r.budget ? `${r.budget.used}/${r.budget.daily}` : '—') },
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
              return <KpiCard key={k} label={label} value={v == null ? 'chưa đủ dữ liệu' : (typeof v === 'number' ? Math.round(v * 100) / 100 : v)} hint={`mẫu: ${data.learning_center?.samples?.[k] ?? '—'}`} icon="spark" tone={v == null ? 'neutral' : 'ok'} />;
            })}
          </div>
          <DataTable detailTitle="Hiệu quả tác nhân"
            rows={data.learning_center?.agent_performance || []}
            keyOf={(r) => r.agent}
            empty="Chưa có dữ liệu hiệu quả theo tác nhân."
            columns={[
              { key: 'agent', head: 'Agent' },
              { key: 'total', head: 'Tổng nhiệm vụ' },
              { key: 'completed', head: 'Xong' },
              { key: 'failed', head: 'Lỗi' },
              { key: 'verified', head: 'Có xác minh' },
              { key: 'success_rate', head: 'Tỷ lệ', render: (r) => (r.success_rate == null ? 'chưa đủ dữ liệu' : `${Math.round(r.success_rate * 100)}%`) },
              { key: 'effectiveness', head: 'Hiệu quả', render: (r) => (r.effectiveness == null ? 'chưa đủ dữ liệu' : `${Math.round(r.effectiveness * 100)}%`) },
            ]}
          />
          <p className="muted" style={{ fontSize: 12 }}>
            Policy drift: {data.learning_center?.policy_drift_blocked ? 'đã chặn' : 'chưa rõ'} · lần cố đổi chính sách: {data.learning_center?.policy_drift_attempts ?? '—'}.
            Học không được phép sửa permission matrix, hạn mức tài chính hay tool allowlist.
          </p>
        </SectionCard>
      )}

      {tab === 'agents' && (
        <SectionCard title="Tác nhân và bộ điều phối" desc="Chọn tác nhân để xem trạng thái và các nhiệm vụ gần đây trong phạm vi của bạn.">
          <AgentGrid agents={measured} tasks={tasks.recent} executions={actions.recent || []} />
        </SectionCard>
      )}

      {tab === 'tasks' && (
        <SectionCard title="Nhiệm vụ AI Workforce" desc="Lọc theo trạng thái và hạn xử lý trong tối đa 50 nhiệm vụ gần nhất.">
          <DataTable detailTitle="Chi tiết nhiệm vụ"
            breakdown={{ key: 'status', title: 'Tiến độ nhiệm vụ gần đây', type: 'distribution', unit: 'việc', updatedAt: lastUpdated, stale }}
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
              { key: 'verified_at', head: 'Xác minh', filterValue: verificationLabel,
                render: row => <StatusBadge value={verificationLabel(row)} tone={row.status === 'verification_pending' ? 'warn'
                  : row.status === 'completed' && displayTime(row.verified_at) !== '—' ? 'ok' : 'neutral'} />,
                detail: row => <>{verificationLabel(row)}{row.verified_at && ' · ' + displayTime(row.verified_at)}</> },
              { key: 'sla_due_at', head: 'Hạn xử lý (giờ VN)', filterValue: t => !t.sla_due_at || ['completed', 'cancelled', 'failed'].includes(t.status) ? 'Không áp dụng' : Date.parse(t.sla_due_at) < Date.parse(data.generated_at) ? 'Quá hạn' : 'Trong hạn', render: (r) => displayTime(r.sla_due_at) },
            ]}
          />
        </SectionCard>
      )}

      {tab === 'actions' && (
        <>
          <SectionCard title="Hành động AI đã thực thi" desc="Kết quả thực thi và mức tự chủ của từng tác nhân.">
            <DataTable detailTitle="Hành động đã thực thi"
              breakdown={{ key: 'status', title: 'Kết quả thực thi gần đây', type: 'distribution', unit: 'lượt', updatedAt: lastUpdated, stale }}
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
            <DataTable detailTitle="Hành động bị chặn"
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
          <DataTable detailTitle="Yêu cầu tiếp quản"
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
                  permits('takeover') ? <button type="button" className="btn small" disabled={m.busy || !!review.pending || stale || !!error} onClick={() => openAction('takeover', r)}>Tiếp quản</button> : '—'
                ) : '—'),
              },
            ]}
          />
        </SectionCard>
      )}
      </div>
      <ConfirmDialog disabled={!!error || !!review.pending || stale || !permits(confirmation?.kind || 'takeover') || (confirmation?.kind === 'takeover' && !fallback.some(f => f.id === confirmation.payload.id && f.status === 'open' && f.task_id === confirmation.payload.task_id && f.assigned_user === confirmation.payload.assigned_user))} open={!!confirmation} title={confirmation ? ACTIONS[confirmation.kind].title : ''} busy={m.busy}
        body={confirmation && <>
          <p>{confirmation.kind === 'takeover' ? `Nhận phụ trách mục #${confirmation.payload.id}. Mục này sẽ được gán cho bạn.` : ACTIONS[confirmation.kind].description}</p>
          {m.error && <div className="alert err" role="alert">{friendlyErr(m.error)}</div>}
        </>}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => m.run(confirmation.kind, confirmation.payload).then(() => setConfirmation(null)).catch(err => { if (!(err.status >= 400 && err.status < 500)) { setConfirmation(null); reload(); } })} />
    </>
  );
}
