import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, KpiCard, LoadingState, PageHeader, SectionCard, StatusBadge, Tabs, useMutation, EmptyState } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

async function loadTower() {
  return api('/api/ai/control-tower');
}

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
  const tasks = data.tasks || {};
  const actions = data.actions || {};
  const fallback = data.fallback || [];

  return (
    <>
      <PageHeader
        title="AI Control Tower"
        eyebrow="AI Operating System"
        desc="Trạng thái AI điều hành, việc đang chạy, hành động đã thực thi và hàng đợi tiếp quản của người."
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

      {tab === 'agents' && (
        <SectionCard title="12 Department AI + Central Orchestrator" desc="Trạng thái lấy từ DB (không tự nhận 'online').">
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
