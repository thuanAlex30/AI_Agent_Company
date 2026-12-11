import { useMemo } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { BarList, DataTable, EmptyState, ErrorState, KpiCard, LoadingState, PageHeader, SectionCard, StatusBadge } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// Dashboard theo vai: moi role chi thay khoi thuoc quyen cua minh.
// Moi khoi goi API rieng bang Promise.allSettled; khoi 403 bi AN thay vi lam sap ca tab.
// Khong co so lieu gia: khoi nao khong lay duoc du lieu thi khong hien.

// Dinh nghia khoi theo vai: [id, nhan, api, kieu hien thi].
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
  leader: [
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
    ['ov', 'Phòng ban', '/api/departments/overview', 'dept'],
  ],
  warehouse: [
    ['ops', 'Cảnh báo kho', '/api/ops/alerts', 'alerts'],
    ['prod', 'Sản phẩm', '/api/products', 'prod'],
  ],
  accountant: [
    ['fin', 'Tài chính', '/api/finance/kpis', 'kpi'],
    ['ap', 'Chờ duyệt', '/api/approvals?limit=200', 'appr'],
  ],
  staff: [
    ['ap', 'Đề xuất của tôi', '/api/approvals?limit=50', 'appr'],
  ],
  hr: [['ov', 'Phòng ban', '/api/departments/overview', 'dept']],
  it: [['inc', 'Sự cố IT', '/api/it-incidents', 'inc']],
  legal: [['risks', 'Rủi ro', '/api/risks', 'risks']],
  qa: [['qa', 'Kiểm QA', '/api/qa-checks', 'prod']],
  product: [['pf', 'Tính năng', '/api/product-features', 'prod']],
  marketing: [['mk', 'Chiến dịch', '/api/campaigns', 'prod']],
  cskh: [['t', 'Ticket', '/api/cskh/tickets', 'prod']],
  sales: [['sales', 'Kinh doanh', '/api/sales/kpi', 'kpi']],
};

function blocksFor(role) {
  return ROLE_BLOCKS[role] || [];
}

// Nap song song; loi 403 -> null (an khoi), loi khac -> giu de hien ErrorState.
async function loadRoleDashboard(blocks) {
  const settled = await Promise.allSettled(blocks.map(([, , url]) => api(url)));
  const out = {};
  let firstErr = null;
  settled.forEach((s, i) => {
    if (s.status === 'fulfilled') out[blocks[i][0]] = s.value;
    else if (s.reason && s.reason.status === 403) out[blocks[i][0]] = null;
    else if (!firstErr) firstErr = s.reason;
  });
  return { out, firstErr };
}

function kvRows(obj, limit = 8) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj)
    .filter(([, v]) => typeof v === 'number' || typeof v === 'string')
    .slice(0, limit)
    .map(([k, v]) => ({ metric: k, value: v }));
}

// Ten truong API -> nhan tieng Viet (chi nhan da biet; khac giu nguyen).
const LABEL = {
  revenue: 'Doanh thu', profit: 'Lợi nhuận', orders: 'Đơn hàng', pending: 'Chờ duyệt',
  receivable: 'Phải thu', payable: 'Phải trả', cash: 'Tiền mặt', expense: 'Chi phí',
  headcount: 'Nhân sự', stock_low: 'SKU tồn thấp', open: 'Đang mở', win_rate: 'Tỉ lệ thắng',
};
const label = (k) => LABEL[k] || k;

export default function RoleDashboard({ user, toast }) {
  const role = user?.role;
  const blocks = useMemo(() => blocksFor(role), [role]);
  const { data, loading, error, reload } = useQuery(() => loadRoleDashboard(blocks), [blocks]);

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

  return (
    <>
      <PageHeader
        title={`Tổng quan ${role || ''}`}
        desc="Số liệu theo phạm vi dữ liệu server quyết định cho tài khoản của bạn."
        actions={<button className="btn ghost small" onClick={reload}><Icon name="refresh" size={14} />Làm mới</button>}
      />

      {!visible.length && (
        <EmptyState title="Chưa có dữ liệu trong phạm vi" hint="Tài khoản chưa được cấp quyền đọc khối tổng quan nào." />
      )}

      {blocks.map(([id, title, , kind]) => {
        const v = out[id];
        if (v === null || v === undefined) return null; // 403 -> an
        if (kind === 'kpi') {
          const rows = kvRows(v, 6);
          if (!rows.length) return null;
          return (
            <SectionCard key={id} title={title}>
              <div className="grid kpi-grid">
                {rows.map((r) => (
                  <KpiCard key={r.metric} label={label(r.metric)} value={typeof r.value === 'number' && /revenue|profit|cash|receivable|payable|expense/i.test(r.metric) ? fmtVND(r.value) : String(r.value)} />
                ))}
              </div>
            </SectionCard>
          );
        }
        if (kind === 'appr') {
          const list = Array.isArray(v) ? v : [];
          const pending = list.filter((a) => a.status === 'pending');
          return (
            <SectionCard key={id} title={title} desc={`${pending.length} chờ duyệt / ${list.length} tổng`}>
              {list.length ? (
                <DataTable
                  caption={title}
                  keyOf={(r) => String(r.id)}
                  columns={[
                    { key: 'ref_code', label: 'Chứng từ' },
                    { key: 'ref_type', label: 'Loại' },
                    { key: 'ref_amount', label: 'Số tiền', render: (r) => (r.ref_amount != null ? fmtVND(r.ref_amount) : '—') },
                    { key: 'status', label: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> },
                  ]}
                  rows={list.slice(0, 20)}
                  empty={<EmptyState title="Không có chứng từ" />}
                />
              ) : <EmptyState title="Không có chứng từ chờ duyệt" />}
            </SectionCard>
          );
        }
        if (kind === 'dept') {
          const rows = Object.entries(v || {})
            .filter(([, d]) => d && typeof d === 'object' && !d.hidden)
            .map(([k, d]) => ({ dept: k, headcount: d.headcount ?? '—', revenue: d.revenue30d ?? null, pending: d.approvals_pending ?? '—' }));
          return (
            <SectionCard key={id} title={title} desc="Chỉ phòng ban trong phạm vi của bạn">
              {rows.length ? (
                <DataTable
                  caption={title}
                  keyOf={(r) => r.dept}
                  columns={[
                    { key: 'dept', label: 'Phòng ban' },
                    { key: 'headcount', label: 'Nhân sự' },
                    { key: 'revenue', label: 'Doanh thu 30d', render: (r) => (r.revenue != null ? fmtVND(r.revenue) : '—') },
                    { key: 'pending', label: 'Chờ duyệt' },
                  ]}
                  rows={rows}
                  empty={<EmptyState title="Không có dữ liệu phòng ban" />}
                />
              ) : <EmptyState title="Không có dữ liệu phòng ban" />}
            </SectionCard>
          );
        }
        if (kind === 'alerts') {
          const list = Array.isArray(v) ? v : [];
          return (
            <SectionCard key={id} title={title} desc={`${list.length} cảnh báo`}>
              {list.length ? (
                <BarList items={list.slice(0, 10).map((a) => ({ label: `${a.sku || a.code || '—'} · ${a.name || ''}`, value: Number(a.stock ?? a.qty ?? 0) }))} />
              ) : <EmptyState title="Không có cảnh báo" />}
            </SectionCard>
          );
        }
        // kind khac: bang key/value don gian.
        const rows = kvRows(v, 12);
        return (
          <SectionCard key={id} title={title}>
            {rows.length ? (
              <DataTable
                caption={title}
                keyOf={(r) => r.metric}
                columns={[{ key: 'metric', label: 'Chỉ số', render: (r) => label(r.metric) }, { key: 'value', label: 'Giá trị' }]}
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
