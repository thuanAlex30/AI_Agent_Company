// Các màn hình ưu tiên theo vai. Quyền truy cập đến từ hợp đồng phiên đăng nhập.
export const ROLE_FOCUS = {
  owner: {
    label: 'Quản trị hệ thống', title: 'Quản trị hệ thống', keys: ['iam', 'security', 'audit', 'business'],
    layout: 'desk', panels: ['fin', 'ap', 'audit', 'inc', 'ov'], charts: { audit: 'audit', ap: 'approvalType', inc: 'incidentSeverity' },
    summary: 'Kiểm tra thay đổi và những quyết định đang chờ xử lý.',
  },
  ceo: {
    label: 'Điều hành doanh nghiệp', title: 'Tổng giám đốc', keys: ['revenue', 'kpi', 'departments'],
    layout: 'overview', panels: ['sales', 'fin', 'orders', 'ap', 'ov'],
    charts: { orders: 'orderStatus', ap: 'approvalType' },
    summary: 'Theo dõi doanh thu đã duyệt, công nợ và các quyết định điều hành.',
  },
  coo: {
    label: 'Vận hành', title: 'Giám đốc vận hành', keys: ['fulfillment', 'inventory', 'procurement'],
    layout: 'desk', panels: ['shp', 'ops', 'po', 'sales', 'ov'],
    charts: { shp: 'shipmentStatus', ops: 'stock', po: 'purchaseStatus' },
    summary: 'Ưu tiên giao hàng gặp sự cố, đơn mua trễ và tồn kho cần bổ sung.',
  },
  cfo: {
    label: 'Tài chính', title: 'Giám đốc tài chính', keys: ['cashflow', 'receivables', 'payables'],
    layout: 'analysis', panels: ['fin', 'receivables', 'ap'],
    charts: { receivables: 'arAging', ap: 'approvalType' },
    summary: 'Đánh giá dòng tiền đã ghi nhận và tuổi nợ các khoản phải thu.',
  },
  director: {
    label: 'Khối phụ trách', title: 'Giám đốc khối', keys: ['departments', 'kpi', 'headcount'],
    layout: 'overview', panels: ['ap', 'ov', 'risks'],
    charts: { ap: 'approvalLevel', risks: 'riskLevel' },
    summary: 'Xác định hồ sơ chờ quyết định theo cấp duyệt và rà soát rủi ro của khối.',
  },
  manager: {
    label: 'Phòng ban', title: 'Quản lý phòng ban', keys: ['departments', 'tasks', 'kpi'],
    layout: 'desk', panels: ['ap', 'today', 'sop', 'ov'],
    charts: { ap: 'approvalAging', today: 'attendance', sop: 'sopStatus' },
    summary: 'Xử lý chứng từ tồn lâu trong phòng và theo dõi công việc quá hạn.',
  },
  leader: {
    label: 'Nhóm', title: 'Trưởng nhóm', keys: ['tasks', 'kpi'],
    layout: 'queue', panels: ['sla', 'ap', 'csat', 'sop'],
    charts: { sla: 'slaAging', ap: 'approvalStatus', sop: 'sopStatus' },
    summary: 'Xử lý yêu cầu quá hạn và các việc đang chờ trong phạm vi của nhóm.',
  },
  sales: {
    label: 'Kinh doanh', title: 'Kinh doanh', keys: ['pipeline', 'leads', 'customers', 'orders'],
    layout: 'analysis', panels: ['sales', 'leads', 'quotes', 'orders', 'contracts'],
    charts: { orders: 'orderStatus', quotes: 'quoteStatus', leads: 'leadStage', contracts: 'contractStatus' },
    summary: 'Theo dõi báo giá cần phản hồi và cơ hội đang tiến tới hợp đồng.',
  },
  marketing: {
    label: 'Marketing', title: 'Marketing', keys: ['campaigns', 'leads', 'roi'],
    layout: 'analysis', panels: ['roi', 'mk', 'leads'],
    charts: { roi: 'campaignRank', mk: 'campaignChannel', leads: 'leadStage' },
    summary: 'So sánh kết quả theo chiến dịch và theo dõi khách tiềm năng mới.',
  },
  cskh: {
    label: 'Chăm sóc khách hàng', title: 'Chăm sóc khách hàng', keys: ['tickets', 'sla', 'csat'],
    layout: 'queue', panels: ['sla', 'csat', 't'],
    charts: { sla: 'slaAging', t: 'ticketStatus' },
    summary: 'Ưu tiên ticket quá hạn, sau đó rà soát tình trạng tiếp nhận và đánh giá.',
  },
  warehouse: {
    label: 'Kho', title: 'Kho vận', keys: ['inventory', 'inbound', 'outbound'],
    layout: 'desk', panels: ['ops', 'po', 'shp', 'prod'],
    charts: { ops: 'stock', po: 'purchaseStatus', shp: 'shipmentStatus' },
    summary: 'Xác định mã hàng cần bổ sung và đối chiếu các lô nhập, xuất đang mở.',
  },
  accountant: {
    label: 'Kế toán', title: 'Kế toán', keys: ['payments', 'reconciliation', 'debts'],
    layout: 'queue', panels: ['tx', 'debts', 'fin', 'ap'],
    charts: { tx: 'reconciliation', debts: 'debtAging', ap: 'approvalStatus' },
    summary: 'Ưu tiên giao dịch chưa đối soát, sau đó rà soát công nợ đến hạn.',
  },
  hr: {
    label: 'Nhân sự', title: 'Nhân sự', keys: ['employees', 'attendance', 'recruitment'],
    layout: 'desk', panels: ['today', 'hire', 'ap'],
    charts: { today: 'attendance', hire: 'recruitment', ap: 'approvalType' },
    summary: 'Rà soát bất thường chấm công hôm nay và các vị trí đang tuyển.',
  },
  it: {
    label: 'Công nghệ', title: 'Công nghệ', keys: ['incidents', 'assets', 'services'],
    layout: 'analysis', panels: ['inc', 'health'],
    charts: { inc: 'incidentSeverity' },
    summary: 'Khoanh vùng sự cố đang mở theo mức độ và theo dõi thời gian xử lý.',
  },
  legal: {
    label: 'Pháp chế', title: 'Pháp chế', keys: ['contracts', 'legal_docs', 'compliance'],
    layout: 'desk', panels: ['risks', 'contracts', 'audit'],
    charts: { risks: 'riskLevel', contracts: 'contractStatus', audit: 'audit' },
    summary: 'Theo dõi rủi ro nghiêm trọng, hồ sơ cần rà soát và lịch sử thay đổi.',
  },
  qa: {
    label: 'Chất lượng', title: 'Chất lượng', keys: ['qa_checks', 'sop'],
    layout: 'analysis', panels: ['qa', 'sop', 'pf'],
    charts: { qa: 'qaResult', sop: 'sopStatus', pf: 'productStage' },
    summary: 'Khoanh vùng các lần kiểm tra không đạt và quy trình quá hạn.',
  },
  product: {
    label: 'Sản phẩm', title: 'Sản phẩm', keys: ['features', 'roadmap'],
    layout: 'board', panels: ['pf', 'qa'],
    charts: { pf: 'productStage', qa: 'qaResult' },
    summary: 'Theo dõi tính năng theo giai đoạn, ưu tiên những mục đang kiểm thử.',
  },
  staff: {
    label: 'Công việc của tôi', title: 'Nhân viên', keys: ['my_approvals'],
    layout: 'personal', panels: ['mine'], charts: { mine: 'approvalStatus' },
    summary: 'Kiểm tra trạng thái các đề xuất bạn đã gửi.',
  },
};

export function focusForRole(role) {
  return Object.hasOwn(ROLE_FOCUS, role) ? ROLE_FOCUS[role] : { label: 'Tổng quan', keys: [], panels: [], charts: {} };
}
