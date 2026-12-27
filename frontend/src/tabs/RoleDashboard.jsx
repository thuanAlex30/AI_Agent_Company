import { useMemo, useState } from 'react';
import { api, fmtVND, timeLeft } from '../api.js';
import { friendlyErr, useQuery } from '../hooks/useApi.js';
import {
  BarList, DataTable, EmptyState, ErrorState, KpiCard, KpiHero,
  LoadingState, SectionCard, StatusBadge, useMutation,
} from '../components/ui.jsx';
import { Icon, NAV_ICON } from '../components/icons.jsx';
import { focusForRole } from '../roleFocus.js';

// =============================================================================
// Executive Dashboard theo vai.
//
// NGUYÊN TẮC (không thay đổi so với trước):
//  - Mỗi role chỉ thấy khối thuộc quyền của mình. Khối 403 bị ẨN, không làm sập tab.
//  - KHÔNG có số liệu giả: khối nào không lấy được dữ liệu thì không hiển thị.
//  - Mọi số hiển thị đều đọc trực tiếp từ API đã có; không suy diễn thêm.
// =============================================================================

// Định nghĩa khối theo vai: [id, nhãn, endpoint, kiểu hiển thị].
// Giữ nguyên endpoint + id để không đổi hành vi tải dữ liệu đã kiểm thử.
const ROLE_BLOCKS = {
  owner: [
    ['fin', 'Tài chính', '/api/finance/kpis', 'kpi'],
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  ceo: [
    ['sales', 'Kinh doanh', '/api/sales/kpi', 'kpi'],
    ['fin', 'Tài chính', '/api/finance/kpis', 'kpi'],
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
  ],
  cfo: [
    ['fin', 'Tài chính', '/api/finance/kpis', 'kpi'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  coo: [
    ['ops', 'Vận hành', '/api/ops/alerts', 'alerts'],
    ['sales', 'Kinh doanh', '/api/sales/kpi', 'kpi'],
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
  ],
  director: [
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  manager: [
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  accountant: [
    ['fin', 'Tài chính', '/api/finance/kpis', 'kpi'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  staff: [
    // /approvals/mine: chỉ đề xuất của chính mình. /approvals cần approvals.read
    // (staff không có) => nếu dùng /approvals khối này sẽ bị 403 và biến mất.
    ['ap', 'Đề xuất của tôi', '/api/approvals/mine?limit=50', 'appr'],
  ],
  hr: [
    ['today', 'Hôm nay (nhân sự)', '/api/hr/today', 'list'],
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  it: [
    ['inc', 'Sự cố IT', '/api/it-incidents', 'inc'],
    ['health', 'Sức khỏe hệ thống', '/api/it/health', 'kv'],
  ],
  legal: [
    ['risks', 'Rủi ro', '/api/risks', 'risks'],
    ['contracts', 'Hợp đồng', '/api/contracts', 'list'],
    ['audit', 'Nhật ký kiểm toán', '/api/audit', 'list'],
  ],
  qa: [
    ['qa', 'Kiểm QA', '/api/qa-checks', 'prod'],
    ['pf', 'Tính năng', '/api/product-features', 'prod'],
  ],
  product: [['pf', 'Tính năng', '/api/product-features', 'prod']],
  marketing: [
    ['mk', 'Chiến dịch', '/api/campaigns', 'prod'],
    ['leads', 'Khách tiềm năng', '/api/leads', 'list'],
  ],
  cskh: [
    ['t', 'Ticket', '/api/cskh/tickets', 'prod'],
    ['sla', 'Quá hạn SLA', '/api/cskh/sla', 'list'],
    ['csat', 'Hài lòng (CSAT)', '/api/cskh/csat', 'kv'],
  ],
  sales: [
    ['sales', 'Kinh doanh', '/api/sales/kpi', 'kpi'],
    ['quotes', 'Báo giá', '/api/quotes', 'list'],
    ['contracts', 'Hợp đồng', '/api/contracts', 'list'],
  ],
  leader: [
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
    ['sla', 'Quá hạn SLA', '/api/cskh/sla', 'list'],
    ['csat', 'Hài lòng (CSAT)', '/api/cskh/csat', 'kv'],
  ],
  warehouse: [
    ['ops', 'Cảnh báo kho', '/api/ops/alerts', 'alerts'],
    ['prod', 'Sản phẩm', '/api/products', 'prod'],
    ['po', 'Đơn mua hàng', '/api/purchase-orders', 'list'],
    ['shp', 'Vận chuyển', '/api/shipments', 'list'],
  ],
};

export const blocksFor = (role) => ROLE_BLOCKS[role] || [];

// Thứ tự ưu tiên điều hành: việc phải quyết đứng trước việc để xem.
const KIND_PRIORITY = { kpi: 1, appr: 2, alerts: 3, dept: 4, inc: 4, risks: 5, list: 6, prod: 6, kv: 6 };
const rankOf = (kind) => KIND_PRIORITY[kind] ?? 9;

// Nạp song song; 403 -> null (ẩn khối), lỗi khác -> giữ để hiện ErrorState.
export async function loadRoleDashboard(blocks, signal) {
  const settled = await Promise.allSettled(blocks.map(([, , url]) => api(url, { signal })));
  const out = {};
  let firstErr = null;
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') out[blocks[i][0]] = s.value;
    else if (s.reason && s.reason.status === 403) out[blocks[i][0]] = null;
    else if (!firstErr) firstErr = s.reason;
  });
  return { out, firstErr, loadedAt: new Date() };
}

export function kvRows(obj, limit = 8) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj)
    .filter(([, v]) => typeof v === 'number' || typeof v === 'string')
    .slice(0, limit)
    .map(([k, v]) => ({ metric: k, value: v }));
}

// API trả MẢNG (danh sách) -> dựng bảng từ chính khoá có trong dữ liệu.
function listRows(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map((r, i) => (r && typeof r === 'object' ? r : { index: i + 1, value: r }));
}

function cell(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'Có' : 'Không';
  if (typeof v === 'object') return '…';
  const s = String(v);
  return s.length > 60 ? s.slice(0, 57) + '…' : s;
}

export function listColumns(rows) {
  if (!rows.length) return [];
  const keys = Object.keys(rows[0])
    .filter((k) => typeof rows[0][k] !== 'object' || rows[0][k] === null)
    .slice(0, 5);
  const cols = keys.map((k) => ({
    key: k,
    head: label(k),
    detail: (r) => typeof r[k] === 'string' && k !== 'status' ? r[k] : undefined,
    render: (r) => (k === 'status' ? <StatusBadge value={r[k]} /> : cell(r[k])),
  }));
  return cols.length ? cols : [{ key: 'value', head: 'Giá trị', render: (r) => cell(r) }];
}

// Tên trường API -> nhãn tiếng Việt (chỉ nhãn đã biết; khác giữ nguyên).
const LABEL = {
  revenue: 'Doanh thu', profit: 'Lợi nhuận', orders: 'Đơn hàng', pending: 'Chờ duyệt',
  receivable: 'Phải thu', payable: 'Phải trả', cash: 'Tiền mặt', expense: 'Chi phí',
  headcount: 'Nhân sự', stock_low: 'SKU tồn thấp', open: 'Đang mở', win_rate: 'Tỉ lệ thắng',
  id: 'ID', code: 'Mã', status: 'Trạng thái', sku: 'SKU', name: 'Tên', title: 'Tiêu đề',
  qty: 'SL', amount: 'Số tiền', priority: 'Ưu tiên', stars: 'Sao', dept_code: 'Phòng ban',
  created_at: 'Tạo lúc', sla_due: 'Hạn SLA', stock: 'Tồn', severity: 'Mức độ',
};
const label = (k) => LABEL[k] || k;

const MONEY_RX = /revenue|profit|cash|receivable|payable|expense|amount|value/i;

function greetingVN() {
  const h = new Date().getHours();
  if (h < 11) return 'Chào buổi sáng';
  if (h < 14) return 'Chào buổi trưa';
  if (h < 18) return 'Chào buổi chiều';
  return 'Chào buổi tối';
}
const todayVN = () => new Date().toLocaleDateString('vi-VN', {
  weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
});

const ROLE_LABEL = {
  owner: 'Quản trị hệ thống', ceo: 'Tổng giám đốc', cfo: 'Giám đốc tài chính',
  coo: 'Giám đốc vận hành', director: 'Giám đốc khối', manager: 'Quản lý phòng ban',
  leader: 'Trưởng nhóm', accountant: 'Kế toán', staff: 'Nhân viên',
  sales: 'Kinh doanh', marketing: 'Marketing', cskh: 'Chăm sóc khách hàng',
  warehouse: 'Kho vận', hr: 'Nhân sự', it: 'Công nghệ', legal: 'Pháp chế',
  qa: 'Chất lượng', product: 'Sản phẩm',
};

// Việc AI giao cho tôi / AI đang làm thay tôi / chờ tôi tiếp quản.
// P1-02, tách khỏi RoleDashboard để mỗi file giữ một việc; 403 => ẩn khối.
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

export default function RoleDashboard({ user, toast, permissions = [], scope, onNavigate }) {
  const role = user?.role;
  const blocks = useMemo(() => blocksFor(role), [role]);
  const { data, loading, refreshing, error, reload } = useQuery(({ signal }) => loadRoleDashboard(blocks, signal), [blocks]);
  // P1-02: viec AI giao cho toi / AI dang lam thay toi / cho toi tiep quan.
  // 403 (khong co quyen xem AI) => an khoi, khong lam sap dashboard.
  const ai = useQuery(async ({ signal }) => {
    try { return await api('/api/ai/me', { signal }); } catch (e) { if (e && e.status === 403) return null; throw e; }
  }, []);
  const [takingId, setTakingId] = useState(null);

  const takeoverAction = useMutation(async (id) => {
    setTakingId(id);
    try {
      await api(`/api/ai/fallback/${id}/takeover`, { method: 'POST', body: JSON.stringify({ note: 'Nhan vien tiep quan tu workspace' }) });
      if (toast) toast('Đã tiếp quản công việc', 'ok');
      ai.reload(); reload();
    } finally { setTakingId(null); }
  });
  function takeover(id) {
    takeoverAction.run(id).catch((e) => toast?.(friendlyErr(e), 'err'));
  }

  if (!blocks.length) {
    return (
      <EmptyState
        title="Chưa có dashboard cho vai này"
        hint={`Vai "${role || '—'}" chưa có khối tổng quan. Các module vẫn dùng được qua menu bên trái.`}
      />
    );
  }
  if (loading && !data) return <LoadingState label="Đang tải tổng quan…" />;
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;

  const out = (data && data.out) || {};
  const visible = blocks.filter(([id]) => out[id] !== null && out[id] !== undefined);

  // ---- Sắp xếp khối theo thứ tự ưu tiên điều hành (ổn định trong cùng nhóm) ----
  const ordered = [...blocks].sort((a, b) => rankOf(a[3]) - rankOf(b[3]));
  const refresh = () => { reload(); ai.reload(); };
  const busy = refreshing || ai.refreshing;
  const team = scope?.user_dept || scope?.dept_code || scope?.dept;
  const coverage = scope?.all_depts || scope?.depts === 'ALL' ? 'Toàn công ty' : Array.isArray(scope?.depts) ? scope.depts.join(', ') : team;

  // ---- Dải "Cần xử lý ngay": CHỈ đếm từ dữ liệu thật đã tải được ----
  const priorities = [];
  const apprBlock = blocks.find(([, , , k]) => k === 'appr');
  if (apprBlock && Array.isArray(out[apprBlock[0]])) {
    const pending = out[apprBlock[0]].filter((a) => a && a.status === 'pending');
    if (pending.length) {
      priorities.push({
        key: 'approvals', tone: 'warn', icon: 'approvals',
        label: 'Chứng từ đang chờ', value: pending.length, unit: 'phiếu', route: 'approvals', permission: 'approvals.read',
      });
    }
  }
  const alertBlock = blocks.find(([, , , k]) => k === 'alerts');
  if (alertBlock && Array.isArray(out[alertBlock[0]]) && out[alertBlock[0]].length) {
    priorities.push({
      key: 'stock', tone: 'err', icon: 'ops',
      label: 'SKU dưới định mức tồn', value: out[alertBlock[0]].length, unit: 'SKU', route: 'ops', permission: 'products.read',
    });
  }
  const slaBlock = blocks.find(([id]) => id === 'sla');
  if (slaBlock && Array.isArray(out[slaBlock[0]]) && out[slaBlock[0]].length) {
    priorities.push({
      key: 'sla', tone: 'err', icon: 'clock',
      label: 'Ticket quá hạn SLA', value: out[slaBlock[0]].length, unit: 'ticket', route: 'cskh', permission: 'cskh.tickets.read',
    });
  }
  const incBlock = blocks.find(([, , , k]) => k === 'inc');
  if (incBlock && Array.isArray(out[incBlock[0]])) {
    const openInc = out[incBlock[0]].filter((i) => i && /open|investigating/i.test(String(i.status || '')));
    if (openInc.length) {
      priorities.push({
        key: 'inc', tone: 'warn', icon: 'alert',
        label: 'Sự cố đang mở', value: openInc.length, unit: 'sự cố', route: 'it', permission: 'it.incidents.read',
      });
    }
  }
  // P1-02: viec AI giao cho toi (qua han la muc do loi) + cho toi tiep quan.
  const aiSummary = (ai.data && ai.data.summary) || {};
  if (Number(aiSummary.overdue) > 0) {
    priorities.push({ key: 'ai_overdue', tone: 'err', icon: 'clock', label: 'Việc AI giao quá hạn', value: Number(aiSummary.overdue), unit: 'việc' });
  } else if (Number(aiSummary.mine_open) > 0) {
    priorities.push({ key: 'ai_tasks', tone: 'warn', icon: 'spark', label: 'Việc AI giao cho tôi', value: Number(aiSummary.mine_open), unit: 'việc' });
  }
  if (Number(aiSummary.takeover) > 0) {
    priorities.push({ key: 'ai_takeover', tone: 'err', icon: 'alert', label: 'Cần tôi tiếp quản', value: Number(aiSummary.takeover), unit: 'mục' });
  }

  const focus = focusForRole(role);

  return (
    <>
      {/* ================= 1. BỐI CẢNH ĐIỀU HÀNH ================= */}
      <section className="exec-hero" aria-labelledby="role-dashboard-title">
        <div className="exec-hero-top">
          <div className="exec-greet">
            <div className="exec-eyebrow">
              <span>{todayVN()}</span>
              {data?.loadedAt && visible.length > 0 && <time dateTime={data.loadedAt.toISOString()}>Cập nhật {data.loadedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</time>}
            </div>
            <h1 id="role-dashboard-title" className="exec-title">Tổng quan {ROLE_LABEL[role] || role || ''}</h1>
            <p className="exec-sub">
              <span>{greetingVN()}, {user?.username || 'bạn'}</span>
              <span className="dot-sep" aria-hidden="true" />
              <span className="exec-focus">Trọng tâm: {focus.label}</span>
              {coverage && <><span className="dot-sep" aria-hidden="true" /><span>Phạm vi: {coverage}</span></>}
            </p>
          </div>
          <div className="exec-hero-actions">
            <button type="button" className="btn ghost small" onClick={refresh} disabled={busy} aria-busy={busy || undefined}>
              <Icon name="refresh" size={14} />{busy ? 'Đang đồng bộ…' : 'Làm mới'}
            </button>
          </div>
        </div>

        {priorities.length > 0 && (
          <>
            <div className="exec-strip-label">Cần xử lý ngay</div>
            <div className="exec-strip stagger-1 bz-stagger" role="group" aria-label="Việc cần xử lý">
              {[...priorities].sort((a, b) => Number(b.tone === 'err') - Number(a.tone === 'err')).map((p) => {
                const actionable = onNavigate && p.route && permissions.includes(p.permission);
                const Item = actionable ? 'button' : 'div';
                return <Item className={'exec-strip-item tone-' + p.tone} key={p.key}
                  type={actionable ? 'button' : undefined} onClick={actionable ? () => onNavigate(p.route) : undefined}>
                  <span className="exec-strip-ico"><Icon name={p.icon} size={14} /></span>
                  <span>{p.label}</span>
                  <b>{p.value}<small>{p.unit}</small></b>
                  {actionable && <Icon name="chevronRight" size={14} />}
                </Item>;
              })}
            </div>
          </>
        )}
      </section>

      {/* ================= 1b. VIỆC AI ĐIỀU HÀNH CHO TÔI (P1-02) ============ */}
      {ai.error && <SectionCard title="Công việc AI"><ErrorState error={ai.error} onRetry={ai.reload} /></SectionCard>}
      <AiWorkQueue ai={ai} takeover={takeover} takingId={takingId} canTakeover={permissions.includes('ai.takeover')} />

      {!visible.length && !data?.firstErr && (
        <EmptyState
          title="Chưa có dữ liệu trong phạm vi"
          hint="Tài khoản chưa được cấp quyền đọc khối tổng quan nào."
          icon="lock"
        />
      )}

      {(error || data?.firstErr) && <ErrorState error={error || data.firstErr} onRetry={reload} />}

      {/* ================= 2..6. CÁC KHỐI THEO THỨ TỰ ƯU TIÊN ================= */}
      {ordered.map(([id, title, , kind]) => {
        const v = out[id];
        if (v === null || v === undefined) return null; // 403 -> ẩn

        // --- KPI: hiển thị dạng "bảng số liệu điều hành" (ưu tiên cao nhất) ---
        if (kind === 'kpi') {
          const rows = kvRows(v, 6);
          if (!rows.length) return null;
          // Số đầu tiên là số chủ đạo -> dùng KpiHero cho nhịp thị giác.
          const [lead, ...rest] = rows;
          const leadIsMoney = MONEY_RX.test(lead.metric);
          return (
            <SectionCard
              key={id}
              title={title}
              desc="Chỉ số hiệu suất đọc trực tiếp từ API nghiệp vụ, đã lọc theo phạm vi của bạn."
            >
              <div className="exec-kpi-grid">
                <KpiHero
                  label={label(lead.metric)}
                  value={typeof lead.value === 'number' && leadIsMoney
                    ? fmtVND(lead.value)
                    : String(lead.value)}
                  count={typeof lead.value === 'number' ? Number(lead.value) : null}
                  format={leadIsMoney ? (n) => fmtVND(Math.round(n)) : (n) => Math.round(n).toLocaleString('vi-VN')}
                  icon="chart"
                  hint="Số liệu kỳ hiện tại"
                />
                <div className="exec-kpi-side stagger-1 bz-stagger">
                  {rest.map((r) => (
                    <KpiCard
                      key={r.metric}
                      label={label(r.metric)}
                      value={typeof r.value === 'number' && MONEY_RX.test(r.metric)
                        ? fmtVND(r.value)
                        : String(r.value)}
                      icon={NAV_ICON[id] || 'chart'}
                    />
                  ))}
                </div>
              </div>
            </SectionCard>
          );
        }

        // --- Chờ duyệt: "Pending Actions" — chỉ đếm phiếu thật đang pending ---
        if (kind === 'appr') {
          const list = Array.isArray(v) ? v : [];
          const pending = list.filter((a) => a && a.status === 'pending');
          return (
            <SectionCard
              key={id}
              title={title}
              desc={pending.length
                ? `${pending.length} chứng từ đang chờ quyết định, trên tổng ${list.length} bản ghi.`
                : `Không còn chứng từ chờ xử lý (tổng ${list.length} bản ghi).`}
              actions={<span className={'badge ' + (pending.length ? 'warn' : 'ok')}>{pending.length} chờ</span>}
            >
              {list.length ? (
                <DataTable detailTitle="Chứng từ chờ duyệt"
                  caption={title}
                  keyOf={(r) => String(r.id)}
                  columns={[
                    { key: 'ref_code', head: 'Chứng từ' },
                    { key: 'ref_type', head: 'Loại' },
                    { key: 'ref_amount', head: 'Số tiền', align: 'right', render: (r) => (r.ref_amount != null ? fmtVND(r.ref_amount) : '—') },
                    { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
                  ]}
                  rows={list} pageSize={20}
                  highlightKey={pending.length ? pending[0] && String(pending[0].id) : undefined}
                  empty={<EmptyState title="Không có chứng từ" />}
                />
              ) : <EmptyState title="Không có chứng từ chờ duyệt" icon="check" />}
            </SectionCard>
          );
        }

        // --- Cảnh báo vận hành: "Operational Health" ---
        if (kind === 'alerts') {
          const list = Array.isArray(v) ? v : [];
          return (
            <SectionCard
              key={id}
              title={title}
              desc={list.length
                ? `${list.length} mục cần chú ý theo dõi tồn kho.`
                : 'Không có cảnh báo trong phạm vi của bạn.'}
              actions={<span className={'badge ' + (list.length ? 'warn' : 'ok')}>{list.length} cảnh báo</span>}
            >
              {list.length ? (
                <BarList
                  items={list.filter(a => a.stock != null || a.qty != null).slice(0, 10).map((a) => ({
                    label: `${a.sku || a.code || '—'} · ${a.name || ''}`,
                    value: Number(a.stock ?? a.qty),
                  }))}
                />
              ) : <EmptyState title="Không có cảnh báo" icon="check" />}
            </SectionCard>
          );
        }

        // --- Phòng ban: "Business Overview" ---
        if (kind === 'dept') {
          const rows = Object.entries(v || {})
            .filter(([, d]) => d && typeof d === 'object' && !d.hidden)
            .map(([k, d]) => ({
              dept: k,
              headcount: d.headcount ?? '—',
              revenue: d.revenue30d ?? null,
              pending: d.approvals_pending ?? '—',
            }));
          return (
            <SectionCard key={id} title={title} desc="Chỉ phòng ban nằm trong phạm vi dữ liệu của bạn.">
              {rows.length ? (
                <DataTable detailTitle="Tổng quan phòng ban"
                  caption={title}
                  keyOf={(r) => r.dept}
                  columns={[
                    { key: 'dept', head: 'Phòng ban' },
                    { key: 'headcount', head: 'Nhân sự', align: 'right' },
                    { key: 'revenue', head: 'Doanh thu 30 ngày', align: 'right', render: (r) => (r.revenue != null ? fmtVND(r.revenue) : '—') },
                    { key: 'pending', head: 'Chờ duyệt', align: 'right' },
                  ]}
                  rows={rows}
                  empty={<EmptyState title="Không có dữ liệu phòng ban" />}
                />
              ) : <EmptyState title="Không có dữ liệu phòng ban" />}
            </SectionCard>
          );
        }

        // --- Mảng danh sách -> bảng (Records) ---
        if (Array.isArray(v)) {
          const rows = listRows(v);
          return (
            <SectionCard key={id} title={title} desc={`${v.length} bản ghi trong phạm vi của bạn.`}>
              {rows.length ? (
                <DataTable detailTitle={title} pageSize={12}
                  caption={title}
                  keyOf={r => r.id ?? r.code ?? r.sku}
                  columns={listColumns(rows)}
                  rows={rows}
                  empty={<EmptyState title="Chưa có dữ liệu" />}
                />
              ) : <EmptyState title="Chưa có dữ liệu" />}
            </SectionCard>
          );
        }

        // --- Object tổng hợp -> bảng chỉ số ---
        const rows = kvRows(v, 12);
        return (
          <SectionCard key={id} title={title}>
            {rows.length ? (
              <DataTable
                caption={title}
                keyOf={(r) => r.metric}
                columns={[
                  { key: 'metric', head: 'Chỉ số', render: (r) => label(r.metric) },
                  { key: 'value', head: 'Giá trị' },
                ]}
                rows={rows}
                empty={<EmptyState title="Chưa có dữ liệu" />}
              />
            ) : <EmptyState title="Chưa có dữ liệu" />}
          </SectionCard>
        );
      })}
    </>
  );
}
