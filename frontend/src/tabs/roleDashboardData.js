import { api, fmtVND } from '../api.js';
import { focusForRole } from '../roleFocus.js';

const dateFormat = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' });
const timeFormat = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', timeStyle: 'short' });
const businessDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
const day = 86_400_000;
export const number = (value) => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)) ? n : null;
};
const integerText = value => typeof value === 'string' && /^-?\d+$/.test(value.trim());
export const formatNumber = (value) => integerText(value) ? BigInt(value).toLocaleString('vi-VN')
  : value == null ? '—' : value.toLocaleString('vi-VN');
export const formatMoney = (value) => value == null ? '—' : fmtVND(value);
const parseDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const normalized = value.replace(' ', 'T');
  const timestamp = Date.parse(/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(normalized) ? `${normalized}Z` : normalized);
  return Number.isFinite(timestamp) ? timestamp : null;
};
const formatDate = (value, includeTime) => {
  const date = parseDate(value);
  if (date == null) return '—';
  return includeTime ? `${dateFormat.format(date)} ${timeFormat.format(date)}` : dateFormat.format(date);
};
const isPastDate = (value, now) => parseDate(value) != null && value.slice(0, 10) < businessDate.format(now);

const LABELS = {
  pending: 'Đang chờ', approved: 'Đã duyệt', rejected: 'Đã từ chối', cancelled: 'Đã hủy',
  order: 'Đơn hàng', purchase_order: 'Đơn mua hàng', expense: 'Chi phí', contract: 'Hợp đồng', leave: 'Nghỉ phép', discount: 'Chiết khấu',
  manager: 'Quản lý', leader: 'Trưởng nhóm', director: 'Giám đốc khối', ceo: 'Tổng giám đốc', cfo: 'Giám đốc tài chính', board: 'Hội đồng', legal: 'Pháp chế',
  pending_approval: 'Chờ phê duyệt', draft: 'Bản nháp', confirmed: 'Đã xác nhận', unpaid: 'Chưa thanh toán', paid: 'Đã thanh toán', refunded: 'Đã hoàn tiền',
  new: 'Mới', mql: 'Đủ chuẩn marketing', sql: 'Đủ chuẩn kinh doanh', quoted: 'Đã báo giá', negotiating: 'Đang đàm phán', won: 'Đã thắng', lost: 'Đã mất',
  sent: 'Đã gửi', accepted: 'Đã chấp nhận', expired: 'Hết hạn', legal_review: 'Chờ pháp chế rà soát', signed: 'Đã ký', terminated: 'Đã chấm dứt',
  open: 'Đang mở', fixing: 'Đang khắc phục', processing: 'Đang xử lý', resolved: 'Đã xử lý', closed: 'Đã đóng', mitigating: 'Đang giảm thiểu',
  low: 'Thấp', normal: 'Bình thường', medium: 'Trung bình', high: 'Cao', critical: 'Nghiêm trọng', urgent: 'Khẩn cấp', p1: 'P1', p2: 'P2', p3: 'P3', p4: 'P4',
  present: 'Có mặt', late: 'Đi muộn', absent: 'Vắng', pass: 'Đạt', fail: 'Không đạt',
  idea: 'Ý tưởng', spec: 'Đặc tả', building: 'Đang phát triển', testing: 'Đang kiểm thử', released: 'Đã phát hành',
  received: 'Đã nhận', shipping: 'Đang giao', delivered: 'Đã giao', done: 'Hoàn thành', failed: 'Thất bại',
  matched: 'Đã đối soát', unmatched: 'Chưa đối soát', payable: 'Phải trả', receivable: 'Phải thu',
  current: 'Chưa quá hạn', overdue: '1–30 ngày quá hạn', overdue_30: '31–60 ngày quá hạn', overdue_60: '61–90 ngày quá hạn', overdue_90: 'Trên 90 ngày quá hạn',
  todo: 'Cần làm', doing: 'Đang làm', shipment: 'Vận đơn', product: 'Sản phẩm',
  facebook: 'Facebook', tiktok: 'TikTok', zalo: 'Zalo', shopee: 'Shopee', offline: 'Ngoại tuyến', seo: 'Tìm kiếm tự nhiên',
  create: 'Tạo', update: 'Cập nhật', delete: 'Xóa', approve: 'Phê duyệt', reject: 'Từ chối',
};
export const enumLabel = (value, labels = LABELS) => !value ? 'Chưa xác định' : (Object.hasOwn(labels, value) ? labels[value] : 'Khác');
export const toneOf = (value) => {
  if (['p1', 'critical', 'urgent', 'failed', 'fail', 'rejected', 'absent'].includes(value) || String(value).startsWith('overdue')) return 'err';
  if (['pending', 'pending_approval', 'high', 'late', 'unmatched', 'legal_review', 'fixing', 'testing', 'expired'].includes(value)) return 'warn';
  if (['approved', 'matched', 'resolved', 'done', 'pass', 'signed', 'received', 'released', 'present', 'paid', 'delivered'].includes(value)) return 'ok';
  return undefined;
};

export const FIELDS = {
  id: ['Mã', 'id'], code: ['Mã'], ref_code: ['Chứng từ'], ref_type: ['Loại chứng từ', 'enum'],
  ref_id: ['Mã tham chiếu'], ref_amount: ['Số tiền', 'money'], level: ['Cấp duyệt', 'enum'],
  status: ['Trạng thái', 'enum'], created_at: ['Ngày tạo', 'datetime'], signed_date: ['Ngày ký', 'date'],
  defect: ['Lỗi ghi nhận'], title: ['Tiêu đề'], employee_code: ['Mã nhân viên'], dept_code: ['Phòng ban'], department: ['Phòng ban'],
  name: ['Tên'], sku: ['SKU'], stock: ['Tồn thực tế', 'number'], stock_alert: ['Ngưỡng cảnh báo', 'number'],
  shortage: ['Thiếu so với ngưỡng', 'number'], priority: ['Ưu tiên', 'enum'], severity: ['Mức độ', 'enum'],
  sla_due: ['Hạn SLA', 'datetime'], risk_level: ['Mức độ', 'enum'], due_date: ['Hạn xử lý', 'date'],
  stage: ['Giai đoạn', 'enum'], result: ['Kết quả', 'enum'], service_ref_type: ['Đối tượng kiểm tra', 'enum'],
  mttr_min: ['Thời gian xử lý (phút)', 'number'], valid_until: ['Hiệu lực đến', 'date'], amount: ['Số tiền', 'money'],
  trans_date: ['Ngày giao dịch', 'date'], work_date: ['Ngày công', 'date'], check_in: ['Giờ vào'], check_out: ['Giờ ra'],
  position: ['Vị trí'], qty: ['Số lượng', 'number'], opened_date: ['Ngày mở', 'date'],
  order_date: ['Ngày đặt', 'date'], need_date: ['Ngày cần hàng', 'date'],
  carrier: ['Đơn vị vận chuyển'], action: ['Thao tác', 'enum'], table_name: ['Nhóm hồ sơ'], record_id: ['Mã bản ghi'],
  bucket: ['Tuổi nợ', 'enum'], type: ['Loại công nợ', 'enum'], remain: ['Còn lại', 'money'],
  channel: ['Kênh', 'enum'], cost: ['Chi phí', 'money'], leads: ['Khách tiềm năng', 'number'], orders: ['Đơn quy đổi', 'number'],
  start_date: ['Bắt đầu', 'date'], end_date: ['Kết thúc', 'date'], cpo: ['Chi phí mỗi đơn', 'money'],
  headcount: ['Nhân sự', 'number'], orders30d: ['Đơn đã duyệt 30 ngày', 'number'], revenue30d: ['Doanh thu 30 ngày', 'money'],
  workload: ['Chỉ số chính'], workloadValue: ['Số lượng', 'number'],
  pending: ['Chờ duyệt', 'number'],
};

export function presentField(field, value) {
  if (value == null || value === '') return '—';
  const variant = FIELDS[field][1];
  if (variant === 'id') return `#${value}`;
  if (variant === 'enum') return field === 'level' && number(value) != null ? 'Cấp ' + value : enumLabel(value);
  if (variant === 'money') return formatMoney(value);
  if (variant === 'number') return formatNumber(integerText(value) ? value : number(value));
  if (variant === 'date' || variant === 'datetime') return formatDate(value, variant === 'datetime');
  return String(value);
}

const stocks = ['sku', 'name', 'stock', 'stock_alert', 'shortage'];
const approval = ['ref_code', 'ref_type', 'level', 'status', 'created_at', 'ref_amount'];
const approvalRoute = { route: 'approvals', routePermission: 'approvals.read', routeLabel: 'Mở phê duyệt', events: ['approval.'] };
const financeRoute = { route: 'finance', routePermission: 'finance.read', routeLabel: 'Mở tài chính', events: ['debt.', 'order.', 'approval.'] };
const stockRoute = { route: 'ops', routePermission: 'products.read', routeLabel: 'Mở kho và vận hành' };
const salesRoute = { route: 'sales', routePermission: 'orders.read', routeLabel: 'Mở kinh doanh', events: ['order.', 'approval.'] };
const cskhRoute = { route: 'cskh', routePermission: 'cskh.tickets.read', routeLabel: 'Mở chăm sóc khách hàng', events: ['ticket.'] };
const productRoute = { route: 'product', routePermission: 'product.features.read', routeLabel: 'Mở sản phẩm' };
const legalRoute = { route: 'legal', routePermission: 'audit.read', routeLabel: 'Mở pháp chế' };
const hrRoute = { route: 'hr', routePermission: 'hr.read', routeLabel: 'Mở nhân sự' };
const qaRoute = { route: 'qa', routePermission: 'qa.checks.read', routeLabel: 'Mở kiểm tra chất lượng' };
const itRoute = { route: 'it', routePermission: 'it.incidents.read', routeLabel: 'Mở sự cố công nghệ' };
const mkRoute = { route: 'marketing', routePermission: 'marketing.campaigns.read', routeLabel: 'Mở marketing' };
const set = (status, ...values) => values.includes(status);
const openIncident = (row) => set(row.status, 'open', 'fixing');
const overdue = (row) => String(row.bucket || '').startsWith('overdue');
const queue = (label, match, tone = 'warn') => ({ label, match, tone });

export const DATASETS = {
  sales: { title: 'Kinh doanh', url: '/api/sales/kpi', permission: 'sales.kpi.read', kind: 'kpi', ...salesRoute },
  fin: { title: 'Tài chính', url: '/api/finance/kpis', permission: 'finance.read', kind: 'kpi', ...financeRoute },
  csat: { title: 'Hài lòng (CSAT)', url: '/api/cskh/csat', permission: 'cskh.csat.read', kind: 'kv', ...cskhRoute },
  health: { title: 'Sức khỏe hệ thống', url: '/api/it/health', permission: 'it.health.read', kind: 'kv', ...itRoute },
  ov: { title: 'Phòng ban', url: '/api/departments/overview', permission: 'departments.overview.read', kind: 'dept',
    fields: ['department', 'workload', 'workloadValue', 'headcount', 'orders30d', 'revenue30d', 'pending'], events: ['approval.', 'order.'] },
  ap: { title: 'Phiếu phê duyệt', url: '/api/approvals?status=pending&limit=200', permission: 'approvals.read', kind: 'appr',
    fields: approval, limit: 200, ...approvalRoute, queues: [queue('Phiếu đang chờ', (r) => r.status === 'pending')] },
  mine: { title: 'Đề xuất của tôi', url: '/api/approvals/mine?limit=50', permission: 'approvals.request', kind: 'appr',
    fields: approval, limit: 50, events: ['approval.'], queues: [queue('Đang chờ phản hồi', (r) => r.status === 'pending'), queue('Đề xuất bị từ chối', (r) => r.status === 'rejected', 'err'), queue('Đề xuất đã duyệt', r => r.status === 'approved', 'ok')] },
  orders: { title: 'Đơn hàng', url: '/api/orders', permission: 'orders.read', fields: ['code', 'status', 'amount', 'order_date'], limit: 200, ...salesRoute,
    queues: [queue('Đơn chờ phê duyệt', (r) => r.status === 'pending_approval')] },
  ops: { title: 'Cảnh báo tồn kho', url: '/api/ops/alerts', permission: 'ops.alerts.read', kind: 'alerts', fields: stocks, ...stockRoute, events: ['stock.', 'order.', 'approval.'],
    queues: [queue('Mã hàng hết tồn theo phạm vi', (r) => r.stock != null && r.stock <= 0, 'err')] },
  prod: { title: 'Danh mục sản phẩm', url: '/api/products', permission: 'products.read', kind: 'prod', fields: ['sku', 'name'], ...stockRoute },
  po: { title: 'Đơn mua hàng', url: '/api/purchase-orders', permission: 'purchase_orders.read', fields: ['code', 'status', 'need_date', 'created_at'], limit: 200, ...stockRoute, events: ['approval.'],
    queues: [queue('Đơn mua trễ ngày cần hàng', (r, now) => set(r.status, 'draft', 'pending_approval', 'approved', 'sent') && isPastDate(r.need_date, now), 'err')] },
  shp: { title: 'Vận đơn', url: '/api/shipments', permission: 'shipments.read', fields: ['id', 'status', 'carrier', 'created_at'], limit: 200, ...stockRoute, events: ['shipment.', 'order.'],
    queues: [queue('Giao hàng thất bại', (r) => r.status === 'failed', 'err'), queue('Chờ xuất hàng', (r) => r.status === 'pending')] },
  today: { title: 'Chấm công hôm nay', url: '/api/hr/today', permission: 'hr.read', fields: ['employee_code', 'dept_code', 'status', 'work_date', 'check_in', 'check_out'], ...hrRoute,
    queues: [queue('Đi muộn hoặc vắng', (r) => set(r.status, 'late', 'absent'))] },
  hire: { title: 'Tuyển dụng', url: '/api/recruitments', permission: 'hr.read', fields: ['position', 'dept_code', 'qty', 'status', 'opened_date'], limit: 100, ...hrRoute,
    queues: [queue('Vị trí đang mở', (r) => r.status === 'open')] },
  inc: { title: 'Sự cố IT', url: '/api/it-incidents', permission: 'it.incidents.read', kind: 'inc', fields: ['code', 'title', 'severity', 'status', 'created_at', 'mttr_min'], limit: 200, ...itRoute,
    queues: [queue('Ưu tiên P1 và P2', (r) => openIncident(r) && set(r.severity, 'p1', 'p2'), 'err'), queue('Đang khắc phục', r => r.status === 'fixing'), queue('Chưa tiếp nhận', r => r.status === 'open')] },
  risks: { title: 'Rủi ro', url: '/api/risks', permission: 'risks.read', kind: 'risks', fields: ['title', 'risk_level', 'status', 'due_date'], limit: 200, ...legalRoute,
    queues: [queue('Rủi ro mở mức cao hoặc nghiêm trọng', (r) => set(r.status, 'open', 'mitigating') && set(r.risk_level, 'high', 'critical'), 'err')] },
  contracts: { title: 'Hợp đồng', url: '/api/contracts', permission: 'sales.contracts.read', fields: ['code', 'status', 'signed_date', 'created_at'], limit: 200, events: ['approval.'],
    queues: [queue('Hợp đồng cần pháp chế rà soát', (r) => r.status === 'legal_review')] },
  audit: { title: 'Nhật ký kiểm toán', url: '/api/audit', permission: 'audit.read', fields: ['id', 'action', 'table_name', 'record_id', 'created_at'], limit: 200, ...legalRoute, events: ['approval.', 'order.', 'shipment.', 'audit.'],
    queues: [queue('Sự kiện xóa cần rà soát', (r) => r.action === 'delete')] },
  qa: { title: 'Kiểm tra chất lượng', url: '/api/qa-checks', permission: 'qa.checks.read', kind: 'prod', fields: ['code', 'service_ref_type', 'ref_id', 'result', 'created_at'], limit: 200, ...qaRoute,
    queues: [queue('Lần kiểm tra không đạt', (r) => r.result === 'fail', 'err')] },
  pf: { title: 'Tính năng', url: '/api/product-features', permission: 'product.features.read', kind: 'prod', fields: ['title', 'stage', 'created_at'], limit: 200, ...productRoute,
    queues: [queue('Đang kiểm thử', (r) => r.stage === 'testing'), queue('Đang phát triển', r => r.stage === 'building'), queue('Đã phát hành', r => r.stage === 'released', 'ok')] },
  sop: { title: 'Công việc theo quy trình', url: '/api/sop-tasks', permission: 'sop.read', fields: ['title', 'dept_code', 'status', 'due_date'], limit: 200, ...qaRoute,
    queues: [queue('Công việc quá hạn', (r, now) => r.status === 'overdue' || (set(r.status, 'todo', 'doing') && isPastDate(r.due_date, now)), 'err')] },
  mk: { title: 'Chiến dịch', url: '/api/campaigns', permission: 'marketing.campaigns.read', kind: 'prod', fields: ['name', 'channel', 'start_date', 'end_date'], limit: 100, ...mkRoute },
  roi: { title: 'Hiệu quả chiến dịch', url: '/api/marketing/roi', permission: 'marketing.reports.read', fields: ['name', 'leads', 'orders', 'cost', 'cpo'], ...mkRoute, events: ['order.', 'lead.'],
    queues: [queue('Có chi phí nhưng chưa ghi nhận đơn', (r) => r.orders === 0 && r.cost > 0)] },
  leads: { ...salesRoute, title: 'Khách tiềm năng', url: '/api/leads', permission: 'sales.leads.read', fields: ['id', 'stage', 'created_at'], limit: 200,
    queues: [queue('Cơ hội mới', (r) => r.stage === 'new')] },
  t: { title: 'Yêu cầu hỗ trợ', url: '/api/cskh/tickets', permission: 'cskh.tickets.read', kind: 'prod', fields: ['code', 'priority', 'status', 'sla_due'], limit: 200, ...cskhRoute,
    queues: [queue('Yêu cầu chưa tiếp nhận', (r) => r.status === 'open')] },
  sla: { title: 'Quá hạn SLA', url: '/api/cskh/sla', permission: 'cskh.sla.read', fields: ['code', 'priority', 'sla_due'], ...cskhRoute,
    queues: [queue('Yêu cầu quá hạn SLA', () => true, 'err')] },
  quotes: { title: 'Báo giá', url: '/api/quotes', permission: 'sales.quotes.read', fields: ['code', 'status', 'amount', 'valid_until'], limit: 200, ...salesRoute,
    queues: [queue('Đã gửi, chờ phản hồi', (r) => r.status === 'sent'), queue('Báo giá hết hiệu lực', (r, now) => r.status === 'expired' || (r.status === 'sent' && isPastDate(r.valid_until, now)), 'err')] },
  tx: { title: 'Đối soát giao dịch', url: '/api/transactions', permission: 'finance.read', fields: ['id', 'status', 'amount', 'trans_date'], limit: 500, ...financeRoute,
    queues: [queue('Giao dịch chưa đối soát', (r) => r.status === 'unmatched', 'err')] },
  debts: { title: 'Công nợ', url: '/api/debts', permission: 'finance.read', fields: ['id', 'type', 'bucket', 'due_date', 'remain'], limit: 500, ...financeRoute,
    queues: [queue('Khoản nợ quá hạn', overdue, 'err')] },
  receivables: { title: 'Tuổi nợ phải thu', url: '/api/debts', permission: 'finance.read', fields: ['id', 'bucket', 'due_date', 'remain'], limit: 500, ...financeRoute,
    queues: [queue('Khoản phải thu quá hạn', overdue, 'err')] },
};

// Derive focused queues from the same permitted response as the main panel.
DATASETS.defects = {
  ...DATASETS.qa, title: 'Cần khắc phục', fields: ['service_ref_type', 'ref_id', 'defect', 'created_at'],
  queues: [], source: 'qa', include: row => (row.result ?? row.status) === 'fail',
};
DATASETS.testing = {
  ...DATASETS.pf, title: 'Chờ hoàn tất kiểm thử', queues: [], source: 'pf',
  include: row => row.stage === 'testing',
};

// Only link a KPI to records whose inclusion can be derived from the returned fields.
export function metricRecords(key, out) {
  const source = out.receivables ? 'receivables' : 'debts';
  if (['ar_total', 'ar_overdue'].includes(key) && Array.isArray(out[source])) {
    return { source, rows: out[source].filter(row =>
      (source === 'receivables' || row.type === 'receivable') && number(row.remain) > 0 &&
      !set(row.bucket, 'paid', 'cancelled') && (key !== 'ar_overdue' || overdue(row))) };
  }
  if (['open', 'p1_open', 'mttr_min'].includes(key) && Array.isArray(out.inc)) {
    return { source: 'inc', rows: out.inc.filter(row => key === 'mttr_min' ? row.mttr_min != null
      : openIncident(row) && (key !== 'p1_open' || row.severity === 'p1')) };
  }
  if (key === 'win_rate' && Array.isArray(out.leads)) {
    return { source: 'leads', rows: out.leads.filter(row => row.stage === 'won') };
  }
  return null;
}

const moneyMetric = (key, label, hint) => ({ key, label, hint, format: formatMoney });
const countMetric = (key, label, hint) => ({ key, label, hint, format: formatNumber });
export const METRICS = {
  sales: [moneyMetric('grossRevenue30d', 'Doanh thu gộp', 'Giá trị đơn được duyệt từ 30 ngày trước.'),
    moneyMetric('refundedRevenue30d', 'Giá trị đơn hoàn', 'Giá trị giảm trừ của đơn đã hoàn cùng kỳ.'),
    moneyMetric('revenue30d', 'Doanh thu ròng', 'Giá trị đơn đã duyệt sau khi loại đơn hoàn tiền, tính cả ngày bắt đầu.'),
    countMetric('orders30d', 'Đơn đã duyệt', 'Từ 30 ngày trước, tính cả ngày bắt đầu.'),
    { key: 'win_rate', label: 'Tỷ lệ thắng', hint: 'Cơ hội đã thắng trên tổng cơ hội trong phạm vi.', format: (v) => v == null ? '—' : `${formatNumber(v)}%` }],
  fin: [moneyMetric('ar_total', 'Tổng phải thu', 'Số dư phải thu đang mở.'),
    moneyMetric('ar_overdue', 'Phải thu quá hạn', 'Số dư phải thu đã quá hạn.'),
    moneyMetric('ar_due_soon', 'Phải thu sắp đến hạn', 'Theo ngưỡng do hệ thống tài chính áp dụng.'),
    countMetric('dso', 'Số ngày thu tiền (DSO)', 'Phải thu chia cho doanh thu bình quân ngày trong 30 ngày.'),
    moneyMetric('thu', 'Thu đã ghi nhận', 'Các khoản thanh toán phải thu trong phạm vi.'),
    moneyMetric('chi', 'Chi đã ghi nhận', 'Thanh toán chi phí và khoản phải trả trong phạm vi.')],
  csat: [{ key: 'avg', label: 'Điểm hài lòng', hint: 'Điểm trung bình trên thang 5.', format: (v) => v == null ? '—' : String(v) },
    countMetric('count', 'Lượt đánh giá', 'Số lượt đánh giá trong phạm vi.')],
  health: [countMetric('p1_open', 'Sự cố P1 chưa xử lý xong', 'Đang mở hoặc đang khắc phục trong phạm vi của bạn.'),
    countMetric('open', 'Tổng sự cố chưa xử lý xong', 'Đang mở hoặc đang khắc phục trong phạm vi của bạn.'),
    countMetric('mttr_min', 'Thời gian xử lý trung bình (phút)', 'Tính trên sự cố đã ghi thời gian xử lý.')],
};

const projection = (row, fields) => Object.fromEntries(fields.map((key) => {
  const value = row[key];
  const type = FIELDS[key]?.[1];
  if ((type === 'money' || type === 'number') && integerText(value) && number(value) == null) return [key, value];
  if (type === 'money' && integerText(value)) return [key, value];
  if (type === 'number' || type === 'money') return [key, number(value)];
  return [key, typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? value : null];
}));

const overviewFields = {
  ceo: ['Điều hành', 'Chờ duyệt', 'approvals_pending'], sales: ['Kinh doanh', 'Đơn ghi nhận', 'orders30d'],
  hr: ['Nhân sự', 'Có mặt hôm nay', 'present_today'], cskh: ['Chăm sóc khách hàng', 'Yêu cầu đang mở', 'open'],
  marketing: ['Marketing', 'Khách tiềm năng', 'leads'], ops: ['Vận hành', 'Vận đơn đang mở', 'shipments_open'],
  supply: ['Kho', 'Đơn mua đang mở', 'po_open'], finance: ['Tài chính', 'Khoản phải thu quá hạn', 'ar_overdue_count'],
  it: ['Công nghệ', 'Sự cố đang mở', 'open'], legal: ['Pháp chế', 'Rủi ro đang mở', 'risks_open'],
  qa: ['Chất lượng', 'Lần kiểm tra không đạt', 'fail'], product: ['Sản phẩm', 'Tính năng', 'total'],
};
function project(id, value) {
  if (METRICS[id]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidResponse();
    const output = projection(value, METRICS[id].map((metric) => metric.key));
    if (id === 'fin') output.ar_total = value.ar_total ?? value.ar ?? null;
    if (id === 'csat' && number(value.count) === 0) output.avg = null;
    return output;
  }
  if (id === 'ov') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidResponse();
    return Object.entries(overviewFields).filter(([key]) => value[key] && !value[key].hidden).map(([key, [department, workload, metric]]) => {
      const row = value[key];
      if (row.error || row.status === 'error') return { id: key, department, unavailable: true };
      return projection({ ...row, id: key, department, workload, workloadValue: row[metric], pending: row.approvals_pending }, ['id', ...DATASETS.ov.fields]);
    });
  }
  const list = id === 'roi' ? value?.rows : value;
  if (!Array.isArray(list)) throw invalidResponse();
  return list.filter((row) => row && typeof row === 'object' && !Array.isArray(row))
    .filter(row => !DATASETS[id].include || DATASETS[id].include(row))
    .filter((row) => id !== 'receivables' || (row.type === 'receivable' && number(row.remain) > 0 && !set(row.bucket, 'paid', 'cancelled')))
    .map((row) => {
      const augmented = { ...row };
      if (id === 'audit') augmented.record_id = row.record_key ?? row.record_id;
    if (id === 'qa' || id === 'defects') Object.assign(augmented, { result: row.result ?? row.status, service_ref_type: row.ref_type });
      if (id === 'risks') augmented.risk_level = row.level;
      if (id === 'roi') {
        augmented.id = row.campaign_id;
        augmented.cpo = row.cpo ?? null;
      }
      if (id === 'ops') {
        const stock = number(row.stock);
        const limit = number(row.stock_alert);
        augmented.shortage = stock != null && limit != null ? Math.max(0, limit - stock) : null;
      }
      return projection(augmented, ['id', ...DATASETS[id].fields.filter((field) => field !== 'id')]);
    });
}

const invalidResponse = () => Object.assign(new Error('Dữ liệu trả về không hợp lệ.'), { code: 'INVALID_RESPONSE' });
export const fullScope = (scope) => !scope?.denied && (scope?.all_depts === true || scope?.depts === 'ALL');
function overviewScope(role, scope) {
  if (scope?.denied || scope?.role !== role) return false;
  if (role === 'owner' || role === 'ceo') return fullScope(scope);
  return scope.all_depts === false && Array.isArray(scope.depts) && scope.depts.length > 0 &&
    (scope.dept !== 'multi' || scope.depts.includes(scope.user_dept));
}
export const blocksFor = (role, permissions, scope) => focusForRole(role).panels
  .filter((id) => {
    if (id === 'ov' && !overviewScope(role, scope)) return false;
    const { permission, allDepts } = DATASETS[id];
    return (!allDepts || fullScope(scope)) && (!permissions || permissions.includes(permission)) && (!scope?.denied || id === 'mine');
  })
  .map((id) => {
    const { title, url, kind } = DATASETS[id];
    return [id, title, url, kind || 'list'];
  });

export async function loadRoleDashboard(blocks, signal, { previous, events, source } = {}) {
  const targeted = previous && (source || (events instanceof Set && events.size > 0));
  const changes = {
    sales: ['order','lead','payment'], leads: ['lead'], quotes: ['quote'], contracts: ['contract','approval'],
    orders: ['order','payment','shipment'], fin: ['debt','payment','transaction','order'], debts: ['debt','payment'],
    receivables: ['debt','payment'], tx: ['payment','transaction'], ops: ['stock','order'], prod: ['stock'], po: ['purchase'],
    shp: ['shipment'], mk: ['campaign'], roi: ['campaign','order','lead'], inc: ['incident'], health: ['incident'],
    today: ['hr'], hire: ['hr'], risks: ['risk'], sop: ['sop'], pf: ['feature'], qa: ['qa'], t: ['ticket'],
    sla: ['ticket'], csat: ['ticket'], ap: ['approval'], mine: ['approval'],
    ov: ['order','lead','campaign','stock','purchase','shipment','debt','payment','transaction','approval','hr','ticket','incident','risk','qa','feature','sop','contract'],
  };
  const affected = id => [...events].some(event =>
    (changes[id] || []).includes(event.split('.')[0]) || DATASETS[id]?.events?.some(prefix => event.startsWith(prefix)));
  const origin = id => DATASETS[id]?.source || id;
  const requests = blocks.filter(([id]) => !targeted || (source ? origin(id) === origin(source) : affected(origin(id))));
  const loading = new Map();
  const settled = await Promise.allSettled(requests.map(async ([id, , url]) => {
    if (!loading.has(url)) loading.set(url, api(url, { signal }));
    return project(id, await loading.get(url));
  }));
  const out = targeted ? { ...previous.out } : {};
  const errors = targeted ? { ...previous.errors } : {};
  const updated = { ...previous?.updated };
  const loadedAt = new Date();
  settled.forEach((result, i) => {
    const [id] = requests[i];
    delete errors[id];
    if (result.status === 'fulfilled') {
      out[id] = id === 'ov' ? result.value.map(row => {
        if (!row.unavailable) return { ...row, updatedAt: loadedAt };
        const old = previous?.out?.ov?.find(item => item.id === row.id);
        return old?.updatedAt ? { ...old, unavailable: true } : row;
      }) : result.value;
      updated[id] = loadedAt;
      return;
    }
    const error = result.reason;
    if (error?.status === 401 || error?.code === 'AUTH_EXPIRED') throw error;
    if (error?.status === 403) {
      out[id] = null;
      delete updated[id];
      return;
    }
    errors[id] = error;
    const transient = !error?.status || error.status >= 500 || error.status === 429;
    if (transient && previous?.out?.[id] != null) out[id] = previous.out[id];
    else {
      delete out[id];
      delete updated[id];
    }
  });
  const retained = Object.keys(errors).filter((id) => out[id] != null);
  if (!retained.includes('ov') && out.ov?.some(row => row.unavailable && row.updatedAt)) retained.push('ov');
  const hasUpdates = settled.some((result) => result.status === 'fulfilled');
  return { out, errors, updated, retained, firstErr: Object.values(errors)[0] ?? null, loadedAt: hasUpdates ? loadedAt : previous?.loadedAt ?? null };
}

const options = (values) => values.split(' ');
const categories = (title, type, field, values, extra = {}) => ({
  title, type, field, options: options(values), valueOf: (row) => row[field], ...extra,
});
const ageGroup = (timestamp, now) => {
  if (timestamp == null || timestamp > now) return null;
  const age = now - timestamp;
  return age >= 7 * day ? 'week' : age >= day ? 'days' : 'day';
};
const ageLabels = { day: 'Dưới 24 giờ', days: 'Từ 1 đến dưới 7 ngày', week: 'Từ 7 ngày' };
const aging = (title, field, extra = {}) => categories(title, 'column', field, 'day days week', {
  labels: ageLabels, valueOf: (row, now) => ageGroup(parseDate(row[field]), now), ...extra,
});
const openApproval = (row) => row.status === 'pending';
const debtBuckets = 'current overdue overdue_30 overdue_60 overdue_90 paid cancelled';
const rank = (title, field, unit, format) => ({ title, type: 'bar', field, unit, format, rank: true });

export const CHARTS = {
  audit: categories('Thao tác kiểm toán', 'bar', 'action', 'create update delete approve reject'),
  orderStatus: categories('Đơn hàng theo trạng thái', 'column', 'status', 'draft pending_approval approved confirmed unpaid partial paid shipping delivered done rejected cancelled refunded'),
  shipmentStatus: categories('Tiến độ giao hàng', 'distribution', 'status', 'pending shipping done failed cancelled'),
  stock: rank('Mức thiếu so với ngưỡng cảnh báo', 'shortage', 'đơn vị tồn kho', formatNumber),
  purchaseStatus: categories('Tiến độ đơn mua', 'column', 'status', 'draft pending_approval approved sent received rejected cancelled'),
  arAging: categories('Số dư phải thu theo tuổi nợ', 'bar', 'bucket', 'current overdue overdue_30 overdue_60 overdue_90', { metric: 'remain', unit: 'đồng', format: formatMoney }),
  debtAging: categories('Khoản công nợ theo tuổi nợ', 'column', 'bucket', debtBuckets),
  approvalLevel: categories('Phiếu chờ theo cấp duyệt', 'bar', 'level', 'leader manager director cfo ceo legal board', { include: openApproval }),
  approvalType: categories('Phiếu chờ theo loại chứng từ', 'bar', 'ref_type', 'order purchase_order expense contract leave discount', { include: openApproval }),
  approvalAging: aging('Thời gian chờ duyệt', 'created_at', { include: openApproval }),
  approvalStatus: categories('Tình trạng phê duyệt', 'distribution', 'status', 'pending approved rejected cancelled'),
  quoteStatus: categories('Báo giá theo trạng thái', 'column', 'status', 'draft sent accepted rejected expired'),
  leadStage: categories('Cơ hội theo giai đoạn', 'column', 'stage', 'new mql sql quoted negotiating won lost'),
  campaignRank: rank('Chiến dịch theo số đơn quy đổi', 'orders', 'đơn', formatNumber),
  campaignChannel: categories('Số chiến dịch theo kênh', 'column', 'channel', 'facebook tiktok zalo shopee offline seo'),
  contractStatus: categories('Hợp đồng theo giai đoạn', 'column', 'status', 'draft pending_approval legal_review approved signed rejected terminated'),
  slaAging: aging('Thời gian đã quá SLA', 'sla_due'),
  ticketStatus: categories('Yêu cầu theo trạng thái', 'distribution', 'status', 'open processing resolved closed'),
  reconciliation: categories('Tình trạng đối soát', 'distribution', 'status', 'unmatched matched'),
  attendance: categories('Chấm công đã ghi nhận', 'distribution', 'status', 'present late absent leave'),
  recruitment: categories('Nhu cầu tuyển theo trạng thái', 'column', 'status', 'open closed cancelled'),
  incidentSeverity: categories('Sự cố còn mở theo mức độ', 'bar', 'severity', 'p1 p2 p3 p4', { include: openIncident }),
  riskLevel: categories('Rủi ro còn mở theo mức độ', 'bar', 'risk_level', 'critical high medium low', { include: (row) => set(row.status, 'open', 'mitigating') }),
  testingAge: aging('Tuổi tính năng đang kiểm thử', 'created_at'),
  defectType: categories('Lỗi theo đối tượng kiểm tra', 'bar', 'service_ref_type', 'order product shipment'),
  qaResult: categories('Kết quả kiểm tra', 'distribution', 'result', 'fail pass'),
  sopStatus: categories('Công việc theo trạng thái', 'column', 'status', 'overdue todo doing done', { labels: { ...LABELS, overdue: 'Quá hạn' } }),
  productStage: categories('Lộ trình theo giai đoạn', 'column', 'stage', 'idea spec building testing released'),
};

export const recordKey = (row) => String(row.id ?? row.code ?? row.sku ?? row.employee_code ?? row.title ?? row.name ?? row.position ?? '');

export function chartGroups(chart, rows, now, selection) {
  if (!chart || !rows.length) return [];
  if (chart.rank) {
    const ranked = rows.map((row) => ({ id: recordKey(row), label: row.sku ?? row.name ?? recordKey(row), value: number(row[chart.field]) }))
      .filter((item) => item.id)
      .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
    const top = ranked.slice(0, 8);
    const selected = ranked.find((item) => item.id === selection);
    if (selected && !top.includes(selected)) top[7] = selected;
    return top;
  }
  const groups = new Map(chart.options.map((id) => [id, { id, label: enumLabel(id, chart.labels), value: 0, tone: toneOf(id) }]));
  for (const row of rows) {
    if (chart.include && !chart.include(row)) continue;
    const id = categoryOf(chart, row, now);
    if (!groups.has(id)) groups.set(id, { id, label: id === 'unknown' ? 'Chưa xác định' : 'Khác', value: 0 });
    const group = groups.get(id);
    if (chart.metric === 'remain') {
      const raw = row.remain;
      group.value = group.value != null && (/^\d+$/.test(String(raw)) && (typeof raw === 'string' || Number.isSafeInteger(raw)))
        ? String(BigInt(group.value) + BigInt(raw)) : null;
    } else group.value++;
  }
  return [...groups.values()].filter(item => item.value !== 0);
}

function categoryOf(chart, row, now) {
  const value = chart.valueOf(row, now);
  return !value ? 'unknown' : chart.options.includes(value) ? value : 'other';
}

export function matchesChart(chart, row, id, now) {
  if (chart.include && !chart.include(row)) return false;
  return chart.rank ? recordKey(row) === id : categoryOf(chart, row, now) === id;
}
