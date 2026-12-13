'use strict';
// routes/ai.js — API dieu hanh AI. Moi endpoint deu qua authenticate + RBAC +
// scope server-side. Agent/actor KHONG BAO GIO lay tu body: agent duoc xac
// thuc tu registry + ngu canh task (gateway-identity.js), actor tu req.user.
//
// Phan quyen (khong dung 1 quyen chung cho moi chuc nang AI):
//   ai.agents.read   xem trang thai AI/agent
//   ai.tasks.read    xem task/action/event/plan/fallback
//   ai.tasks.write   tao, giao task
//   ai.execute       goi tool qua gateway
//   ai.tasks.verify  xac minh / hoan thanh task
//   ai.orchestrate   chay vong dieu phoi toan doanh nghiep
//   ai.takeover      tiep quan fallback cua nguoi
//   ai.reconcile     doi soat / phuc hoi
// Moi API doc ban ghi deu kiem tra pham vi phong ban (resource_dept / dept_code).

const express = require('express');
const { authenticate, requirePerm } = require('../common/auth');
const { ok, fail } = require('../common/errors');
const { tx } = require('../common/db');
const ov = require('../modules/governance/overview');
const orchestrator = require('../modules/ai/orchestrator');
const gateway = require('../modules/ai/gateway');
const failover = require('../modules/ai/failover');
const tasks = require('../modules/ai/tasks');
const diagnoseLib = require('../modules/ai/diagnose');
const { listTools } = require('../modules/ai/tools');
const registry = require('../modules/ai/registry');
const { assertAiScope, scopeParams, deptScopeWhere, taskScopeWhere, canAccessAgent } = require('../modules/ai/scope-guard');

const router = express.Router();
router.use(authenticate);

/** Actor that su tu req.user (server da xac thuc) — khong tin body. */
function actorOf(req) {
  const u = req.user || {};
  return { id: u.id || null, username: u.username || null, role: u.role || null, dept_code: u.dept_code || null };
}

// --- Control Tower: tong quan 1 lan goi ------------------------------------
router.get('/ai/control-tower', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const health = await failover.health();
    const sp = scopeParams(req.user);
    const scopeTask = taskScopeWhere(req.user);
    const deptCond = sp.all ? { sql: 'TRUE', params: [] } : { sql: `dept_code IN (${sp.inList || "''"})`, params: sp.inParams };
    const [agents, openTasks, overdue, fallbackOpen, recentActions, denied, plans, brief] = await Promise.all([
      orchestrator.agentStatus(),
      // Task chi trong pham vi nguoi xem (khong lo viec phong ban khac).
      db.query(`SELECT * FROM ai_tasks WHERE ${scopeTask.sql} ORDER BY id DESC LIMIT 50`, scopeTask.params),
      db.query(`SELECT COUNT(*) c FROM ai_tasks WHERE ${scopeTask.sql} AND sla_due_at IS NOT NULL AND sla_due_at < ? AND status NOT IN ('completed','cancelled','failed')`,
        [...scopeTask.params, new Date().toISOString()]),
      db.query(`SELECT f.* FROM ai_fallback f LEFT JOIN ai_tasks t ON t.id=f.task_id
                 WHERE f.status IN ('open','taken_over') AND (${scopeTask.sql})
                 ORDER BY f.id DESC LIMIT 50`, scopeTask.params),
      // Lich su hanh dong: agent_key thuoc phong ban, hoac actor chinh la nguoi xem.
      db.query(`SELECT a.* FROM ai_actions a LEFT JOIN ai_tasks t ON t.id=a.task_id
                 WHERE ${scopeTask.sql} OR a.delegated_user=? ORDER BY a.id DESC LIMIT 30`, [...scopeTask.params, req.user.id]),
      db.query(`SELECT a.* FROM ai_actions a LEFT JOIN ai_tasks t ON t.id=a.task_id
                 WHERE a.status IN ('denied','requires_human') AND (${scopeTask.sql} OR a.delegated_user=?)
                 ORDER BY a.id DESC LIMIT 30`, [...scopeTask.params, req.user.id]),
      db.query(`SELECT * FROM ai_plans WHERE ${deptCond.sql} OR dept_code IS NULL ORDER BY id DESC LIMIT 20`, deptCond.params),
      ov.getOverview(null, req.user),
    ]);
    return ok(res, {
      generated_at: new Date().toISOString(),
      health,
      agents,
      enterprise: {
        // Nguon that: overview da scope theo nguoi xem.
        sales: brief.sales || null, finance: brief.finance || null, ops: brief.ops || null,
        cskh: brief.cskh || null, hr: brief.hr || null, qa: brief.qa || null, it: brief.it || null,
      },
      tasks: { recent: openTasks, overdue: Number(overdue?.[0]?.c || 0) },
      fallback: fallbackOpen,
      actions: { recent: recentActions, blocked: denied },
      plans,
      tools: listTools(),
      data_quality: {
        note: 'Chi so tu du lieu that trong DB. Truong null = chua du du lieu (khong duoc bia).',
      },
    });
  } catch (e) { return fail(res, e); }
});

router.get('/ai/agents', requirePerm('ai.agents.read'), async (req, res) => {
  try { return ok(res, await orchestrator.agentStatus()); } catch (e) { return fail(res, e); }
});

router.get('/ai/agents/:key', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const a = registry.getAgent(req.params.key);
    if (!canAccessAgent(req.user, a)) {
      return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Agent ngoai pham vi phong ban cua ban' });
    }
    const status = (await orchestrator.agentStatus()).find((x) => x.key === a.key);
    const myTasks = await tasks.listTasks(null, { assignee_agent: a.key, limit: 50 });
    const actions = await db.query('SELECT * FROM ai_actions WHERE agent_key=? ORDER BY id DESC LIMIT 20', [a.key]);
    return ok(res, { agent: a, status, tasks: myTasks, actions });
  } catch (e) { return fail(res, e); }
});

// --- Tasks ----------------------------------------------------------------
router.get('/ai/tasks', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const sp = scopeParams(req.user);
    // Loc phong ban do client gui van phai nam trong pham vi cua nguoi xem.
    if (req.query.dept_code) require('../common/scope').enforceDept(req.user, req.query.dept_code, 'dept_code');
    // Khong phai nguoi dieu phoi toan cuc thi khong xem duoc task cua nguoi khac.
    const wantsOtherUser = req.query.assignee_user && Number(req.query.assignee_user) !== Number(req.user.id);
    if (wantsOtherUser && sp.all !== true) {
      return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Chi duoc xem task cua chinh minh' });
    }
    const db = require('../common/db');
    const scopeTask = taskScopeWhere(req.user);
    // Danh sach task: luon gioi han trong pham vi phong ban (hoac viec cua chinh minh).
    const where = [scopeTask.sql];
    const params = [...scopeTask.params];
    if (req.query.status) { where.push('status=?'); params.push(req.query.status); }
    if (req.query.dept_code) { where.push('dept_code=?'); params.push(req.query.dept_code); }
    if (req.query.assignee_agent) { where.push('assignee_agent=?'); params.push(req.query.assignee_agent); }
    if (req.query.assignee_user) { where.push('assignee_user=?'); params.push(Number(req.query.assignee_user)); }
    const lim = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const rows = await db.query(`SELECT * FROM ai_tasks WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${lim}`, params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/tasks/mine', async (req, res) => {
  try {
    const rows = await tasks.listTasks(null, { assignee_user: req.user.id, limit: 100 });
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

// --- P1-02: KHONG GIAN LAM VIEC CUA NHAN VIEN ------------------------------
// Tra dung nhung gi AI dang lam THAY minh, dang giao cho minh, va nhung gi
// dang cho minh tiep quan. Moi khoi deu doc tu DB that, khong bia so lieu.
router.get('/ai/me', async (req, res) => {
  try {
    const db = require('../common/db');
    const uid = Number(req.user.id);
    const dept = req.user.dept_code || null;
    const myTasks = await db.query(
      `SELECT id, code, objective, instructions, priority, status, dept_code, sla_due_at, due_at,
              autonomy_level, requires_verification, verification_method, created_at
         FROM ai_tasks WHERE assignee_user=? ORDER BY
         CASE WHEN status IN ('completed','cancelled') THEN 1 ELSE 0 END,
         CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
         sla_due_at NULLS LAST, id DESC LIMIT 100`, [uid]
    );
    // Viec AI dang xu ly THAY minh: task cua agent phong ban minh, chua dong.
    const aiDoing = dept ? await db.query(
      `SELECT id, code, objective, priority, status, assignee_agent, sla_due_at
         FROM ai_tasks WHERE assignee_agent IS NOT NULL AND dept_code=?
           AND status IN ('assigned','accepted','in_progress','blocked','verification_pending','escalated')
         ORDER BY id DESC LIMIT 50`, [dept]
    ) : [];
    // Cho minh tiep quan: fallback mo trong phong minh hoac da chi dinh cho minh.
    const takeover = await db.query(
      `SELECT f.id, f.task_id, f.agent_key, f.reason, f.severity, f.status, f.created_at, t.code AS task_code, t.dept_code
         FROM ai_fallback f LEFT JOIN ai_tasks t ON t.id=f.task_id
        WHERE f.status='open' AND (f.assigned_user=? OR (? IS NOT NULL AND t.dept_code=?))
        ORDER BY CASE f.severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, f.id DESC
        LIMIT 50`, [uid, dept, dept]
    );
    const overdue = myTasks.filter((t) => t.sla_due_at && new Date(t.sla_due_at).getTime() < Date.now()
      && !['completed', 'cancelled'].includes(String(t.status))).length;
    return ok(res, {
      dept_code: dept,
      tasks: myTasks,
      ai_doing: aiDoing,
      takeover,
      summary: { mine_open: myTasks.filter((t) => !['completed', 'cancelled'].includes(String(t.status))).length, overdue, ai_doing: aiDoing.length, takeover: takeover.length },
    });
  } catch (e) { return fail(res, e); }
});

router.get('/ai/tasks/:id', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const t = await db.get('SELECT * FROM ai_tasks WHERE id=?', [req.params.id]);
    if (!t) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay task' });
    // Chong doi ID: task phai thuoc pham vi phong ban (hoac cua chinh minh).
    if (Number(t.assignee_user) !== Number(req.user.id)) {
      assertAiScope(req.user, t.dept_code, `ai_tasks#${t.id}`);
    }
    const events = await db.query('SELECT * FROM ai_task_events WHERE task_id=? ORDER BY id', [t.id]);
    const actions = await db.query('SELECT * FROM ai_actions WHERE task_id=? ORDER BY id', [t.id]);
    return ok(res, { task: t, events, actions });
  } catch (e) { return fail(res, e); }
});

// Nguoi cap nhat tien do / xac minh task cua minh.
// Client KHONG duoc tu khai 'verified' hay chon nguoi xac minh: verification do
// backend xay dung tu bang chung that (xem tasks.buildVerification).
router.patch('/ai/tasks/:id', async (req, res) => {
  try {
    const db = require('../common/db');
    const policy = require('../modules/ai/policy');
    const t = await db.get('SELECT * FROM ai_tasks WHERE id=?', [req.params.id]);
    if (!t) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay task' });
    const mine = Number(t.assignee_user) === Number(req.user.id);
    const canManage = policy.roleHas(req.user.role, 'ai.tasks.verify');
    const canWrite = policy.roleHas(req.user.role, 'ai.tasks.write');
    if (!mine && !canManage && !canWrite) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong phai task cua ban' });
    if (!mine) assertAiScope(req.user, t.dept_code, `ai_tasks#${t.id}`);
    const wanted = req.body.status ? String(req.body.status) : null;
    if (!wanted) return fail(res, { status: 400, code: 'VALIDATION', message: 'Thieu status' });
    // Chi nguoi co quyen xac minh moi duoc dua task sang 'completed'.
    if (wanted === 'completed' && !canManage) {
      return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Can quyen xac minh (ai.tasks.verify) de hoan thanh task' });
    }
    const out = await tx(async (c) => {
      if (req.body.evidence) await tasks.addEvidence(c, t.id, req.body.evidence, { actor: req.user.username, actorType: 'human' });
      // verification do BACKEND tao tu DB that, KHONG nhan tu body.
      const verification = wanted === 'completed'
        ? await tasks.buildVerification(c, t.id, { actor: actorOf(req) })
        : null;
      return tasks.transition(c, t.id, wanted, {
        actor: req.user.username, actorType: 'human', note: req.body.note || null, verification,
      });
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// --- Tool execution (AI THUC THI qua gateway) ------------------------------
router.get('/ai/tools', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const policy = require('../modules/ai/policy');
    const rows = listTools().map((t) => ({ name: t, ...policy.TOOLS[t], owner_dept: gateway.TOOL_OWNER_DEPT[t] ?? null }));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/execute', requirePerm('ai.execute'), async (req, res) => {
  try {
    const { tool, args, task_id, agent_key, idempotency_key } = req.body || {};
    if (!tool) return fail(res, { status: 400, code: 'VALIDATION', message: 'Thieu tool' });
    // DANH TINH AGENT: khong tin agent_key tu body. Phai xac thuc tu task that
    // (agent duoc giao) hoac tu ai_agents + pham vi phong ban cua nguoi goi.
    const conn = require('../common/db');
    const { resolveExecutorAgent } = require('../modules/ai/gateway-identity');
    const ident = await resolveExecutorAgent(conn, req.user, { taskId: task_id || null, requestedAgent: agent_key || null });
    const agentKey = ident.agentKey;
    const canRun = await failover.canRun(agentKey);
    if (!canRun.allowed) {
      return ok(res, { ok: false, status: 'circuit_open', reason: canRun.reason });
    }
    const out = await gateway.execute({
      agentKey, tool, args: args || {}, taskId: ident.task ? ident.task.id : null, actor: actorOf(req),
      idempotencyKey: idempotency_key || null,
    });
    if (out.ok) await failover.recordSuccess(agentKey);
    else if (out.status === 'denied') await failover.recordFailure(agentKey, out.reason);
    return ok(res, out);
  } catch (e) {
    // Loi truoc khi xac dinh duoc agent (vd thieu quyen) => khong ghi nhan circuit
    // breaker cho agent do client tu khai (se bi lam nhieu trang thai agent).
    return fail(res, e);
  }
});

router.get('/ai/actions', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const sp = scopeParams(req.user);
    const scopeTask = taskScopeWhere(req.user);
    const rows = await db.query(
      `SELECT a.* FROM ai_actions a LEFT JOIN ai_tasks t ON t.id=a.task_id
        WHERE (? IS NULL OR a.status=?) AND (${scopeTask.sql} OR a.delegated_user=?)
        ORDER BY a.id DESC LIMIT 200`,
      [req.query.status || null, req.query.status || null, ...scopeTask.params, req.user.id]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

// --- Orchestrator vong lap -------------------------------------------------
router.get('/ai/plans', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const sp = scopeParams(req.user);
    const deptCond = sp.all ? { sql: 'TRUE', params: [] } : { sql: `dept_code IN (${sp.inList || "''"})`, params: sp.inParams };
    const rows = await db.query(
      `SELECT * FROM ai_plans WHERE ${deptCond.sql} OR dept_code IS NULL ORDER BY id DESC LIMIT 100`,
      deptCond.params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/orchestrate/run', requirePerm('ai.orchestrate'), async (req, res) => {
  try {
    // Chay 1 vong xu ly su kien. Khong tu mo quyen; moi hanh dong qua gateway/policy.
    const out = await orchestrator.runOnce({ limit: Number(req.body?.limit) || 10 });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// EXECUTE/VERIFY: chay cac task dang mo qua gateway (danh tinh uy quyen cua task).
router.post('/ai/tasks/run', requirePerm('ai.orchestrate'), async (req, res) => {
  try {
    const worker = require('../modules/ai/worker');
    const out = await worker.runOnce({ limit: Number(req.body?.limit) || 10 });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/diagnose', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const issue = String(req.query.issue || 'revenue_drop');
    const db = require('../common/db');
    const signals = await diagnoseLib.collectSignals(db);
    return ok(res, await diagnoseLib.diagnose(db, issue, signals));
  } catch (e) { return fail(res, e); }
});

router.get('/ai/brief', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const data = await ov.getOverview(null, req.user);
    return ok(res, { markdown: ov.dailyBrief(data), generated_at: data.generated_at });
  } catch (e) { return fail(res, e); }
});

// --- Failover / human fallback -------------------------------------------
router.get('/ai/fallback', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const sp = scopeParams(req.user);
    const scopeTask = taskScopeWhere(req.user);
    const rows = await db.query(
      `SELECT f.* FROM ai_fallback f LEFT JOIN ai_tasks t ON t.id=f.task_id
        WHERE (? IS NULL OR f.status=?) AND (${scopeTask.sql} OR f.assigned_user=?)
        ORDER BY CASE f.severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, f.id DESC LIMIT 200`,
      [req.query.status || null, req.query.status || null, ...scopeTask.params, req.user.id]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/health', requirePerm('ai.agents.read'), async (req, res) => {
  try { return ok(res, await failover.health()); } catch (e) { return fail(res, e); }
});

router.post('/ai/fallback/:id/takeover', requirePerm('ai.takeover'), async (req, res) => {
  try {
    const out = await tx((c) => failover.takeOver(c, Number(req.params.id), req.user, req.body?.note || null));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/reconcile', requirePerm('ai.reconcile'), async (req, res) => {
  try { return ok(res, await failover.reconcile(req.body?.agent_key || null)); } catch (e) { return fail(res, e); }
});

router.get('/ai/events', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const cond = deptScopeWhere(req.user, { includeNull: true });
    const rows = await db.query(`SELECT * FROM ai_events WHERE ${cond.sql} ORDER BY id DESC LIMIT 200`, cond.params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/learnings', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    return ok(res, await db.query('SELECT * FROM ai_learnings ORDER BY id DESC LIMIT 100'));
  } catch (e) { return fail(res, e); }
});

module.exports = router;
