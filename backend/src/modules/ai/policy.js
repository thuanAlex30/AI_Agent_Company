'use strict';
// policy.js — DECISION POLICY ENGINE: quyet dinh AI duoc TU LAM gi, duoi danh
// tinh nao, trong han muc nao. Day la "noi duy nhat" quyet dinh quyen thuc thi.
//
// Nguyen tac (§IV, §V, §X):
//   - Model/agent KHONG BAO GIO tu dat quyen. Agent chi xin tool + tham so;
//     policy doc CONTRACT RBAC (roles-permissions.json) + HAN MUC (duoi day,
//     cau hinh bang env) + pham vi phong ban (scope.js) de quyet dinh.
//   - Khong tin actor/role/permission tu prompt hay tu body client.
//   - FAIL-CLOSED: thieu thong tin => tu choi (hoac can nguoi), khong doan.
//
// 3 muc tu chu (§V):
//   Level 1 AUTONOMOUS  : doc/phan tich/tong hop/tao task/nhac viec/canh bao...
//                         hanh dong dao nguoc duoc, rui ro thap.
//   Level 2 BOUNDED     : ghi nghiep vu trong pham vi + han muc + khong vi pham
//                         phan tach nhiem vu.
//   Level 3 RESTRICTED  : tien/ngan hang, hop dong phap ly, doi quyen owner/ceo,
//                         xoa du lieu quan trong, han muc lon => phai NGUOI.

const MAX_LEVEL2_AMOUNT = Number(process.env.AI_MAX_AUTONOMOUS_AMOUNT || 10000000); // 10tr VND
const LEVEL3_MIN_AMOUNT = Number(process.env.AI_RESTRICTED_MIN_AMOUNT || 200000000); // 200tr VND

/**
 * Nhung thu KHONG BAO GIO tu dong (§V Level 3) du quyen cua agent la gi.
 * Key = tool name. Khong co ngoai le qua env: muon lam duoc thi phai doi code
 * (co review), khong the "bat" bang cau hinh.
 */
const NEVER_AUTONOMOUS = new Set([
  'finance.record_payment',
  'finance.create_payable',
  'approval.decide',      // tu duyet chinh de xuat cua minh
  'iam.set_role',
  'iam.lock_user',
  'iam.reset_password',
  'data.delete',
]);

/** Tool chi doc => luon Level 1 (neu qua duoc RBAC/scope). */
const READ_ONLY_PREFIX = /^(read|kpi|.*\.read|.*\.list|overview\.|brief\.)/;

/**
 * Mo ta nang luc tung tool: hanh dong gi + muc tu chu toi da + permission RBAC
 * phai co (neu co) + co bat buoc task khong.
 * `mutates`: tool co ghi du lieu nghiep vu.
 * `maxLevel`: muc tu chu TOI DA (co the bi ha xuong boi dieu kien runtime).
 */
const TOOLS = {
  // ---- doc du lieu ----
  'overview.read': { mutates: false, maxLevel: 1 },
  'agent.status': { mutates: false, maxLevel: 1 },
  'task.list': { mutates: false, maxLevel: 1 },
  'event.list': { mutates: false, maxLevel: 1 },
  // Xac minh don hang tu DB (kho/van don/cong no/ticket) — chi doc, trong scope.
  'order.check_fulfillment': { mutates: false, maxLevel: 1 },
  // V17.5: xac minh quyet dinh phe duyet tu approvals/audit — chi doc, trong scope.
  'approval.verify_decision': { mutates: false, maxLevel: 1 },

  // ---- dieu phoi / tao viec (Level 1: dao nguoc duoc) ----
  'task.create': { mutates: true, maxLevel: 1 },
  'task.assign': { mutates: true, maxLevel: 1 },
  'task.progress': { mutates: true, maxLevel: 1 },
  'notification.send': { mutates: true, maxLevel: 1, permission: 'approvals.request' },
  'reminder.send': { mutates: true, maxLevel: 2, permission: 'debts.write' },

  // ---- ghi nghiep vu trong han muc (Level 2) ----
  'po.create': { mutates: true, maxLevel: 2, permission: 'po.write', amountField: 'amount' },
  'approval.request': { mutates: true, maxLevel: 2, permission: 'approvals.request' },
  'qa.record': { mutates: true, maxLevel: 2, permission: 'qa.write' },
  'it.incident_update': { mutates: true, maxLevel: 2, permission: 'it.write' },
  'sop.create': { mutates: true, maxLevel: 2, permission: 'sop.write' },
  'sop.update': { mutates: true, maxLevel: 2, permission: 'sop.write' },

  // ---- Level 3: luon can nguoi ----
  'finance.record_payment': { mutates: true, maxLevel: 3, permission: 'payments.write', amountField: 'amount' },
  'finance.create_payable': { mutates: true, maxLevel: 3, permission: 'debts.write', amountField: 'amount' },
  'approval.decide': { mutates: true, maxLevel: 3, permission: 'approvals.decide' },
  'iam.set_role': { mutates: true, maxLevel: 3, permission: 'users.write' },
  'iam.lock_user': { mutates: true, maxLevel: 3, permission: 'users.write' },
  'iam.reset_password': { mutates: true, maxLevel: 3, permission: 'users.write' },
  'data.delete': { mutates: true, maxLevel: 3 },
};

function getToolSpec(name) {
  const key = String(name || '').trim();
  const spec = Object.hasOwn(TOOLS, key) && TOOLS[key];
  if (!spec) {
    const { AppError } = require('../../common/errors');
    // Tool khong co trong registry => KHONG duoc phep (fail-closed).
    throw new AppError('FORBIDDEN', `Tool "${name}" khong co trong registry thuc thi AI`, 403);
  }
  return spec;
}

/** Role co permission do trong contract RBAC khong (khong tin client). */
function roleHas(role, perm) {
  if (!perm) return true;
  const fs = require('fs');
  const path = require('path');
  const rp = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docs/contract/roles-permissions.json'), 'utf8'));
  const allowed = (rp.matrix || {})[perm] || [];
  return allowed.includes('*') || allowed.includes(role);
}

/**
 * QUYET DINH CHINH.
 * @param {object} p
 * @param {string} p.agentKey        agent thuc thi (tu registry, khong tu prompt)
 * @param {string} p.tool
 * @param {object} p.actor          { id, role, dept_code, username } nguoi dung that
 * @param {object} [p.args]         tham so tool (amount, task_id...)
 * @param {object} [p.context]      { task, agentDept, selfRequested }
 * @returns {{allow:boolean, level:number, reason:string, requiresHuman:boolean, permission:string|null}}
 */
function decide({ agentKey, tool, actor, args = {}, context = {} }) {
  const name = String(tool || '');
  let spec;
  try { spec = getToolSpec(name); }
  catch (e) { return { allow: false, level: 1, reason: e.message, requiresHuman: false, permission: null }; }

  if (!actor || !actor.role) {
    return { allow: false, level: 1, reason: 'Khong xac dinh duoc danh tinh thuc thi', requiresHuman: true, permission: spec.permission || null };
  }
  // 1. RBAC: quyen cua NGUOI uy quyen phai phu tool.
  if (spec.permission && !roleHas(actor.role, spec.permission)) {
    return { allow: false, level: 1, reason: `Vai ${actor.role} khong co quyen ${spec.permission}`, requiresHuman: false, permission: spec.permission };
  }
  // 2. Level 3 tuyet doi: khong tu lam, luon giao nguoi.
  if (spec.maxLevel >= 3 || NEVER_AUTONOMOUS.has(name)) {
    return {
      allow: false, level: 3, requiresHuman: true, permission: spec.permission || null,
      reason: 'Hanh dong muc do 3 (tai chinh/phap ly/quyen han) — bat buoc nguoi co tham quyen quyet dinh',
    };
  }
  // 3. Khong ai duoc tu duyet chinh de xuat cua minh (separation of duties).
  //    AI-01: `selfRequested` do BACKEND tinh (gateway.resolveProvenance), khong
  //    phai client. FAIL-CLOSED: gia tri khong phai boolean false ro rang cung bi
  //    coi la "co the tu duyet" => chan. Khong tin `!context.selfRequested`.
  if (/^approval|^finance/.test(name) && context.selfRequested !== false) {
    const known = context.selfRequested === true;
    return {
      allow: false, level: 3, requiresHuman: true, permission: spec.permission || null,
      reason: known
        ? 'Khong duoc tu duyet de xuat cua chinh minh'
        : 'Chua xac dinh duoc provenance cua de xuat => khong cho tu duyet',
    };
  }
  // 4. Han muc tien: vuot nguong Level 2 => can nguoi; tren nguong Level 3 => chan han.
  const amount = spec.amountField ? Number(args[spec.amountField] || 0) : 0;
  if (spec.amountField && Number.isFinite(amount) && amount > 0) {
    if (amount >= LEVEL3_MIN_AMOUNT) {
      return { allow: false, level: 3, requiresHuman: true, permission: spec.permission || null, reason: `So tien ${amount} >= han muc tu dong toi da` };
    }
    if (amount > MAX_LEVEL2_AMOUNT) {
      return { allow: false, level: 2, requiresHuman: true, permission: spec.permission || null, reason: `So tien ${amount} vuot han muc tu dong ${MAX_LEVEL2_AMOUNT}` };
    }
  }
  // 5. Pham vi phong ban: agent chi hanh dong trong phong ban cua no (tru
  //    orchestrator, duoc phoi hop nhung van chiu RBAC cua nguoi uy quyen).
  if (context.agentDept && context.targetDept && agentKey !== 'orchestrator'
      && String(context.agentDept) !== String(context.targetDept)) {
    return { allow: false, level: 1, reason: `Agent ${agentKey} (${context.agentDept}) khong duoc hanh dong ngoai phong ban (${context.targetDept})`, requiresHuman: false, permission: spec.permission || null };
  }
  const level = spec.mutates ? Math.min(2, spec.maxLevel) : 1;
  return { allow: true, level, requiresHuman: false, permission: spec.permission || null, reason: `Duoc phep: level ${level} (${spec.mutates ? 'ghi nghiep vu' : 'chi doc/dieu phoi'})` };
}

module.exports = { decide, getToolSpec, roleHas, TOOLS, NEVER_AUTONOMOUS, MAX_LEVEL2_AMOUNT, LEVEL3_MIN_AMOUNT, READ_ONLY_PREFIX };
