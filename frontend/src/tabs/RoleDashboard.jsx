import { Icon } from '../components/icons.jsx';
import { useMemo, useState } from 'react';
import { api, timeLeft } from '../api.js';
import { friendlyErr, useQuery } from '../hooks/useApi.js';
import { useWorkspaceValue } from '../hooks/useWorkspaceValue.js';
import { useSearch, filterRows } from '../hooks/useSearch.js';
import { DataTable, Drawer, EmptyState, ErrorState, KpiCard, LoadingState, jumpToSection, PageHeader, SectionCard, StatusBadge, useMutation, ConfirmDialog } from '../components/ui.jsx';
import { AnalyticsChart } from '../components/AnalyticsChart.jsx';
import SalesTrend from '../components/SalesTrend.jsx';
import { focusForRole } from '../roleFocus.js';
import { DATASETS, METRICS, FIELDS, CHARTS, blocksFor, loadRoleDashboard, chartGroups,
  metricRecords, matchesChart, presentField, recordKey, toneOf, fullScope } from './roleDashboardData.js';
import '../styles/role-dashboard.css';

export { blocksFor, loadRoleDashboard };

function AiWorkQueue({ ai, takeover, takingId, canTakeover }) {
  const aiData = ai.data || null;
  if (!aiData) return null;
  const myAiTasks = aiData.tasks || [];
  const aiDoing = aiData.ai_doing || [];
  const takeoverItems = aiData.takeover || [];
  return (
    <>
      {takeoverItems.length > 0 && (
        <SectionCard
          title="Cần tôi tiếp quản"
          desc="AI không xử lý được, vượt quyền tự động hoặc đã mất kết nối. Tiếp quản xong, AI sẽ đối soát lại và không ghi đè kết quả của tôi."
          actions={<span className="badge warn">{takeoverItems.length} mục</span>}
        >
          <DataTable detailTitle="Yêu cầu tiếp quản"
            caption="Hàng đợi tiếp quản"
            keyOf={(r) => String(r.id)}
            columns={[
              { key: 'task_code', head: 'Việc', render: (r) => r.task_code || (r.task_id ? `#${r.task_id}` : '—') },
              { key: 'agent_key', head: 'Từ AI', render: (r) => <code>{r.agent_key || '—'}</code> },
              { key: 'reason', head: 'Lý do' },
              { key: 'severity', head: 'Mức độ', render: (r) => <StatusBadge value={r.severity} tone={r.severity === 'urgent' || r.severity === 'high' ? 'err' : 'warn'} /> },
              ...(canTakeover ? [{
                key: 'action', head: '', render: (r) => (
                  <button type="button" className="btn small" disabled={takingId != null} onClick={() => takeover(r.id)}>
                    {takingId === r.id ? 'Đang nhận…' : 'Tiếp quản'}
                  </button>
                ),
              }] : []),
            ]}
            rows={takeoverItems}
            empty={<EmptyState title="Không có việc chờ tiếp quản" icon="check" />}
          />
        </SectionCard>
      )}

      {myAiTasks.length > 0 && (
        <SectionCard
          title="Việc AI giao cho tôi"
          desc="Ưu tiên, hạn SLA và cách xác minh do AI đặt ra. Chỉ được đóng khi có bằng chứng."
        >
          <DataTable detailTitle="Nhiệm vụ của tôi"
            caption="Nhiệm vụ của tôi"
            keyOf={(r) => String(r.id)}
            columns={[
              { key: 'code', head: 'Mã' },
              { key: 'objective', head: 'Mục tiêu' },
              { key: 'priority', head: 'Ưu tiên', render: (r) => <StatusBadge value={r.priority} tone={r.priority === 'urgent' || r.priority === 'high' ? 'err' : 'neutral'} /> },
              { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
              { key: 'sla_due_at', head: 'Hạn SLA', render: (r) => (r.sla_due_at ? timeLeft(r.sla_due_at) : '—') },
            ]}
            rows={myAiTasks}
            empty={<EmptyState title="Chưa có việc nào" />}
          />
        </SectionCard>
      )}

      {aiDoing.length > 0 && (
        <SectionCard
          title="AI đang xử lý thay tôi"
          desc={`Công việc phòng ${aiData.dept_code || 'của tôi'} do AI đảm nhiệm. Không cần tôi làm lại trừ khi được yêu cầu tiếp quản.`}
        >
          <DataTable detailTitle="Nhiệm vụ AI"
            caption="AI đang làm"
            keyOf={(r) => String(r.id)}
            columns={[
              { key: 'code', head: 'Mã' },
              { key: 'objective', head: 'Mục tiêu' },
              { key: 'assignee_agent', head: 'Agent', render: (r) => <code>{r.assignee_agent}</code> },
              { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
            ]}
            rows={aiDoing}
            empty={<EmptyState title="AI không có việc đang chạy" />}
          />
        </SectionCard>
      )}
    </>
  );
}


function columnsFor(fields, rows) {
  return fields.filter(key => rows.some(row => row[key] != null)).map(key => {
    const [head, kind] = FIELDS[key];
    return {
      key, head, align: ['money', 'number'].includes(kind) ? 'right' : undefined,
      type: ['date', 'datetime'].includes(kind) ? 'date' : undefined,
      searchValue: row => presentField(key, row[key]),
      render: row => kind === 'enum' && row[key] != null
        ? <StatusBadge value={presentField(key, row[key])} tone={toneOf(row[key]) ?? 'neutral'} />
        : presentField(key, row[key]),
    };
  });
}

function DatasetPanel({ id, chart, data, navigation, retry, busy, selection, choose, onOverview }) {
  const source = DATASETS[id];
  const value = data.out[id];
  const [metricKey, setMetricKey] = useState(null);
  const metric = METRICS[id]?.find(m => m.key === metricKey);
  const records = metric && value && metricRecords(metricKey, data.out);
  const updated = data.updated[id];
  const stale = !!data.errors[id];
  const rows = Array.isArray(value) ? value : [];
  const unavailableDepartments = id === 'ov' ? rows.filter(row => row.unavailable) : [];
  const columns = columnsFor(source.fields || [], rows);
  const matches = filterRows(rows, useSearch(), columns);
  const selected = selection?.id === id ? selection : null;
  const queue = source.queues?.[selected?.queue];
  const series = chartGroups(chart, matches, updated, selected?.point);
  const shown = queue ? matches.filter(row => queue.match(row, updated))
    : selected?.point && chart ? matches.filter(row => matchesChart(chart, row, selected.point, updated)) : matches;
  const point = series.find(item => item.id === selected?.point);
  const count = Array.isArray(value)
    ? rows.length + ' bản ghi đã tải' + (source.limit && rows.length >= source.limit ? ' · Đã đạt giới hạn' : '')
    : 'Theo phạm vi được cấp';
  const stamp = updated?.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' });
  return <div id={'dataset-' + id} tabIndex={-1} className={'role-source source-' + id} data-command={'Xem ' + source.title.toLowerCase()}>
    <SectionCard title={source.title}
      desc={[count, stamp && (stale ? 'Dữ liệu cũ lúc ' : 'Cập nhật ') + stamp].filter(Boolean).join(' · ')}
      actions={(navigation || onOverview) && <>
        {onOverview && <button type="button" className="btn small ghost" onClick={onOverview}>
          <Icon name="overview" size={14} />Xem tổng quan
        </button>}
        {navigation && <button type="button" className="btn small ghost" onClick={() => navigation()}>{source.routeLabel}</button>}
      </>}>
      {stale && <div className="alert warn" role="status">{friendlyErr(data.errors[id])}
        <button className="btn small ghost" disabled={busy} onClick={retry}>Thử lại</button></div>}
      {unavailableDepartments.length > 0 && <div className="alert warn" role="status">
        <ul>{unavailableDepartments.map(row => <li key={row.id}>
          {row.department} · {row.updatedAt ? 'Dữ liệu cũ lúc ' + row.updatedAt.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }) : 'Tạm thời không tải được dữ liệu'}
        </li>)}</ul>
        {!stale && <button className="btn small ghost" disabled={busy} onClick={retry}>Thử lại phòng ban</button>}
      </div>}
      {value && METRICS[id] && <div className="role-metrics">
        {METRICS[id].filter(m => value[m.key] != null || ['avg','dso','win_rate'].includes(m.key)).map(metric =>
          <KpiCard key={metric.key} icon={id === 'fin' ? 'finance' : 'chart'}
            label={metric.label} value={metric.format(value[metric.key])} hint={metric.hint}
            onDetails={metricRecords(metric.key, data.out) ? () => setMetricKey(metric.key) : undefined} />)}
        {!Object.values(value).some(v => v != null) && <p className="muted">Chưa đủ dữ liệu tính chỉ số.</p>}
      </div>}
      {records && <Drawer open title={metric.label} onClose={() => setMetricKey(null)}>
        <p>{metric.hint} <strong>{metric.format(value[metric.key])}</strong></p>
        <p className="muted">{metricKey === 'win_rate' ? 'Cơ hội đã thắng' : DATASETS[records.source].title} · {records.rows.length} bản ghi khớp trong danh sách đã tải, tối đa {DATASETS[records.source].limit} dòng nguồn.</p>
        {(stale || data.errors[records.source]) && <p className="alert warn">Dữ liệu cũ, có thể chưa phản ánh thay đổi gần nhất.</p>}
        <DataTable rows={records.rows} keyOf={recordKey} searchable={false} pageSize={10}
          columns={columnsFor(DATASETS[records.source].fields, data.out[records.source])}
          empty="Chưa có bản ghi phù hợp trong danh sách đã tải." />
      </Drawer>}
      <div className={series.length ? 'source-view with-chart' : 'source-view'}>
        {series.length > 0 && <AnalyticsChart title={chart.title} type={chart.type}
          items={series} selected={selected?.point ?? null} unit={chart.unit || 'bản ghi'} format={chart.format}
          description={chart.rank ? 'Xếp hạng trong dữ liệu đã tải · tối đa 8 mục' : 'Chọn một nhóm để xem các bản ghi tương ứng'}
          onSelect={item => choose(selected?.point === item.id ? null : { id, point: item.id })} />}
        <div className="source-records">
          {selected && <div className="tbl-tools" role="status">
            <b>{queue?.label || point?.label || 'Nhóm đã chọn'} · {shown.length}</b>
            <button type="button" className="btn small ghost" onClick={() => choose(null)}>Bỏ lọc nhóm</button>
          </div>}
          {Array.isArray(value) && <DataTable caption={source.title} detailTitle={'Chi tiết · ' + source.title}
            keyOf={r => recordKey(r) || r} rows={shown} columns={columns.length ? columns : [{ key: 'id', head: 'Mã' }]}
            searchable={false} pageSize={10} empty={rows.length ? 'Không có bản ghi phù hợp' : 'Chưa có dữ liệu'}
            renderDetail={row => <>
              {row.id != null && !source.fields.includes('id') && <p className="muted">Mã bản ghi · #{row.id}</p>}
              {navigation && <button type="button" className="btn ghost small" onClick={() => navigation(row)}>{source.routeLabel}</button>}
            </>} />}
        </div>
      </div>
    </SectionCard>
  </div>;
}

const aiTopics = ['ai'];
const entities = { defects: 'qa_checks', testing: 'product_features', ap: 'approvals', orders: 'orders', debts: 'debts', receivables: 'debts', tx: 'transactions', inc: 'it_incidents', po: 'purchase_orders', shp: 'shipments', t: 'tickets', sla: 'tickets', qa: 'qa_checks', risks: 'risks', leads: 'leads' };
export default function RoleDashboard({ user, permissions, scope, toast, onNavigate, notif }) {
  const role = user?.role;
  const dashboardSearch = useSearch();
  const focus = focusForRole(role);
  const blocks = useMemo(() => blocksFor(role, permissions, scope), [role, permissions, scope]);
  const [section, setSection] = useWorkspaceValue('role-section:' + role, null);
  const [selection, choose] = useWorkspaceValue('role-filter:' + role, null);

  const { data, loading, refreshing, error, reload } = useQuery(({ signal, previous, events, source }) =>
    loadRoleDashboard(blocks, signal, { previous, events, source }), [blocks, user?.id]);
  const canReadAI = !!user?.id && !!permissions?.length && !scope?.denied;
  const ai = useQuery(async ({ signal }) => {
    if (!canReadAI) return null;
    const result = await api('/api/ai/me', { signal });
    return role === 'staff' ? { tasks: result?.tasks } : result;
  }, [canReadAI, role, user?.id], { topics: aiTopics });
  const [candidate, setCandidate] = useState(null);
  const task = ai.data?.takeover?.find(row => row.id === candidate);
  const takeover = useMutation(async id => {
    await api('/api/ai/fallback/' + id + '/takeover', {
      method: 'POST', body: JSON.stringify({ note: 'Nhân viên tiếp quản từ trang tổng quan' }),
    });
    setCandidate(null);
    toast?.('Đã tiếp quản công việc', 'ok');
    ai.reload();
  });
  if (!focus.panels.length) return <EmptyState title="Chưa có dashboard cho vai này" />;
  if (loading && !data) return <LoadingState label="Đang tải tổng quan…" />;
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  const visible = blocks.filter(([id]) => data.out[id] != null || data.errors[id]);
  if (!visible.length && ai.loading) return <LoadingState label="Đang tải công việc…" />;
  if (!visible.length && !ai.data?.tasks?.length) {
    if (ai.error?.status !== 403 && ai.error) return <ErrorState error={ai.error} onRetry={ai.reload} />;
    if (ai.data?.tasks) return <EmptyState title="Chưa có công việc được giao" />;
    return <ErrorState error={{ status: 403, code: 'FORBIDDEN' }} onRetry={reload} />;
  }
  const coverage = fullScope(scope) ? 'Toàn công ty' : Array.isArray(scope?.depts) ? scope.depts.join(', ') : scope?.dept_code;
  const active = visible.some(([id]) => id === section) ? section : null;
  const primary = visible.find(([id]) => id === focus.primary)?.[0] ?? visible[0]?.[0];
  function returnToOverview() {
    setSection(null);
    choose(null);
    requestAnimationFrame(() => jumpToSection('role-home'));
  }
  function showSource(id, queue) {
    setSection(id);
    choose(queue == null ? null : { id, queue });
    if (!id) return;
    requestAnimationFrame(() => jumpToSection('dataset-' + id));
  }
  const priorities = visible.flatMap(([id]) => {
    const sourceRows = data.out[id];
    if (!Array.isArray(sourceRows)) return [];
    const rows = filterRows(sourceRows, dashboardSearch, columnsFor(DATASETS[id].fields || [], sourceRows));
    return (DATASETS[id].queues || []).map((q, index) => ({
      ...q, id, index, total: rows.length, value: rows.filter(row => q.match(row, data.updated[id])).length,
    }));
  }).sort((a,b) => Number(b.value > 0) - Number(a.value > 0) || Number(b.tone === 'err') - Number(a.tone === 'err'));
  const busy = refreshing || ai.refreshing;
  const queues = priorities.length > 0 && <nav className="role-queues" aria-label="Ưu tiên trong dữ liệu đã tải">
    {priorities.map(q => {
      const selected = selection?.queue === q.index && selection?.id === q.id;
      return <button type="button" key={q.id + q.index} data-tone={q.value > 0 ? q.tone : undefined}
        aria-pressed={selected} onClick={() => showSource(q.id, selected ? null : q.index)}>
        <span className="queue-label">{q.label}</span><Icon name="arrowRight" size={15} />
        <strong>{q.value}</strong>
        <small>{data.errors[q.id] ? 'Dữ liệu cũ' : 'trong ' + q.total + (dashboardSearch ? ' bản ghi khớp tìm kiếm' : ' bản ghi đã tải')}</small>
        <span className="queue-track" aria-hidden="true"><i style={{ transform: 'scaleX(' + (q.total ? q.value / q.total : 0) + ')' }} /></span>
      </button>;
    })}
  </nav>;
  const panels = visible.filter(([id]) => !active || active === id).map(([id]) => {
    const source = DATASETS[id];
    const navigation = onNavigate && permissions?.includes(source.routePermission) ? row => onNavigate(source.route, row && { entity: entities[id], id: row.id }) : null;
    return <DatasetPanel key={id} id={id} chart={CHARTS[focus.charts[id]]} data={data}
      onOverview={active && visible.length > 1 ? returnToOverview : undefined}
      navigation={navigation} busy={refreshing} retry={() => reload(id)}
      selection={selection} choose={choose} />;
  });
  return <div className={'role-space role-' + focus.layout} data-role={role}>
    <div id="role-home" className="role-intro" tabIndex={-1}>
      <PageHeader exec title={'Tổng quan · ' + focus.title} eyebrow={<><Icon name={focus.icon} size={16} />{role === 'staff' ? 'Cá nhân' : coverage || 'Theo phân quyền'}</>}
        desc={focus.summary} updatedAt={data.loadedAt} stale={!!error || !!data.retained.length}
        actions={<>
          {primary && <button type="button" className="btn" onClick={() => showSource(primary)}>
            {primary === focus.primary ? focus.action : 'Xem ' + DATASETS[primary].title.toLowerCase()} <Icon name="arrowDown" size={15} />
          </button>}
          {role === 'staff' && notif && onNavigate && <button className="btn ghost" onClick={() => onNavigate('notifications')}>
            <Icon name="bell" size={16} />Thông báo của tôi{!notif.loadError && !notif.loading ? ' · ' + notif.unread : ''}</button>}
          <button type="button" className="btn ghost" disabled={busy} aria-busy={busy} onClick={() => { reload(); ai.reload(); }}>
            <Icon name="refresh" size={15} />{busy ? 'Đang đồng bộ…' : 'Làm mới'}</button>
        </>} />
      {queues}
    </div>
    {error && <ErrorState error={error} onRetry={reload} />}
    {visible.length > 1 && <nav className="source-links" aria-label="Chọn nội dung tổng quan">
      <select aria-label="Nhóm dữ liệu tổng quan" value={active || ''} onChange={event => {
        setSection(event.target.value || null);
        choose(null);
      }}>
        <option value="">Tất cả nhóm dữ liệu</option>
        {visible.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button type="button" aria-pressed={!active} onClick={() => { setSection(null); choose(null); }}>
        <Icon name="overview" size={16} />Tất cả</button>
      {visible.map(([id, label]) => <button type="button" key={id} aria-pressed={active === id}
        onClick={() => { setSection(id); choose(null); }}>{label}</button>)}
    </nav>}
    {['owner','ceo','sales'].includes(role) && permissions?.includes('sales.kpi.read') &&
      <div hidden={!!active && active !== 'sales'} className="role-trend">
        <SalesTrend canReadOrders={permissions.includes('orders.read')} />
      </div>}
    <div className="role-panels" data-focused={!!active || undefined}>{panels}</div>
    {ai.error && ai.error.status !== 403 && <ErrorState error={ai.error} onRetry={ai.reload} />}
    <AiWorkQueue ai={ai} takeover={setCandidate} takingId={takeover.busy ? candidate : null}
      canTakeover={!ai.stale && permissions?.includes('ai.takeover')} />
    <ConfirmDialog open={candidate != null} title="Tiếp quản công việc?" busy={takeover.busy}
      disabled={!task || ai.stale || !permissions?.includes('ai.takeover')}
      body={task ? 'Xác nhận nhận trách nhiệm xử lý ' + (task.task_code || '#' + task.id) + '?' : 'Công việc đã thay đổi. Hãy tải lại.'}
      onCancel={() => setCandidate(null)} onConfirm={() => takeover.run(task.id).catch(e => toast?.(friendlyErr(e), 'err'))} />
  </div>;
}
