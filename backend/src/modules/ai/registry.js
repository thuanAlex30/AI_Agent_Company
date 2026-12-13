'use strict';
// registry.js — SO DANG KY 12 Department AI Agent + Central Orchestrator.
//
// Nguyen tac (master prompt §II.2):
//   - KHONG phai 12 file wrapper goi chung 1 ham KPI. Moi agent co: dinh danh,
//     nhiem vu, phong ban that (departments.code), KPI giam sat, bo tool duoc phep,
//     va kha nang chan doan rieng (diagnose.js dung `signals`/`playbook` cua day).
//   - KHONG tao 12 LLM. Dung chung runtime (`orchestrator.js`) + model tier:
//       'deterministic' -> tinh toan bang SQL/rule (khong ton token)
//       'light'         -> tom tat / phan loai (khi co provider LLM)
//       'advanced'      -> chan doan lien phong ban nhieu buoc
//     Moi agent co the nang tier qua config ma khong sua nghiep vu.
//   - Quyen khong nam trong file nay: quyen thuc thi do `policy.js` +
//     `gateway.js` quyet dinh tu contract RBAC. Registry chi khai bao NHU CAU.

/** 12 phong ban that (khop departments.code va enums.departments). */
const DEPARTMENT_AGENTS = [
  {
    key: 'ceo', dept: 'ceo', name: 'CEO AI', modelTier: 'advanced',
    mission: 'Dieu hanh toan doanh nghiep: muc tieu, uu tien, phoi hop cac khoi, ra quyet dinh cap cong ty.',
    kpis: ['revenue30d', 'ar_overdue', 'sla_breach', 'stock_low', 'approvals_pending', 'tasks_overdue'],
    reads: ['departments.overview.read'],
    canDiagnose: ['revenue_drop', 'cash_gap', 'approval_backlog'],
    handoff: ['sales', 'marketing', 'finance', 'ops', 'supply', 'cskh', 'hr', 'it', 'legal', 'qa', 'product'],
  },
  {
    key: 'sales', dept: 'sales', name: 'Sales AI', modelTier: 'deterministic',
    mission: 'Lead, khach hang, bao gia, hop dong, doanh so: phat hien tac don va co hoi, de xuat xu ly.',
    kpis: ['revenue30d', 'orders30d', 'win_rate', 'retention', 'leads_stale'],
    reads: ['sales.kpi.read', 'orders.read'],
    canDiagnose: ['revenue_drop', 'conversion_drop', 'stale_leads'],
    handoff: ['marketing', 'finance', 'supply', 'cskh'],
  },
  {
    key: 'marketing', dept: 'marketing', name: 'Marketing AI', modelTier: 'deterministic',
    mission: 'Chien dich, ngan sach, hieu qua chuyen doi: chi phi thu duoc bao nhieu lead / don.',
    kpis: ['campaign_cost', 'leads', 'orders_from_campaigns', 'cost_per_order'],
    reads: ['marketing.campaigns.read', 'marketing.reports.read'],
    canDiagnose: ['revenue_drop', 'campaign_inefficiency'],
    handoff: ['sales', 'finance'],
  },
  {
    key: 'cskh', dept: 'cskh', name: 'CSKH AI', modelTier: 'deterministic',
    mission: 'Ticket, SLA, CSAT: phan loai, dieu phoi xu ly, canh bao tre han.',
    kpis: ['tickets_open', 'sla_breach', 'csat_avg', 'fcr'],
    reads: ['cskh.tickets.read', 'cskh.sla.read', 'cskh.csat.read'],
    canDiagnose: ['sla_breach', 'backlog_cause'],
    handoff: ['sales', 'ops', 'it'],
  },
  {
    key: 'ops', dept: 'ops', name: 'Operations AI', modelTier: 'deterministic',
    mission: 'Nang suat, tien do giao hang, quy trinh, nguon luc van hanh.',
    kpis: ['shipments_open', 'sop_overdue', 'stock_low'],
    reads: ['products.read', 'sop.read'],
    canDiagnose: ['shipment_delay', 'workload_imbalance'],
    handoff: ['supply', 'hr', 'cskh'],
  },
  {
    key: 'supply', dept: 'supply', name: 'Supply AI', modelTier: 'deterministic',
    mission: 'Mua hang, nha cung cap, kho, logistics: thieu hang thi phai biet do mua cham hay du bao sai.',
    kpis: ['po_open', 'suppliers', 'stock_low', 'purchase_cycle'],
    reads: ['purchase_orders.read', 'suppliers.read', 'products.read'],
    canDiagnose: ['stock_out_risk', 'procurement_delay'],
    handoff: ['ops', 'finance'],
  },
  {
    key: 'finance', dept: 'finance', name: 'Finance AI', modelTier: 'deterministic',
    mission: 'Dong tien, cong no, ngan sach, chi phi: phan biet no chua den han va no xau.',
    kpis: ['ar_total', 'ar_overdue', 'dso', 'thu', 'chi'],
    reads: ['finance.read'],
    canDiagnose: ['cash_gap', 'receivable_risk'],
    handoff: ['sales', 'ceo'],
  },
  {
    key: 'hr', dept: 'hr', name: 'HR AI', modelTier: 'deterministic',
    mission: 'Nhan su, cham cong, dinh bien, tuyen dung, tai phan bo nguon luc.',
    kpis: ['headcount', 'present_today', 'turnover_30d', 'open_workload'],
    reads: ['hr.read'],
    canDiagnose: ['workload_imbalance', 'attendance_anomaly'],
    handoff: ['ops', 'ceo'],
  },
  {
    key: 'it', dept: 'it', name: 'IT AI', modelTier: 'deterministic',
    mission: 'Ha tang, su co, tai khoan, bao mat: MTTR, P1, tac dong den van hanh.',
    kpis: ['it_open', 'p1_open', 'mttr_min'],
    reads: ['it.incidents.read', 'it.health.read'],
    canDiagnose: ['incident_sla', 'ops_blocked_by_it'],
    handoff: ['ops', 'ceo'],
  },
  {
    key: 'legal', dept: 'legal', name: 'Legal AI', modelTier: 'deterministic',
    mission: 'Hop dong, tuan thu, rui ro phap ly.',
    kpis: ['contracts_pending', 'risks_open'],
    reads: ['audit.read', 'risks.read'],
    canDiagnose: ['contract_stuck', 'risk_exposure'],
    handoff: ['sales', 'ceo'],
  },
  {
    key: 'qa', dept: 'qa', name: 'QA AI', modelTier: 'deterministic',
    mission: 'Chat luong, defect, kiem soat: tim nguon loi lap lai (CAPA).',
    kpis: ['qa_total', 'qa_fail', 'defect_rate', 'qa_repeat'],
    reads: ['qa.checks.read'],
    canDiagnose: ['defect_cluster'],
    handoff: ['ops', 'supply', 'product'],
  },
  {
    key: 'product', dept: 'product', name: 'Product AI', modelTier: 'deterministic',
    mission: 'Tinh nang, san pham, nghien cuu va cai tien: backlog, adoption.',
    kpis: ['features_total', 'features_by_stage'],
    reads: ['product.features.read'],
    canDiagnose: ['feature_stuck'],
    handoff: ['qa', 'sales'],
  },
];

const ORCHESTRATOR = {
  key: 'orchestrator', dept: 'ceo', name: 'Central AI Orchestrator', modelTier: 'advanced',
  mission: 'Quan sat toan doanh nghiep, chan doan nguyen nhan goc, lap ke hoach, giao viec cho cac Department AI, theo doi va xac minh ket qua.',
  kpis: ['plans_open', 'tasks_open', 'tasks_overdue', 'fallback_open', 'actions_denied'],
  reads: ['departments.overview.read', 'executive.dashboard.read'],
  canDiagnose: ['revenue_drop', 'cash_gap', 'stock_out_risk', 'sla_breach', 'workload_imbalance', 'approval_backlog'],
  handoff: DEPARTMENT_AGENTS.map((a) => a.key),
};

const ALL_AGENTS = [ORCHESTRATOR, ...DEPARTMENT_AGENTS];
const BY_KEY = new Map(ALL_AGENTS.map((a) => [a.key, a]));

function getAgent(key) {
  const a = BY_KEY.get(String(key || '').trim());
  if (!a) {
    const { AppError } = require('../../common/errors');
    throw new AppError('NOT_FOUND', `Khong co AI agent "${key}"`, 404);
  }
  return a;
}
function agentForDept(deptCode) {
  const d = String(deptCode || '').toLowerCase();
  return DEPARTMENT_AGENTS.find((a) => a.dept === d) || null;
}
function listAgents() { return ALL_AGENTS.map((a) => ({ ...a })); }

module.exports = {
  ORCHESTRATOR, DEPARTMENT_AGENTS, ALL_AGENTS,
  getAgent, agentForDept, listAgents,
};
