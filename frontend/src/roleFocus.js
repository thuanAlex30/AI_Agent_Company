'use strict';
// Anh xa role -> trong tam dashboard. Tach rieng de test duoc (khong phu thuoc DOM/API).
// Moi role co bo nhiem vu chinh rieng thay vi cung mot dashboard giong nhau.

// Nhom module nghiep vu ma role quan tam nhat (dung de sap thu tu + nhan).
export const ROLE_FOCUS = {
  owner: { label: 'Quản trị hệ thống', keys: ['iam', 'security', 'audit', 'business'] },
  ceo: { label: 'Điều hành doanh nghiệp', keys: ['revenue', 'profit', 'kpi', 'departments'] },
  coo: { label: 'Vận hành', keys: ['fulfillment', 'inventory', 'procurement', 'departments'] },
  cfo: { label: 'Tài chính', keys: ['cashflow', 'receivables', 'payables', 'budget'] },
  director: { label: 'Khối phụ trách', keys: ['departments', 'kpi', 'headcount'] },
  manager: { label: 'Phòng ban', keys: ['departments', 'tasks', 'kpi'] },
  leader: { label: 'Nhóm', keys: ['tasks', 'kpi'] },
  sales: { label: 'Kinh doanh', keys: ['pipeline', 'leads', 'customers', 'orders'] },
  marketing: { label: 'Marketing', keys: ['campaigns', 'leads', 'roi'] },
  cskh: { label: 'Chăm sóc khách hàng', keys: ['tickets', 'sla', 'csat'] },
  warehouse: { label: 'Kho', keys: ['inventory', 'inbound', 'outbound', 'stock_moves'] },
  accountant: { label: 'Kế toán', keys: ['payments', 'reconciliation', 'debts'] },
  hr: { label: 'Nhân sự', keys: ['employees', 'attendance', 'recruitment', 'training'] },
  it: { label: 'Công nghệ', keys: ['incidents', 'assets', 'services'] },
  legal: { label: 'Pháp chế', keys: ['contracts', 'legal_docs', 'compliance'] },
  qa: { label: 'Chất lượng', keys: ['qa_checks', 'sop'] },
  product: { label: 'Sản phẩm', keys: ['features', 'roadmap'] },
  staff: { label: 'Công việc của tôi', keys: ['tasks', 'attendance', 'profile'] },
};

export function focusForRole(role) {
  return ROLE_FOCUS[role] || { label: 'Tổng quan', keys: [] };
}
