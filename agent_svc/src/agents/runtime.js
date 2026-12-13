// runtime.js — SHARED RUNTIME cho 12 Department AI Agents.
//
// Truoc day moi "skill" chi la `run(conn) => ov.getOverview()[dept]` — khong co
// muc tieu, khong chan doan, khong de xuat hanh dong. Nay moi agent:
//   - co mission + KPI rieng (definitions.js)
//   - doc context cua phong ban minh (tu overview CHUNG, khong query lai 12 lan)
//   - chan doan co bang chung: moi finding phai tro toi so lieu that
//   - de xuat hanh dong qua TOOL co trong allowlist (backend gateway thuc thi)
//   - bao cao ket qua cho Central Orchestrator
//
// KHONG: agent_svc la READ-ONLY. No khong ghi nghiep vu, khong tu chay tool.
// De xuat o day duoc backend gateway kiem tra quyen/han muc truoc khi chay.
'use strict';

/** Tool agent_svc duoc PHEP de xuat (ten phai trung backend tools.js). */
const KNOWN_TOOLS = new Set([
  'task.create', 'task.assign', 'notification.send', 'reminder.send',
  'po.create', 'approval.request', 'qa.record', 'it.incident_update',
  'sop.create', 'sop.update',
]);

/** Tool chi NGUOI duoc lam: agent chi duoc de xuat duoi dang "can nguoi". */
const HUMAN_ONLY = new Set([
  'finance.record_payment', 'finance.create_payable', 'approval.decide',
  'iam.set_role', 'iam.lock_user', 'iam.reset_password', 'data.delete',
]);

const SEV_RANK = { unknown: 0, info: 1, low: 2, medium: 3, high: 4, critical: 5 };

/**
 * Chuan hoa 1 chi so: khong biet (null/undefined) PHAI la null, khong duoc la 0.
 * Truoc day `?? 0` bien "khong co du lieu" thanh "bang khong" => ket luan sai.
 */
function metric(v, { source = null } = {}) {
  if (v === null || v === undefined || v === '') return { value: null, known: false, source };
  const n = Number(v);
  if (!Number.isFinite(n)) return { value: null, known: false, source };
  return { value: n, known: true, source };
}

function finding({ code, severity = 'medium', message, evidence = null, dept = null }) {
  return { code, severity: SEV_RANK[severity] == null ? 'medium' : severity, message: String(message).slice(0, 500), evidence, dept };
}

/**
 * De xuat hanh dong. FAIL-CLOSED:
 *  - tool ngoai allowlist cua agent => bo, ghi reason.
 *  - tool human-only => bat buoc requires_human, khong duoc chay tu dong.
 */
function action(def, { tool, args = {}, why = '', level = 1 }) {
  const allowed = new Set(def.tools || []);
  if (!KNOWN_TOOLS.has(tool) && !HUMAN_ONLY.has(tool)) {
    return { dropped: true, tool, reason: 'tool khong co trong registry thuc thi' };
  }
  if (!allowed.has(tool) && !HUMAN_ONLY.has(tool)) {
    return { dropped: true, tool, reason: `agent ${def.key} khong duoc dung tool ${tool}` };
  }
  const requires_human = HUMAN_ONLY.has(tool);
  return {
    tool, args, why: String(why).slice(0, 300),
    level: requires_human ? 3 : Math.min(Math.max(Number(level) || 1, 1), 2),
    requires_human,
    // Agent KHONG tu chay: backend gateway thuc thi voi danh tinh da xac thuc.
    execute: false,
  };
}

/**
 * Chay 1 agent tren context da co san (overview dung chung).
 * @returns {{ key, dept, mission, status, findings, actions, kpis, data_gaps }}
 */
async function runAgent(def, ctx) {
  const findings = [];
  const actions = [];
  const dataGaps = [];
  const kpis = {};

  const push = (f) => { if (f) findings.push(f); };
  const propose = (a) => {
    const r = action(def, a);
    if (r && r.dropped) dataGaps.push({ kind: 'action_dropped', tool: r.tool, reason: r.reason });
    else if (r) actions.push(r);
  };
  const gap = (name, reason) => dataGaps.push({ kind: 'missing_data', metric: name, reason });

  await def.diagnose({ ...ctx, push, propose, gap, kpis, metric, finding });

  const worst = findings.reduce((w, f) => (SEV_RANK[f.severity] > SEV_RANK[w] ? f.severity : w), 'info');
  const status = findings.length === 0
    ? (dataGaps.length ? 'unknown' : 'ok')
    : (worst === 'critical' || worst === 'high' ? 'critical' : (worst === 'medium' ? 'attention' : 'ok'));

  return {
    key: def.key, dept: def.dept, mission: def.mission,
    status,
    findings,
    actions,
    kpis,
    data_gaps: dataGaps,
    // Bao cho Central AI: agent nay co gi can dieu phoi tiep
    handoff: def.handoff || [],
    generated_at: new Date().toISOString(),
  };
}

module.exports = { runAgent, metric, finding, action, KNOWN_TOOLS, HUMAN_ONLY, SEV_RANK };
