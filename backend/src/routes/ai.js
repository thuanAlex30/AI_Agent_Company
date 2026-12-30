'use strict';
// routes/ai.js â€” API dieu hanh AI. Moi endpoint deu qua authenticate + RBAC +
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
const { ok, fail, AppError } = require('../common/errors');
const { tx, asNumericId } = require('../common/db');
const ov = require('../modules/governance/overview');
const orchestrator = require('../modules/ai/orchestrator');
const gateway = require('../modules/ai/gateway');
const failover = require('../modules/ai/failover');
const tasks = require('../modules/ai/tasks');
const diagnoseLib = require('../modules/ai/diagnose');
const { listTools } = require('../modules/ai/tools');
const registry = require('../modules/ai/registry');
const { assertAiScope, scopeParams, deptScopeWhere, taskScopeWhere, canAccessAgent,
  fallbackScopeWhere, actionScopeWhere, planScopeWhere, decisionScopeWhere,
  findingScopeWhere, objectiveScopeWhere, learningScopeWhere } = require('../modules/ai/scope-guard');

const router = express.Router();
router.use(authenticate);

/** Actor that su tu req.user (server da xac thuc) â€” khong tin body. */
function actorOf(req) {
  const u = req.user || {};
  return { id: u.id || null, username: u.username || null, role: u.role || null, dept_code: u.dept_code || null, av: u.av };
}

// --- Control Tower: tong quan 1 lan goi ------------------------------------
// V15.2: MOI khoi trong response deu qua scope cua nguoi xem, cung mot quy tac
// fail-closed (scope-guard). `dept_code IS NULL` KHONG duoc coi la cong khai:
// chi hien khi co bang chung (owner/assignee cua ban ghi).
router.get('/ai/control-tower', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const contextLib = require('../modules/ai/context');
    const health = await failover.health(null, req.user);
    // 1 quy tac scope duy nhat cho ca request (reuse scope resolver, khong goi lai).
    const sc = contextLib.scopeInfo(req.user);
    const scopeTask = taskScopeWhere(req.user);
    const scopeFallback = fallbackScopeWhere(req.user);
    const scopeAction = actionScopeWhere(req.user);
    const scopePlan = planScopeWhere(req.user);
    const scopeDecision = decisionScopeWhere(req.user);
    const scopeFinding = findingScopeWhere(req.user);
    const riskSince = new Date(Date.now() - 7 * 864e5).toISOString();
    const [agents, openTasks, taskCounts, fallbackOpen, recentActions, denied, plans, brief, pendingDecisions, riskFindings, learningMetrics, aiQueue, decisionCounts, riskCounts] = await Promise.all([
      orchestrator.agentStatus(null, req.user),
      // Task chi trong pham vi nguoi xem (khong lo viec phong ban khac).
      db.query(`SELECT * FROM ai_tasks t WHERE ${scopeTask.sql} ORDER BY t.id DESC LIMIT 50`, scopeTask.params),
      db.get(`SELECT COUNT(*) FILTER (WHERE t.sla_due_at < NOW() AND t.status NOT IN ('completed','cancelled','failed')) AS overdue,
                     COUNT(*) FILTER (WHERE t.status IN ('assigned','accepted','queued')) AS queue_depth,
                     COUNT(*) FILTER (WHERE t.status='in_progress') AS running,
                     COUNT(*) FILTER (WHERE t.status='failed') AS failed,
                     COUNT(*) FILTER (WHERE t.status='completed' AND t.verified_at IS NOT NULL) AS verified,
                     COUNT(*) FILTER (WHERE t.status IN ('assigned','accepted','in_progress') AND t.next_retry_at > NOW()) AS retry_waiting,
                     COUNT(*) FILTER (WHERE t.claimed_by IS NOT NULL AND t.claim_expires_at > NOW()) AS active_claims,
                     COUNT(*) FILTER (WHERE t.claimed_by IS NOT NULL AND t.claim_expires_at <= NOW()) AS expired_claims,
                     MAX(t.lease_heartbeat_at) AS last_heartbeat_at,
                     AVG(EXTRACT(EPOCH FROM (t.completed_at-t.started_at))*1000)
                       FILTER (WHERE t.status='completed' AND t.completed_at>=t.started_at) AS average_execution_ms
                FROM ai_tasks t WHERE ${scopeTask.sql}`, scopeTask.params),
      // Fallback: khong co task/agent mapping => chi nguoi duoc giao xu ly thay.
      db.query(`SELECT f.* FROM ai_fallback f WHERE f.status IN ('open','taken_over') AND ${scopeFallback.sql}
                 ORDER BY f.id DESC LIMIT 50`, scopeFallback.params),
      // Lich su hanh dong: task/agent thuoc phong ban, hoac actor chinh la nguoi xem.
      db.query(`SELECT a.* FROM ai_actions a WHERE ${scopeAction.sql} ORDER BY a.id DESC LIMIT 30`, scopeAction.params),
      db.query(`SELECT a.* FROM ai_actions a
                 WHERE a.status IN ('denied','requires_human') AND ${scopeAction.sql}
                 ORDER BY a.id DESC LIMIT 30`, scopeAction.params),
      // Plan khong phong ban chi hien khi nguoi xem la assignee cua task trong plan.
      db.query(`SELECT p.* FROM ai_plans p WHERE ${scopePlan.sql} ORDER BY p.id DESC LIMIT 20`, scopePlan.params),
      ov.getOverview(null, req.user),
      // Decision Center: quyet dinh dang cho nguoi (scope theo phong ban).
      db.query(`SELECT d.id, d.code, d.problem, d.dept_code, d.governance_level, d.priority_score, d.confidence, d.status, d.required_approval, d.created_at
                  FROM ai_decisions d
                 WHERE d.status IN ('proposed','needs_human') AND ${scopeDecision.sql}
                 ORDER BY d.priority_score DESC, d.id DESC LIMIT 50`, scopeDecision.params),
      // Risk Center: findings mau thuan / thieu bang chung gan day (scope phong ban).
      db.query(`SELECT f.id, f.dept_code, f.agent_key, f.finding, f.kind, f.confidence, f.conflict_group, f.observed_at
                  FROM ai_findings f
                 WHERE f.observed_at > ?
                   AND (f.conflict_group IS NOT NULL OR f.kind IN ('hypothesis','unknown','weak_inference'))
                   AND ${scopeFinding.sql}
                 ORDER BY f.id DESC LIMIT 50`,
        [riskSince, ...scopeFinding.params]),
      require('../modules/ai/learning').metrics(db, { sc }),
      orchestrator.queueStatus(db, req.user),
      db.get(`SELECT COUNT(*) AS pending, COUNT(*) FILTER (WHERE d.required_approval) AS needs_approval
                FROM ai_decisions d WHERE d.status IN ('proposed','needs_human') AND ${scopeDecision.sql}`, scopeDecision.params),
      db.get(`SELECT COUNT(*) FILTER (WHERE f.conflict_group IS NOT NULL) AS conflicts,
                     COUNT(*) FILTER (WHERE f.kind IN ('hypothesis','unknown','weak_inference')) AS low_evidence
                FROM ai_findings f WHERE f.observed_at > ? AND ${scopeFinding.sql}`, [riskSince, ...scopeFinding.params]),
    ]);
    return ok(res, {
      generated_at: new Date().toISOString(),
      health,
      operations: ['owner','ceo'].includes(req.user.role) ? {
        pool: db.poolMetrics(),
        http: require('../common/logger').httpMetrics(),
        scheduler: require('../common/scheduler').schedulerStatus(),
        sse: require('../common/notify-hub').totalConnections(),
        outbox: await require('../common/notify-bridge').outboxHealth(),
      } : undefined,
      agents,
      enterprise: {
        // Nguon that: overview da scope theo nguoi xem.
        sales: brief.sales || null, finance: brief.finance || null, ops: brief.ops || null,
        cskh: brief.cskh || null, hr: brief.hr || null, qa: brief.qa || null, it: brief.it || null,
      },
      tasks: { recent: openTasks, overdue: Number(taskCounts.overdue),
        running: Number(taskCounts.running), failed: Number(taskCounts.failed), verified: Number(taskCounts.verified),
        active_claims: Number(taskCounts.active_claims),
        retry_waiting: Number(taskCounts.retry_waiting), expired_claims: Number(taskCounts.expired_claims),
        last_heartbeat_at: taskCounts.last_heartbeat_at,
        average_execution_ms: taskCounts.average_execution_ms == null ? null : Math.round(taskCounts.average_execution_ms) },
      fallback: fallbackOpen,
      actions: { recent: recentActions, blocked: denied },
      plans,
      tools: listTools(),
      // Hang doi AI: event cho xu ly, event cu nhat, executor co san khong.
      queue: aiQueue,
      // --- V15 Control Tower sections (deu doc tu DB that) ---
      decision_center: {
        pending: pendingDecisions,
        pending_count: Number(decisionCounts.pending),
        needs_approval: Number(decisionCounts.needs_approval),
      },
      risk_center: {
        items: riskFindings,
        conflicts: Number(riskCounts.conflicts),
        low_evidence: Number(riskCounts.low_evidence),
        // Phoi nhiem tai chinh = AR qua han (so that tu overview), khong phai tong AR.
        financial_exposure: brief.finance ? { ar_overdue: brief.finance.ar_overdue ?? null, ar_overdue_count: brief.finance.ar_overdue_count ?? null, unit: 'VND' } : null,
      },
      ai_workforce: {
        agents_total: agents.length,
        // Chi truong co that trong agentStatus: khong tu them so lieu.
        agents: agents.map((a) => ({
          key: a.key, dept: a.dept, status: a.status, circuit_state: a.circuit_state,
          last_heartbeat_at: a.last_heartbeat_at, budget: a.budget,
        })),
        escalation_open: health.fallback.open + health.fallback.taken_over,
        queue_depth: Number(taskCounts.queue_depth),
      },
      learning_center: learningMetrics,
      data_quality: {
        note: 'Chi so tu du lieu that trong DB. Truong null = chua du du lieu (khong duoc bia).',
      },
    });
  } catch (e) { return fail(res, e); }
});

router.get('/ai/agents', requirePerm('ai.agents.read'), async (req, res) => {
  try { return ok(res, await orchestrator.agentStatus(null, req.user)); } catch (e) { return fail(res, e); }
});

router.get('/ai/agents/:key', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const a = registry.getAgent(req.params.key);
    if (!canAccessAgent(req.user, a)) {
      return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Agent ngoai pham vi phong ban cua ban' });
    }
    const status = (await orchestrator.agentStatus(null, req.user)).find((x) => x.key === a.key);
    // Task/action cua agent cung phai trong pham vi nguoi xem (khong lo du lieu
    // cua agent dung chung cho phong ban khac).
    const spA = scopeParams(req.user);
    const taskRows = spA.all
      ? await tasks.listTasks(null, { assignee_agent: a.key, limit: 50 })
      : await db.query(`SELECT * FROM ai_tasks t WHERE t.assignee_agent=? AND ${taskScopeWhere(req.user).sql} ORDER BY t.id DESC LIMIT 50`,
        [a.key, ...taskScopeWhere(req.user).params]);
    const actionCond = actionScopeWhere(req.user);
    const actions = await db.query(`SELECT * FROM ai_actions a WHERE a.agent_key=? AND ${actionCond.sql} ORDER BY a.id DESC LIMIT 20`,
      [a.key, ...actionCond.params]);
    return ok(res, { agent: a, status, tasks: taskRows, actions });
  } catch (e) { return fail(res, e); }
});

// --- Tasks ----------------------------------------------------------------
function assignedTo(task, user) {
  const uid = asNumericId(user?.id);
  return uid != null && asNumericId(task.assignee_user) === uid;
}

router.get('/ai/tasks', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const sp = scopeParams(req.user);
    // Loc phong ban do client gui van phai nam trong pham vi cua nguoi xem.
    if (req.query.dept_code) require('../common/scope').enforceDept(req.user, req.query.dept_code, 'dept_code');
    // Khong phai nguoi dieu phoi toan cuc thi khong xem duoc task cua nguoi khac.
    const assignee = asNumericId(req.query.assignee_user);
    if (req.query.assignee_user != null && assignee == null)
      throw new AppError('VALIDATION', 'Mã người nhận không hợp lệ.', 400);
    const wantsOtherUser = assignee != null && assignee !== asNumericId(req.user.id);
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
    if (assignee != null) { where.push('assignee_user=?'); params.push(assignee); }
    const lim = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const rows = await db.query(`SELECT t.* FROM ai_tasks t WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${lim}`, params);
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
    const uid = db.asNumericId(req.user.id);
    if (uid == null) throw new AppError('AUTH', 'Phiên không hợp lệ.', 401);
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
      `SELECT f.id, t.id AS task_id, f.agent_key, f.reason, f.severity, f.status, f.created_at, t.code AS task_code, t.dept_code
         FROM ai_fallback f LEFT JOIN ai_tasks t ON t.id=f.task_id AND (t.assignee_user=? OR t.dept_code=?)
        WHERE f.status='open' AND (f.assigned_user=? OR t.dept_code=?)
        ORDER BY CASE f.severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, f.id DESC
        LIMIT 50`, [uid, dept, uid, dept]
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
    if (!assignedTo(t, req.user)) {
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
    const mine = assignedTo(t, req.user);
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
        ? await tasks.buildVerification(c, t.id, { actor: actorOf(req), humanReview: true })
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
    const scopeAction = actionScopeWhere(req.user);
    const rows = await db.query(
      `SELECT a.* FROM ai_actions a
        WHERE (?::text IS NULL OR a.status=?::text) AND ${scopeAction.sql}
        ORDER BY a.id DESC LIMIT 200`,
      [req.query.status || null, req.query.status || null, ...scopeAction.params]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

// --- Orchestrator vong lap -------------------------------------------------
router.get('/ai/plans', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const scopePlan = planScopeWhere(req.user);
    const rows = await db.query(
      `SELECT p.* FROM ai_plans p WHERE ${scopePlan.sql} ORDER BY p.id DESC LIMIT 100`,
      scopePlan.params);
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
    const contextLib = require('../modules/ai/context');
    const sc = contextLib.scopeInfo(req.user);
    if (sc.denied) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong xac dinh duoc pham vi phong ban' });
    // Cung scope nhu /ai/intelligence: khong co duong doc toan doanh nghiep ngoai quyen.
    const signals = await diagnoseLib.collectSignals(db, sc);
    return ok(res, { ...(await diagnoseLib.diagnose(db, issue, signals)), scope: { level: sc.all ? 'enterprise' : 'department', depts: sc.all ? 'ALL' : sc.depts } });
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
    const scopeFallback = fallbackScopeWhere(req.user);
    const rows = await db.query(
      `SELECT f.* FROM ai_fallback f
        WHERE (?::text IS NULL OR f.status=?::text) AND ${scopeFallback.sql}
        ORDER BY CASE f.severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, f.id DESC LIMIT 200`,
      [req.query.status || null, req.query.status || null, ...scopeFallback.params]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/health', requirePerm('ai.agents.read'), async (req, res) => {
  try { return ok(res, await failover.health(null, req.user)); } catch (e) { return fail(res, e); }
});

// --- AI model service status (agent_svc /ai/status qua HTTP) ---------------
// ERP hien thi: AI san sang / degraded, model nao, circuit co mo khong.
// Khong bao gio tra key hay prompt; agent offline => degraded, khong 500.
router.get('/ai/model-status', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const data = await require('../common/agent-request').agentRequest('/ai/status', {
      key: require('../config').AGENT_INTERNAL_KEY, res, timeoutMs: 3000,
    });
    return ok(res, { ...data, reachable: true });
  } catch {
    // Degraded: van 200 de UI hien thi ro trang thai, khong pha Control Tower.
    return ok(res, {
      reachable: false, available: false, degraded: true,
      provider: 'openrouter', reason: 'agent_unavailable',
    });
  }
});

router.post('/ai/fallback/:id/takeover', requirePerm('ai.takeover'), async (req, res) => {
  try {
    const id = asNumericId(req.params.id);
    if (id == null) throw new AppError('VALIDATION', 'Mã tiếp quản không hợp lệ.', 400);
    const out = await tx((c) => failover.takeOver(c, id, req.user, req.body?.note || null));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/reconcile', requirePerm('ai.reconcile'), async (req, res) => {
  try { return ok(res, await failover.reconcile(req.body?.agent_key || null)); } catch (e) { return fail(res, e); }
});

// ===========================================================================
// V15 - ENTERPRISE INTELLIGENCE SURFACE
// Moi endpoint duoi day doc tu engine that (context/reasoning/decision/planning/
// replan/learning/business-graph) va deu scope theo nguoi xem.
// ===========================================================================

// --- Enterprise Context: trang thai doanh nghiep co provenance --------------
router.get('/ai/context', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const contextLib = require('../modules/ai/context');
    const depts = req.query.depts ? String(req.query.depts).split(',').map((x) => x.trim()).filter(Boolean) : null;
    // collectCached da enforce dept scope ben trong (enforceDept) => khong tu mo quyen.
    const ctx = await contextLib.collectCached(req.user, {
      depts, includeState: String(req.query.state || '1') !== '0',
      entity: req.query.entity_kind && req.query.entity_id ? { kind: req.query.entity_kind, id: Number(req.query.entity_id) } : null,
    });
    return ok(res, {
      axes: ctx.axes, scope: ctx.scope, fingerprint: ctx.fingerprint,
      company: ctx.company, departments: ctx.departments, employee: ctx.employee,
      entities: ctx.entities, temporal: ctx.temporal,
      state: ctx.state || null, provenance: ctx.provenance,
    });
  } catch (e) { return fail(res, e); }
});

// --- Intelligence Center: RCA + findings -----------------------------------
router.get('/ai/intelligence', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const issue = String(req.query.issue || 'revenue_drop');
    const reasoning = require('../modules/ai/reasoning');
    const contextLib = require('../modules/ai/context');
    // SCOPE THAT cua nguoi xem: khong co user nao "mac nhien" doc toan doanh nghiep.
    // resolveScope da xu ly role/policy (owner/ceo => all, manager/staff => dept).
    const sc = contextLib.scopeInfo(req.user);
    if (sc.denied) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong xac dinh duoc pham vi phong ban' });
    // Query param chi duoc THU HEP, khong duoc mo rong: depts phai nam trong scope.
    let depts = sc.all ? null : (sc.depts || []).slice(0, 12);
    if (req.query.depts) {
      const asked = String(req.query.depts).split(',').map((x) => x.trim()).filter(Boolean);
      for (const d of asked) require('../common/scope').enforceDept(req.user, d, 'depts');
      depts = asked.slice(0, 12);
    }
    const scopedState = await contextLib.enterpriseState(db, { sc: { ...sc, depts: depts || sc.depts || [] } });
    const rca = await reasoning.analyzeRootCause(db, issue, {
      state: scopedState, maxDomains: Math.min(Number(req.query.max_domains) || 6, 12), sc: { ...sc, depts: depts || sc.depts || [] },
    });
    // Findings da luu: ai_findings.plan_id -> ai_plans.id (KHONG phai ai_tasks.id).
    // Pham vi: cung mot quy tac fail-closed (findingScopeWhere) - finding khong
    // xac dinh duoc phong ban KHONG duoc hien.
    const spInt = scopeParams(req.user);
    const scopeFinding = findingScopeWhere(req.user, { alias: 'f' });
    const stored = spInt.all || spInt.inParams.length
      ? await db.query(`SELECT f.* FROM ai_findings f WHERE ${scopeFinding.sql} ORDER BY f.id DESC LIMIT 100`, scopeFinding.params)
      : [];
    return ok(res, { rca, summary: reasoning.explain(rca), stored, scope: rca.scope });
  } catch (e) { return fail(res, e); }
});

// --- Decision Center -------------------------------------------------------
router.get('/ai/decisions', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const scopeDecision = decisionScopeWhere(req.user, { alias: 'd' });
    const params = [...scopeDecision.params];
    const where = [scopeDecision.sql];
    if (req.query.status) { where.push('d.status=?'); params.push(String(req.query.status)); }
    if (req.query.needs_approval === '1') where.push("d.required_approval = TRUE AND d.status IN ('proposed','needs_human')");
    const rows = await db.query(
      `SELECT d.*, o.code AS objective_code, p.code AS plan_code
         FROM ai_decisions d
         LEFT JOIN ai_objectives o ON o.id=d.objective_id
         LEFT JOIN ai_plans p ON p.id=d.plan_id
        WHERE ${where.join(' AND ')} ORDER BY d.priority_score DESC, d.id DESC LIMIT 200`, params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/decisions/:id', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const d = await db.get('SELECT * FROM ai_decisions WHERE id=?', [req.params.id]);
    if (!d) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay decision' });
    assertAiScope(req.user, d.dept_code, `ai_decisions#${d.id}`);
    const findings = await db.query('SELECT * FROM ai_findings WHERE decision_id=? ORDER BY id', [d.id]);
    const plans = await db.query('SELECT id, code, title, status, revision FROM ai_plans WHERE decision_id=? ORDER BY id', [d.id]);
    return ok(res, { decision: d, findings, plans });
  } catch (e) { return fail(res, e); }
});

// Nguoi co tham quyen chap nhan / tu choi. Khong cho client tu nang governance.
router.post('/ai/decisions/:id/decide', requirePerm('ai.takeover'), async (req, res) => {
  try {
    const decision = require('../modules/ai/decision');
    const out = await tx((c) => decision.decide(c, Number(req.params.id), {
      user: req.user, decision: req.body?.decision, note: req.body?.note || null,
    }));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// --- Objectives & Plans ----------------------------------------------------
router.get('/ai/objectives', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const scopeObjective = objectiveScopeWhere(req.user);
    const rows = await db.query(`SELECT * FROM ai_objectives o WHERE ${scopeObjective.sql} ORDER BY o.id DESC LIMIT 100`, scopeObjective.params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.post('/ai/objectives', requirePerm('ai.tasks.write'), async (req, res) => {
  try {
    const planning = require('../modules/ai/planning');
    const b = req.body || {};
    if (!b.title) return fail(res, { status: 400, code: 'VALIDATION', message: 'Thieu title' });
    if (b.dept_code) require('../common/scope').enforceDept(req.user, b.dept_code, 'dept_code');
    const out = await tx((c) => planning.createObjective(c, {
      title: b.title, scope: b.scope || null, dept_code: b.dept_code || null, horizon: b.horizon || 'tactical',
      key_results: b.key_results || [], target_date: b.target_date || null, owner_user: b.owner_user || req.user.id,
    }));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// Execution Center: plan + task + dependency that.
router.get('/ai/plans/:id/execution', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const p = await db.get('SELECT * FROM ai_plans WHERE id=?', [req.params.id]);
    if (!p) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay plan' });
    assertAiScope(req.user, p.dept_code, `ai_plans#${p.id}`);
    const tasksOfPlan = await db.query(
      `SELECT id, code, objective, status, assignee_agent, assignee_user, dept_code, priority, sla_due_at, created_at
         FROM ai_tasks WHERE plan_id=? ORDER BY id`, [p.id]);
    const ids = tasksOfPlan.map((t) => Number(t.id));
    const deps = ids.length
      ? await db.query(`SELECT task_id, depends_on FROM ai_task_deps WHERE task_id IN (${ids.map(() => '?').join(',')}) OR depends_on IN (${ids.map(() => '?').join(',')})`,
        [...ids, ...ids])
      : [];
    const revisions = await db.query('SELECT * FROM ai_plan_revisions WHERE plan_id=? ORDER BY id', [p.id]);
    return ok(res, { plan: p, tasks: tasksOfPlan, dependencies: deps, revisions });
  } catch (e) { return fail(res, e); }
});

// --- Replanning ------------------------------------------------------------
router.get('/ai/plans/:id/health', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const replan = require('../modules/ai/replan');
    const p = await db.get('SELECT * FROM ai_plans WHERE id=?', [req.params.id]);
    if (!p) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay plan' });
    assertAiScope(req.user, p.dept_code, `ai_plans#${p.id}`);
    return ok(res, { health: await replan.planHealth(db, p.id), triggers: await replan.detectTriggers(db, p), replan_count: await replan.replanCount(db, p.id) });
  } catch (e) { return fail(res, e); }
});

router.post('/ai/plans/:id/replan', requirePerm('ai.orchestrate'), async (req, res) => {
  try {
    const db = require('../common/db');
    const replan = require('../modules/ai/replan');
    const p = await db.get('SELECT * FROM ai_plans WHERE id=?', [req.params.id]);
    if (!p) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay plan' });
    assertAiScope(req.user, p.dept_code, `ai_plans#${p.id}`);
    const out = await tx((c) => replan.replan(c, p.id, { trigger: req.body?.trigger || 'manual', reason: req.body?.reason || 'Nguoi dieu phoi yeu cau', actor: actorOf(req) }));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// --- Learning Center -------------------------------------------------------
router.get('/ai/learning/metrics', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const learning = require('../modules/ai/learning');
    const contextLib = require('../modules/ai/context');
    const sc = contextLib.scopeInfo(req.user);
    if (sc.denied) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong xac dinh duoc pham vi phong ban' });
    // Scope: chi so hoc cua phong ban nguoi xem (owner/ceo => toan doanh nghiep).
    return ok(res, await learning.metrics(null, { sc }));
  } catch (e) { return fail(res, e); }
});

// --- Business Knowledge Graph ---------------------------------------------
router.get('/ai/graph/neighbors', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    if (!req.query.node_type || !req.query.node_key) return fail(res, { status: 400, code: 'VALIDATION', message: 'Thieu node_type/node_key' });
    const graph = require('../modules/ai/business-graph');
    const contextLib = require('../modules/ai/context');
    const sc = contextLib.scopeInfo(req.user);
    if (sc.denied) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong xac dinh duoc pham vi phong ban' });
    // Scope duoc enforce ben trong neighbors() (fail-closed, 403 neu node ngoai pham vi).
    return ok(res, await graph.neighbors({
      nodeType: String(req.query.node_type), nodeKey: String(req.query.node_key),
      depth: Math.min(Number(req.query.depth) || 1, 3), limit: Math.min(Number(req.query.limit) || 50, 200), sc,
    }));
  } catch (e) { return fail(res, e); }
});

router.get('/ai/graph/stats', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const contextLib = require('../modules/ai/context');
    const sc = contextLib.scopeInfo(req.user);
    if (sc.denied) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Khong xac dinh duoc pham vi phong ban' });
    return ok(res, await require('../modules/ai/business-graph').stats({ sc }));
  } catch (e) { return fail(res, e); }
});

// Sync ghi du lieu nguon -> graph: chi nguoi dieu phoi toan cuc.
router.post('/ai/graph/sync', requirePerm('ai.orchestrate'), async (req, res) => {
  try {
    if (scopeParams(req.user).all !== true) {
      return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Chi nguoi dieu phoi toan cuc duoc dong bo graph' });
    }
    return ok(res, await require('../modules/ai/business-graph').syncIncremental({
      staleHours: Number(req.body?.stale_hours) || 24,
      ...(req.body?.full ? { since: null } : {}),
    }));
  } catch (e) { return fail(res, e); }
});

// --- Agent contracts (AI Workforce Center) --------------------------------
router.get('/ai/agents/:key/contract', requirePerm('ai.agents.read'), async (req, res) => {
  try {
    const a = registry.getAgent(req.params.key);
    if (!a) return fail(res, { status: 404, code: 'NOT_FOUND', message: 'Khong tim thay agent' });
    if (!canAccessAgent(req.user, a)) return fail(res, { status: 403, code: 'FORBIDDEN', message: 'Agent ngoai pham vi phong ban cua ban' });
    const status = (await orchestrator.agentStatus(null, req.user)).find((x) => x.key === a.key) || null;
    return ok(res, { contract: registry.agentContract(a.key), status });
  } catch (e) { return fail(res, e); }
});

router.get('/ai/events', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const scopeEvent = deptScopeWhere(req.user, { column: 'e.dept_code' });
    const rows = await db.query(`SELECT e.* FROM ai_events e WHERE ${scopeEvent.sql} ORDER BY e.id DESC LIMIT 200`, scopeEvent.params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

router.get('/ai/learnings', requirePerm('ai.tasks.read'), async (req, res) => {
  try {
    const db = require('../common/db');
    const scopeLearning = learningScopeWhere(req.user, { alias: 'l' });
    const rows = await db.query(
      `SELECT l.* FROM ai_learnings l WHERE ${scopeLearning.sql} ORDER BY l.id DESC LIMIT 100`,
      scopeLearning.params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});

module.exports = router;

