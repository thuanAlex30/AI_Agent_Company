'use strict';
// routes/ai.js — API dieu hanh AI. Moi endpoint deu qua authenticate + RBAC +
// scope server-side. Agent/actor KHONG BAO GIO lay tu body (chi tu req.user),
// ngoai tru `agent_key` khi nguoi dung CHI DINH agent nao thuc thi (van bi
// gateway kiem tra quyen + pham vi + han muc).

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

const router = express.Router();
router.use(authenticate);

/** Actor that su tu req.user (server da xac thuc) — khong tin body. */
function actorOf(req) {
  const u = req.user || {};
  return { id: u.id || null, username: u.username || null, role: u.role || null, dept_code: u.dept_code || null };
}

// --- Control Tower: tong quan 1 lan goi ------------------------------------
router.get('/ai/control-tower', requirePerm('executive.dashboard.read'), async (req, res) => {
  try {
    const health = await failover.health();
    const [agents, openTasks, overdue, fallbackOpen, recentActions, denied, plans, brief] = await Promise.all([
      orchestrator.agentStatus(),
      tasks.listTasks(null, { limit: 50 }),
      require('../common/db').query("SELECT COUNT(*) c FROM ai_tasks WHERE sla_due_at IS NOT NULL AND sla_due_at < ? AND status NOT IN ('completed','cancelled','failed')", [new Date().toISOString()]),
      require('../common/db').query("SELECT * FROM ai_fallback WHERE status IN ('open','taken_over') ORDER BY id DESC LIMIT 50"),
      require('../common/db').query('SELECT * FROM ai_actions ORDER BY id DESC LIMIT 30'),
      require('../common/db').query("SELECT * FROM ai_actions WHERE status IN ('denied','requires_human') ORDER BY id DESC LIMIT 30"),
      require('../common/db').query('SELECT * FROM ai_plans ORDER BY id DESC LIMIT 20'),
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

router.get('/ai/agents', requirePerm('departments.overview.read'), async (req, res) => {
  try { return ok(res, await orchestrator.agentStatus()); } catch (e) { return fail(res, e); }
});

router.get('/ai/agents/:key', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const a = registry.getAgent(req.params.key);
    const status = (await orchestrator.agentStatus()).find((x) => x.key === a.key);
    const myTasks = await tasks.listTasks(null, { assignee_agent: a.key, limit: 50 });
    const actions = await require('../common/db').query('SELECT * FROM ai_actions WHERE agent_key=? ORDER BY id DESC LIMIT 20', [a.key]);
    return ok(res, { agent: a, status, tasks: myTasks, actions });
  } catch (e) { return fail(res, e); }
});

// --- Tasks ----------------------------------------------------------------
router.get('/ai/tasks', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const rows = await tasks.listTasks(null, {
      status: req.query.status || null, dept_code: req.query.dept_code || null,
      assignee_agent: req.query.assignee_agent || null,
      assignee_user: req.query.assignee_user || null, limit: req.query.limit || 100,
    });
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

router.get('/ai/tasks/:id', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const t = await db.get('SELECT * FROM ai_tasks WHERE id=?', [req.params.id]);
    if (!t) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay task' });
    const events = await db.query('SELECT * FROM ai_task_events WHERE task_id=? ORDER BY id', [t.id]);
    const actions = await db.query('SELECT * FROM ai_actions WHERE task_id=? ORDER BY id', [t.id]);
    return ok(res, { task: t, events, actions });
  } catch (e) { return fail(res, e); }
});

// Nguoi cap nhat tien do / xac minh task cua minh (khong duoc tu 'completed' khong bang chung).
router.patch('/ai/tasks/:id', async (req, res) => {
  try {
    const db = require('../common/db');
    const t = await db.get('SELECT * FROM ai_tasks WHERE id=?', [req.params.id]);
    if (!t) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay task' });
    const mine = Number(t.assignee_user) === Number(req.user.id);
    const canManage = require('../modules/ai/policy').roleHas(req.user.role, 'sop.write');
    if (!mine && !canManage) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong phai task cua ban' });
    const out = await tx(async (c) => {
      const verification = req.body.verification
        ? { ...req.body.verification, verified_by: req.user.id, verified_at: new Date().toISOString() }
        : null;
      if (req.body.evidence) await tasks.addEvidence(c, t.id, req.body.evidence, { actor: req.user.username, actorType: 'human' });
      return tasks.transition(c, t.id, req.body.status, {
        actor: req.user.username, actorType: 'human', note: req.body.note || null, verification,
      });
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// --- Tool execution (AI THUC THI qua gateway) ------------------------------
router.get('/ai/tools', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const policy = require('../modules/ai/policy');
    const rows = listTools().map((t) => ({ name: t, ...policy.TOOLS[t], owner_dept: gateway.TOOL_OWNER_DEPT[t] ?? null }));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/execute', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const { tool, args, task_id, agent_key, idempotency_key } = req.body || {};
    if (!tool) return fail(res, { status: 400, code: 'VALIDATION', message: 'Thieu tool' });
    const agentKey = agent_key || 'orchestrator';
    const canRun = await failover.canRun(agentKey);
    if (!canRun.allowed) {
      return ok(res, { ok: false, status: 'circuit_open', reason: canRun.reason });
    }
    const out = await gateway.execute({
      agentKey, tool, args: args || {}, taskId: task_id || null, actor: actorOf(req),
      idempotencyKey: idempotency_key || null,
    });
    if (out.ok) await failover.recordSuccess(agentKey);
    else if (out.status === 'denied') await failover.recordFailure(agentKey, out.reason);
    return ok(res, out);
  } catch (e) {
    try { await failover.recordFailure((req.body && req.body.agent_key) || 'orchestrator', e.message); } catch (err) { void err; }
    return fail(res, e);
  }
});

router.get('/ai/actions', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const rows = await require('../common/db').query(
      'SELECT * FROM ai_actions WHERE (? IS NULL OR status=?) ORDER BY id DESC LIMIT 200',
      [req.query.status || null, req.query.status || null]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

// --- Orchestrator vong lap -------------------------------------------------
router.get('/ai/plans', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    return ok(res, await require('../common/db').query('SELECT * FROM ai_plans ORDER BY id DESC LIMIT 100'));
  } catch (e) { return fail(res, e); }
});

router.post('/ai/orchestrate/run', requirePerm('executive.dashboard.read'), async (req, res) => {
  try {
    // Chay 1 vong xu ly su kien. Khong tu mo quyen; moi hanh dong qua gateway/policy.
    const out = await orchestrator.runOnce({ limit: Number(req.body?.limit) || 10 });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// EXECUTE/VERIFY: chay cac task dang mo qua gateway (danh tinh uy quyen cua task).
router.post('/ai/tasks/run', requirePerm('executive.dashboard.read'), async (req, res) => {
  try {
    const worker = require('../modules/ai/worker');
    const out = await worker.runOnce({ limit: Number(req.body?.limit) || 10 });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/diagnose', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const issue = String(req.query.issue || 'revenue_drop');
    const db = require('../common/db');
    const signals = await diagnoseLib.collectSignals(db);
    return ok(res, await diagnoseLib.diagnose(db, issue, signals));
  } catch (e) { return fail(res, e); }
});

router.get('/ai/brief', requirePerm('executive.reports.read'), async (req, res) => {
  try {
    const data = await ov.getOverview(null, req.user);
    return ok(res, { markdown: ov.dailyBrief(data), generated_at: data.generated_at });
  } catch (e) { return fail(res, e); }
});

// --- Failover / human fallback -------------------------------------------
router.get('/ai/fallback', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    const rows = await require('../common/db').query(
      "SELECT * FROM ai_fallback WHERE (? IS NULL OR status=?) ORDER BY CASE severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, id DESC LIMIT 200",
      [req.query.status || null, req.query.status || null]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/health', requirePerm('departments.overview.read'), async (req, res) => {
  try { return ok(res, await failover.health()); } catch (e) { return fail(res, e); }
});

router.post('/ai/fallback/:id/takeover', async (req, res) => {
  try {
    const out = await tx((c) => failover.takeOver(c, Number(req.params.id), req.user, req.body?.note || null));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/reconcile', requirePerm('executive.dashboard.read'), async (req, res) => {
  try { return ok(res, await failover.reconcile(req.body?.agent_key || null)); } catch (e) { return fail(res, e); }
});

router.get('/ai/events', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    return ok(res, await require('../common/db').query('SELECT * FROM ai_events ORDER BY id DESC LIMIT 200'));
  } catch (e) { return fail(res, e); }
});

router.get('/ai/learnings', requirePerm('departments.overview.read'), async (req, res) => {
  try {
    return ok(res, await require('../common/db').query('SELECT * FROM ai_learnings ORDER BY id DESC LIMIT 100'));  } catch (e) { return fail(res, e); }
});

module.exports = router;
