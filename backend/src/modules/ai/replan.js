'use strict';
// replan.js — AUTONOMOUS REPLANNING (V15 phase E).
//
// Mot he thong tu chu phai biet DOI KE HOACH khi thuc te khac du doan.
//
// Nguyen tac an toan (§7.2):
//   - Khong sua ke hoach DA DUYET ma khong co quyen: ke hoach moi la ban ghi
//     MOI (ai_plans + revision), ke hoach cu duoc danh dau, khong ghi de.
//   - Khong tu doi ngan sach, khong tu mo rong pham vi thuc thi.
//   - Khong vong lap vo han: moi plan chi duoc replan toi da N lan (dem theo
//     chuoi parent_plan_id), va KHONG lap lai phuong an da that bai neu dieu
//     kien khong doi.
//   - Moi lan replan GHI LY DO (ai_plan_revisions: trigger, cause_class).
//   - Vuot gioi han => escalate cho nguoi, khong tu tang muc tu chu.

const db = require('../../common/db');
const logger = require('../../common/logger');

const MAX_REPLANS = Number(process.env.AI_MAX_REPLANS || 2);

/** Cac kich hoat replanning (§7.1) suy ra tu du lieu that. */
const TRIGGERS = Object.freeze([
  'task_failure', 'deadline_missed', 'kpi_deviation', 'budget_threshold',
  'new_business_event', 'risk_escalation', 'resource_unavailable',
  'dependency_failure', 'unexpected_outcome',
]);

/**
 * Phan loai nguyen nhan that bai:
 *   system   - loi ha tang/tool/lease (co the retry, khong doi chien luoc)
 *   data     - thieu du lieu / du lieu mau thuan (can thu thap them)
 *   business - nghiep vu that bai (giai phap sai, can doi phuong an)
 */
function classifyFailure({ task = null, error = null, fallback = null, verification = null } = {}) {
  const msg = String(error || task?.last_error || fallback?.reason || '').toLowerCase();
  if (/circuit|timeout|lease|ket noi|connect|econn|deadlock|40p01|40001|he thong|system/.test(msg)) return 'system';
  if (/khong doc duoc|thieu|missing|null|mau thuan|conflict|du lieu|khong xac minh|unverified|evidence/.test(msg)) return 'data';
  if (verification && verification.verified === false) return 'data';
  return 'business';
}

/**
 * Dem so lan plan nay da duoc replan: di NGUOC len chuoi CHA (parent_plan_id).
 * Ban cu di xuong con nen plan la (vua sinh ra) luon dem duoc 1 => gioi han
 * MAX_REPLANS khong bao gio co tac dung.
 */
async function replanCount(conn, planId) {
  const c = conn || db;
  const r = await c.get(
    `WITH RECURSIVE chain(id, parent_plan_id) AS (
       SELECT id, parent_plan_id FROM ai_plans WHERE id=?
       UNION ALL
       SELECT p.id, p.parent_plan_id FROM ai_plans p JOIN chain ch ON p.id = ch.parent_plan_id
     ) SELECT COUNT(*) c FROM chain`, [planId]
  );
  return Math.max(0, Number(r?.c || 1) - 1);
}

/** Doc trang thai that cua plan: task mo / that bai / fallback mo. */
async function planHealth(conn, planId) {
  const c = conn || db;
  const t = await c.get(
    `SELECT COUNT(*) total,
            SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done,
            SUM(CASE WHEN status IN ('failed','escalated','interrupted') THEN 1 ELSE 0 END) bad,
            SUM(CASE WHEN status NOT IN ('completed','cancelled','failed','escalated','interrupted') THEN 1 ELSE 0 END) open,
            SUM(CASE WHEN sla_due_at IS NOT NULL AND sla_due_at < ? AND status NOT IN ('completed','cancelled') THEN 1 ELSE 0 END) overdue
       FROM ai_tasks WHERE plan_id=?`, [new Date().toISOString(), planId]
  );
  const fb = await c.get(
    `SELECT COUNT(*) c FROM ai_fallback f JOIN ai_tasks t ON t.id=f.task_id WHERE t.plan_id=? AND f.status='open'`, [planId]
  );
  return {
    total: Number(t?.total || 0), done: Number(t?.done || 0), bad: Number(t?.bad || 0),
    open: Number(t?.open || 0), overdue: Number(t?.overdue || 0), fallback_open: Number(fb?.c || 0),
  };
}

/** Trigger nao dang kich hoat cho plan nay (du lieu that, khong doan). */
async function detectTriggers(conn, plan) {
  const c = conn || db;
  const h = await planHealth(c, plan.id);
  const out = [];
  if (h.bad > 0) out.push({ trigger: 'task_failure', detail: `${h.bad} task that bai/bi gian doan` });
  if (h.overdue > 0) out.push({ trigger: 'deadline_missed', detail: `${h.overdue} task qua SLA` });
  if (h.open === 0 && h.total > 0 && h.done === 0) out.push({ trigger: 'unexpected_outcome', detail: 'khong task nao hoan thanh' });
  if (h.fallback_open > 0) out.push({ trigger: 'resource_unavailable', detail: `${h.fallback_open} muc can nguoi tiep quan` });
  // KPI deviation: doanh thu that giam so voi cua so truoc (cung nguon voi diagnose).
  // Scope theo phong ban cua plan: khong lay KPI toan doanh nghiep de ket luan plan
  // cua 1 phong ban that bai.
  try {
    const sc = plan.dept_code ? { all: false, depts: [String(plan.dept_code)] } : { all: true, depts: [] };
    const rev = await require('./diagnose').revenueSplit(c, sc);
    const cur = rev?.current?.revenue, prev = rev?.previous?.revenue;
    if (prev != null && cur != null && prev > 0 && cur < prev * 0.9) {
      out.push({ trigger: 'kpi_deviation', detail: `doanh thu 30d ${cur} < 90% ky truoc ${prev} (pham vi ${rev.scope})` });
    } else if (rev?.unavailable) {
      out.push({ trigger: 'kpi_deviation', detail: `khong co du lieu doanh thu cho pham vi plan: ${rev.reason}` });
    }
  } catch { /* thieu du lieu => khong bia trigger */ }
  // Ngan sach: chi khi plan co budget_limit that.
  if (plan.budget_limit != null) {
    const spent = await c.get(
      `SELECT COALESCE(SUM(amount),0) s FROM purchase_orders po
        WHERE po.created_at >= (SELECT created_at FROM ai_plans WHERE id=?)`, [plan.id]
    );
    if (Number(spent?.s || 0) > Number(plan.budget_limit)) out.push({ trigger: 'budget_threshold', detail: `chi ${spent.s} > han muc ${plan.budget_limit}` });
  }
  return out;
}

/**
 * Replan 1 plan: tao plan MOI (revision+1) tu du lieu moi, giu lien ket.
 *
 * @param {object} conn
 * @param {number} planId
 * @param {object} opts { trigger, causeClass, reason, actor }
 * @returns {Promise<object>} { plan, revision, cause_class, escalated? }
 */
async function replan(conn, planId, opts = {}) {
  if (!conn || conn === db) return db.tx((c) => replan(c, planId, opts));
  const c = conn;
  // The worker and sweep can both see a failed plan before either creates a
  // revision. Serialize only this parent and check again under its lock.
  const plan = await c.get('SELECT * FROM ai_plans WHERE id=? FOR NO KEY UPDATE', [planId]);
  if (!plan) {
    const { AppError } = require('../../common/errors');
    throw new AppError('NOT_FOUND', 'Khong tim thay plan', 404);
  }

  const child = await c.get('SELECT * FROM ai_plans WHERE replanned_from=? ORDER BY id LIMIT 1', [planId]);
  if (child) return { plan: child, from: plan.code, revision: child.revision, deduped: true };
  if (['completed', 'cancelled'].includes(plan.status)) {
    const { AppError } = require('../../common/errors');
    throw new AppError('CONFLICT', 'Plan da dong, khong the lap lai', 409);
  }
  const count = await replanCount(c, planId);
  const triggers = await detectTriggers(c, plan);
  const trigger = opts.trigger || triggers[0]?.trigger || 'unexpected_outcome';
  const causeClass = opts.causeClass || classifyFailure({
    error: (await c.get("SELECT last_error FROM ai_tasks WHERE plan_id=? AND last_error IS NOT NULL ORDER BY id DESC LIMIT 1", [planId]))?.last_error,
  });

  if (count >= MAX_REPLANS) {
    const prior = await c.get('SELECT id FROM ai_plan_revisions WHERE plan_id=? AND new_plan_id IS NULL LIMIT 1', [planId]);
    if (prior) return { plan_id: planId, escalated: true, count, deduped: true };
    // Het luot: escalate cho nguoi, KHONG lap vo han, KHONG tang muc tu chu.
    await c.run(
      "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(NULL,?,?,?,'open',?)",
      [plan.created_by_agent || 'orchestrator',
        `Plan ${plan.code} da replan ${count} lan (toi da ${MAX_REPLANS}) - can nguoi quyet dinh`,
        'high', JSON.stringify({ plan: plan.code, trigger, cause_class: causeClass, reason: opts.reason || null }).slice(0, 2000)]
    );
    await c.run("UPDATE ai_plans SET status='needs_human', updated_at=? WHERE id=? AND status IN ('running','failed','proposed')", [new Date().toISOString(), planId]);
    await c.run(
      'INSERT INTO ai_plan_revisions(plan_id,new_plan_id,revision,trigger,cause_class,reason) VALUES(?,?,?,?,?,?)',
      [planId, null, Number(plan.revision || 1), trigger, causeClass, String(opts.reason || 'vuot gioi han replan').slice(0, 500)]
    );
    return { plan_id: planId, escalated: true, count, trigger, cause_class: causeClass };
  }

  // Ke hoach moi: KHONG sua ke hoach cu. Trang thai 'proposed' de nguoi/AI
  // tiep tuc theo policy (khong tu chay level cao).
  const code = `PLAN-${new Date().getUTCFullYear()}${String(new Date().getUTCMonth() + 1).padStart(2, '0')}${String(new Date().getUTCDate()).padStart(2, '0')}-R${count + 1}-${require('crypto').randomBytes(2).toString('hex').toUpperCase()}`;
  const newDiag = {
    ...(typeof plan.diagnosis === 'string' ? safeJson(plan.diagnosis) : (plan.diagnosis || {})),
    replan: { trigger, cause_class: causeClass, reason: opts.reason || null, from: plan.code, at: new Date().toISOString() },
  };
  await c.run(
    `INSERT INTO ai_plans(code,objective_id,decision_id,parent_plan_id,revision,horizon,objective,dept_code,diagnosis,decision,autonomy_level,status,created_by_agent,replanned_from,replan_reason,budget_limit)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [code, plan.objective_id, plan.decision_id, plan.id, Number(plan.revision || 1) + 1, plan.horizon,
      String(plan.objective || '').slice(0, 1000), plan.dept_code, JSON.stringify(newDiag).slice(0, 20000),
      typeof plan.decision === 'string' ? plan.decision : JSON.stringify(plan.decision || {}),
      Math.min(Number(plan.autonomy_level || 1), 2), 'proposed', plan.created_by_agent,
      plan.id, String(opts.reason || trigger).slice(0, 500), plan.budget_limit]
  );
  const newPlan = await c.get('SELECT * FROM ai_plans WHERE code=?', [code]);
  await c.run(
    'INSERT INTO ai_plan_revisions(plan_id,new_plan_id,revision,trigger,cause_class,reason) VALUES(?,?,?,?,?,?)',
    [planId, newPlan.id, Number(plan.revision || 1) + 1, trigger, causeClass, String(opts.reason || trigger).slice(0, 500)]
  );
  // Ghi hoc: replan co hieu qua hay khong se duoc danh gia khi plan moi dong.
  await c.run(
    'INSERT INTO ai_learnings(plan_id,outcome,predicted,actual,notes,agent_key,dept_code,outcome_kind) VALUES(?,?,?,?,?,?,?,?)',
    [planId, 'partial', JSON.stringify({ trigger, cause_class: causeClass }).slice(0, 2000),
      JSON.stringify({ new_plan: newPlan.code }).slice(0, 2000), `Replan ${plan.code} -> ${newPlan.code}`,
      plan.created_by_agent, plan.dept_code, 'replan']
  );
  logger.info('replan created', { from: plan.code, to: newPlan.code, trigger, cause: causeClass });
  return { plan: newPlan, from: plan.code, revision: newPlan.revision, trigger, cause_class: causeClass };
}

function safeJson(v) { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return {}; } }

/** Quet cac plan dang chay va replan neu co trigger that. */
async function sweep({ limit = 20 } = {}) {
  // Chi plan dang chay (da dong thi khong replan nua).
  const plans = await db.query(
    "SELECT * FROM ai_plans WHERE status='running' ORDER BY id DESC LIMIT ?", [Math.min(limit, 50)]
  );
  const out = [];
  const skipped = [];
  for (const p of plans) {
    // Da co ban sua => khong tao them (idempotent, tranh 2 replan cho cung 1 plan).
    const child = await db.get('SELECT id FROM ai_plans WHERE parent_plan_id=? LIMIT 1', [p.id]);
    if (child) { skipped.push({ plan_id: p.id, reason: 'da co plan sua' }); continue; }
    const tr = await detectTriggers(db, p);
    if (!tr.length) continue;
    const r = await db.tx((c) => replan(c, p.id, { trigger: tr[0].trigger, reason: tr[0].detail }));
    if (r.deduped) { skipped.push({ plan_id: p.id, reason: 'da co plan sua' }); continue; }
    out.push({ plan_id: p.id, ...r, plan: undefined });
  }
  return { checked: plans.length, replanned: out.length, skipped: skipped.length, results: out };
}

module.exports = { TRIGGERS, MAX_REPLANS, classifyFailure, replanCount, planHealth, detectTriggers, replan, sweep };
