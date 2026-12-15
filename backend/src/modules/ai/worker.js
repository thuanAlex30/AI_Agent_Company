'use strict';
// worker.js — EXECUTE/VERIFY cua vong lap dieu hanh: task da giao duoc THUC THI
// qua Tool Execution Gateway roi XAC MINH tu du lieu that truoc khi dong.
//
// Danh tinh thuc thi (P0-04) — khong bao gio do model tu dat:
//   - Uu tien nguoi duoc uy quyen cua task (`assignee_user` = delegated identity):
//     quyen RBAC, pham vi va han muc deu la cua NGUOI do.
//   - Neu task chi co agent (khong co nguoi uy quyen) => AI KHONG tu mo quyen:
//     mo hang doi nguoi (ai_fallback) de nguoi co tham quyen thuc thi, task giu nguyen.
//   - Bien moi truong AI_EXECUTOR_USER chi duoc dung khi QUAN TRI he thong cau hinh
//     tuong minh (van qua day du policy: RBAC, pham vi, han muc, Level 3).
//
// CLAIM/LEASE (P1):
//   - Moi task duoc CLAIM bang UPDATE co dieu kien (chi 1 worker thang) + lease
//     `claim_expires_at`; worker chet => lease het han => worker khac tiep tuc.
//   - Retry co gioi han + backoff (`attempts`, `next_retry_at`); het luot => fallback.
//   - Khong chay lai hanh dong da thuc thi (gateway idempotent theo key on dinh).
//
// Khong: khong danh dau task 'completed' khi chua xac minh; khong tu tang muc tu chu.

const os = require('os');
const db = require('../../common/db');
const logger = require('../../common/logger');
const gateway = require('./gateway');
const tasks = require('./tasks');

const RUNNABLE = "('assigned','accepted','in_progress')";
const LEASE_MINUTES = Number(process.env.AI_TASK_LEASE_MINUTES || 10);
const MAX_ATTEMPTS = Number(process.env.AI_TASK_MAX_ATTEMPTS || 3);
const INSTANCE = `${os.hostname()}:${process.pid}`;

function parseInstructions(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

/** Nguoi uy quyen thuc thi cho task (khong bao gio lay tu payload do AI sinh). */
async function executorFor(task) {
  if (task.assignee_user) {
    const u = await db.get('SELECT id, username, role, employee_code, account_status FROM users WHERE id=?', [task.assignee_user]);
    if (u && String(u.account_status || 'active') === 'active') {
      const emp = u.employee_code ? await db.get('SELECT dept_code, status FROM employees WHERE code=?', [u.employee_code]) : null;
      // Nhan su da nghi van co the con tai khoan: khong uy quyen side effect.
      if (emp && String(emp.status || '') === 'off') {
        return { invalid: true, reason: `nguoi duoc giao ${u.username} da nghi viec`, assignee_user: Number(u.id) };
      }
      return { id: u.id, username: u.username, role: u.role, dept_code: emp ? emp.dept_code : null };
    }
    // Task DA giao cho 1 nguoi cu the nhung nguoi do khong con hop le:
    // KHONG duoc tu doi sang identity khac (ke ca AI_EXECUTOR_USER hay admin).
    // Tra invalid de worker dua sang nguoi xu ly co audit, khong thuc thi side effect.
    return {
      invalid: true,
      reason: u ? `nguoi duoc giao ${u.username} khong con active` : `assignee_user ${task.assignee_user} khong ton tai`,
      assignee_user: Number(task.assignee_user),
    };
  }
  const configured = Number(process.env.AI_EXECUTOR_USER || 0);
  if (Number.isInteger(configured) && configured > 0) {
    const u = await db.get('SELECT id, username, role, employee_code, account_status FROM users WHERE id=?', [configured]);
    if (u && String(u.account_status || 'active') === 'active') {
      const emp = u.employee_code ? await db.get('SELECT dept_code FROM employees WHERE code=?', [u.employee_code]) : null;
      return { id: u.id, username: u.username, role: u.role, dept_code: emp ? emp.dept_code : null };
    }
  }
  return null;
}

/** Da co muc fallback dang mo cho task nay chua (chong mo trung khi quet lap lai). */
async function hasOpenFallback(taskId) {
  const row = await db.get("SELECT id FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over') LIMIT 1", [taskId]);
  return !!row;
}

/**
 * CLAIM nguyen tu 1 task: chi worker nao UPDATE duoc dong (status con mo va
 * lease da het/chua co) moi duoc chay. Tra null neu worker khac dang giu.
 */
async function claimTask(id) {
  const until = new Date(Date.now() + LEASE_MINUTES * 60000).toISOString();
  const r = await db.run(
    `UPDATE ai_tasks SET claimed_by=?, claim_expires_at=?, attempts=COALESCE(attempts,0)+1, updated_at=?
      WHERE id=? AND status IN ${RUNNABLE}
        AND (claim_expires_at IS NULL OR claim_expires_at < ?)
        AND (next_retry_at IS NULL OR next_retry_at <= ?)
        -- V15: khong claim khi dependency bat buoc chua xong (kiem tra lai trong
        -- chinh cau lenh de 2 worker khong chen qua khe).
        AND NOT EXISTS (
          SELECT 1 FROM ai_task_deps d JOIN ai_tasks dep ON dep.id=d.depends_on
           WHERE d.task_id=ai_tasks.id AND dep.status NOT IN ('completed','cancelled')
        )`,
    [INSTANCE, until, new Date().toISOString(), id, new Date().toISOString(), new Date().toISOString()]
  );
  if (!Number(r?.changes || 0)) return null;
  return db.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
}

async function releaseClaim(id) {
  await db.run('UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL WHERE id=?', [id]);
}

/**
 * Ghi nhan loi: retry co backoff den max, het luot => fallback cho nguoi
 * (khong de task ket trong in_progress, khong retry vo han).
 */
async function noteFailure(task, reason, { retryable = true } = {}) {
  const attempts = Number(task.attempts || 1);
  const msg = String(reason || '').slice(0, 500);
  if (retryable && attempts < MAX_ATTEMPTS) {
    const backoffMin = Math.min(60, Math.pow(2, attempts)); // 2, 4, 8... phut
    const next = new Date(Date.now() + backoffMin * 60000).toISOString();
    await db.run(
      "UPDATE ai_tasks SET status=CASE WHEN status='in_progress' THEN 'assigned' ELSE status END, next_retry_at=?, last_error=?, claimed_by=NULL, claim_expires_at=NULL, updated_at=? WHERE id=?",
      [next, msg, new Date().toISOString(), task.id]
    );
    return { retry_at: next, attempts };
  }
  await db.run('UPDATE ai_tasks SET last_error=?, claimed_by=NULL, claim_expires_at=NULL, updated_at=? WHERE id=?',
    [msg, new Date().toISOString(), task.id]);
  if (!(await hasOpenFallback(task.id))) {
    await db.run(
      "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,'high','open',?)",
      [task.id, task.assignee_agent, `Task that bai sau ${attempts} lan: ${msg}`.slice(0, 400),
        JSON.stringify({ last_error: msg, attempts }).slice(0, 3000)]
    );
  }
  // Dua task sang trang thai nguoi xu ly. Thu 'escalated' truoc (hop le tu
  // assigned/accepted/queued/blocked...), neu state machine khong cho thi 'failed'.
  for (const st of ['escalated', 'failed']) {
    try {
      await tasks.transition(db, task.id, st, { actor: 'worker', actorType: 'system', note: `het luot thu lai: ${msg}`.slice(0, 300) });
      break;
    } catch (e) { logger.warn('worker escalate fail', { task: task.id, to: st, msg: String(e.message).slice(0, 150) }); }
  }
  return { fallback: true, attempts };
}

/**
 * Thuc thi 1 task. Tra {task_id, code, status, action_id?, verification?, reason?}.
 */
async function runTask(task) {
  const ins = parseInstructions(task.instructions);
  const tool = ins && ins.tool ? String(ins.tool) : null;
  const args = (ins && ins.args && typeof ins.args === 'object') ? ins.args : {};

  // Task khong mang hanh dong cu the (viec phan tich / con nguoi xu ly):
  // khong doan bua, khong dong.
  if (!tool) return { task_id: task.id, code: task.code, status: 'skipped', reason: 'task khong co tool de thuc thi' };

  const actor = await executorFor(task);
  if (actor && actor.invalid) {
    // Task da giao cho 1 nguoi cu the nhung nguoi do khong con hop le:
    // KHONG doi sang identity khac, KHONG lay quyen admin, KHONG chay side effect.
    // Ghi fallback co audit + chuyen sang cho nguoi xu ly lai.
    await db.tx(async (c) => {
      if (!(await hasOpenFallback(task.id))) {
        await c.run(
          "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,'high','open',?)",
          [task.id, task.assignee_agent, `Nguoi duoc giao khong con hop le: ${actor.reason}`.slice(0, 400),
            JSON.stringify({ tool, assignee_user: actor.assignee_user, need: 'reassign_or_takeover' }).slice(0, 3000)]
        );
      }
      await c.run(
        'INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
        [task.id, task.status, task.status, 'worker', 'system',
          `Khong thuc thi: ${actor.reason} — can nguoi xu ly lai`.slice(0, 300)]
      );
      await c.run('UPDATE ai_tasks SET last_error=?, claimed_by=NULL, claim_expires_at=NULL, updated_at=? WHERE id=?',
        [String(actor.reason).slice(0, 500), new Date().toISOString(), task.id]);
    });
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: actor.reason };
  }
  if (!actor) {
    // Khong co danh tinh uy quyen => KHONG tu mo quyen. Chuyen cho nguoi.
    if (!(await hasOpenFallback(task.id))) {
      await db.tx(async (c) => {
        await c.run(
          "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,'high','open',?)",
          [task.id, task.assignee_agent, `Can nguoi co tham quyen thuc thi ${tool} (task ${task.code})`,
            JSON.stringify({ tool, args, need: 'delegated_identity' }).slice(0, 3000)]
        );
      });
    }
    await releaseClaim(task.id);
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: 'thieu danh tinh uy quyen' };
  }

  // Task dang mo => bat dau lam viec (state machine: assigned/accepted -> in_progress).
  if (task.status !== 'in_progress') {
    task = await tasks.transition(db, task.id, 'in_progress', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: `worker bat dau: ${tool}`,
    });
  }

  // CRASH RECOVERY: neu action da thuc thi (worker chet truoc verification),
  // KHONG goi tool lan 2. gateway se dedupe, nhung o day ta chuyen thang sang
  // verification de tranh tang attempts that bai va tranh side effect trung.
  const prior = await db.get(
    "SELECT id FROM ai_actions WHERE task_id=? AND tool=? AND status='executed' AND idempotency_key=? LIMIT 1",
    [task.id, tool, `task:${task.id}:${tool}`]);
  if (prior) {
    // Worker chet giua action va verification: KHONG goi tool lan 2 (side effect
    // trung). Chuyen thang sang verification doc lai DB.
    logger.info('worker resume verification after prior execution', { task: task.id, action: prior.id });
    task = await tasks.transition(db, task.id, 'verification_pending', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai',
      note: `phuc hoi sau crash: action ${prior.id} da thuc thi, khong thuc thi lai`,
    });
  }

  const out = prior
    ? { ok: true, actionId: prior.id, verification: { verified: true } }
    : await gateway.execute({
      agentKey: task.assignee_agent || 'orchestrator',
      tool,
      args,
      taskId: task.id,
      actor,
      idempotencyKey: `task:${task.id}:${tool}`,
    });

  if (!out.ok) {
    // Bi chan boi policy / can nguoi: KHONG danh dau that bai gia, de hang doi nguoi.
    await releaseClaim(task.id);
    if (out.status === 'denied' && !out.requiresHuman) {
      // Bi tu choi vi quyen/du lieu => khong retry mu quang (se lap vo ich).
      await db.run('UPDATE ai_tasks SET last_error=?, updated_at=? WHERE id=?', [String(out.reason || '').slice(0, 500), new Date().toISOString(), task.id]);
    }
    return { task_id: task.id, code: task.code, status: out.status, reason: out.reason };
  }

  // VERIFY: luon doc lai DB thong qua verification_method da luu trong task.
  // Khong tin output tool, khong tin `verified` do AI/gateway khai (gateway chi
  // kiem tra ton tai ban ghi, khong chung minh nghiep vu da xong).
  const vmethod = String(task.verification_method || '');
  const { VERIFIERS } = require('./verification');
  if (!vmethod || !VERIFIERS.has(vmethod)) {
    await releaseClaim(task.id);
    await noteFailure(task, 'task khong co verification_method hop le — tu choi xac minh', { retryable: false });
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: 'khong_co_verification_method' };
  }
  if (!prior && task.status !== 'verification_pending') {
    await tasks.transition(db, task.id, 'verification_pending', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: 'da thuc thi, cho xac minh DB',
    });
  }
  let done;
  let verification;
  try {
    verification = await tasks.buildVerification(db, task.id, { actor });
    done = await tasks.transition(db, task.id, 'completed', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai',
      note: `xac minh tu DB: ${verification.method}`, verification,
    });
  } catch (e) {
    const isDbError = e.code === 'VERIFICATION_DB_ERROR';
    const outcome = String(e.details?.verification?.outcome || '');
    // APPROVAL PENDING: chua co quyet dinh => KHONG duoc completed, nhung cung
    // khong phai loi: giu nguyen trang thai cho nguoi duyet, khong dot attempts
    // va khong day sang fallback (se retry vo han / leo thang sai).
    if (outcome === 'pending') {
      await releaseClaim(task.id);
      await db.run('UPDATE ai_tasks SET last_error=?, updated_at=? WHERE id=?',
        ['dang cho quyet dinh phe duyet', new Date().toISOString(), task.id]);
      return { task_id: task.id, code: task.code, status: 'awaiting_approval', action_id: out.actionId, reason: 'cho_phe_duyet' };
    }
    // APPROVAL REJECTED: terminal outcome rieng. Khong retry vo han.
    if (outcome === 'rejected') {
      await releaseClaim(task.id);
      await db.run('UPDATE ai_tasks SET last_error=?, updated_at=? WHERE id=?',
        ['phe duyet bi tu choi', new Date().toISOString(), task.id]);
      await noteFailure(task, 'phe duyet bi tu choi', { retryable: false });
      return { task_id: task.id, code: task.code, status: 'rejected', action_id: out.actionId, reason: 'da_bi_tu_choi' };
    }
    await releaseClaim(task.id);
    const r = await noteFailure({ ...task, attempts: Number(task.attempts || 0) },
      isDbError ? `verification_error: ${e.message}` : e.message,
      { retryable: true });
    return {
      task_id: task.id, code: task.code,
      status: isDbError ? 'verification_error' : 'verification_failed',
      action_id: out.actionId, reason: String(e.message).slice(0, 200), ...r,
    };
  }
  await db.run(
    'INSERT INTO ai_learnings(plan_id,task_id,outcome,actual,notes) VALUES(?,?,?,?,?)',
    [task.plan_id || null, task.id, 'success', JSON.stringify({ action_id: out.actionId, verified: true }).slice(0, 4000),
      `Hoan thanh ${tool} va xac minh tu DB (${vmethod})`]
  );
  await releaseClaim(task.id);
  return { task_id: task.id, code: task.code, status: done.status, action_id: out.actionId, verification: verification, method: vmethod };
}

/**
 * Thu hoi lease het han cua worker da chet: task quay ve trang thai cho chay lai
 * (khong de ket `in_progress` mai mai). Khong lay viec nguoi da tiep quan.
 */
async function reclaimExpiredLeases() {
  const now = new Date().toISOString();
  const r = await db.run(
    `UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL, status=CASE WHEN status='in_progress' THEN 'assigned' ELSE status END, updated_at=?
      WHERE claim_expires_at IS NOT NULL AND claim_expires_at < ?
        AND status IN ${RUNNABLE}
        AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=ai_tasks.id AND f.status IN ('open','taken_over'))`,
    [now, now]
  );
  return { reclaimed: Number(r?.changes || 0) };
}

/** 1 vong: chay toi da `limit` task dang mo (goi tu cron hoac API). */
async function runOnce({ limit = 10 } = {}) {
  const reclaim = await reclaimExpiredLeases();
  const candidates = await db.query(
    `SELECT id FROM ai_tasks WHERE status IN ${RUNNABLE} AND assignee_agent IS NOT NULL
       AND (claim_expires_at IS NULL OR claim_expires_at < ?)
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
       -- V15: dependency bat buoc phai xong (completed/cancelled) truoc khi chay.
       AND NOT EXISTS (
         SELECT 1 FROM ai_task_deps d JOIN ai_tasks dep ON dep.id=d.depends_on
          WHERE d.task_id=ai_tasks.id AND dep.status NOT IN ('completed','cancelled')
       )
      ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, id
      LIMIT ${Math.min(Math.max(Number(limit) || 10, 1), 50)}`,
    [new Date().toISOString(), new Date().toISOString()]
  );
  const results = [];
  const planIds = new Set();
  for (const cand of candidates) {
    // Claim truoc khi chay: 2 worker dong thoi khong the cung thuc thi 1 task.
    const t = await claimTask(cand.id);
    if (!t) continue;
    if (t.plan_id) planIds.add(Number(t.plan_id));
    try {
      const r = await runTask(t);
      // Gan plan_id de vong replanning biet plan nao vua that bai (khong doan).
      results.push({ ...r, plan_id: t.plan_id || null });
    } catch (e) {
      logger.error('ai task worker fail', { task: t.id, msg: String(e.message).slice(0, 300) });
      try { await noteFailure(t, e.message, { retryable: true }); } catch (e2) { await releaseClaim(t.id).catch(() => {}); void e2; }
      results.push({ task_id: t.id, code: t.code, status: 'error', reason: String(e.message).slice(0, 200), plan_id: t.plan_id || null });
    }
  }
  // Plan khong duoc "running" mai: dong theo trang thai THAT cua cac task con.
  const settled = [];
  for (const planId of planIds) {
    try {
      const st = await require('./orchestrator').reconcilePlanStatus(db, planId);
      if (st) settled.push({ plan_id: planId, status: st });
    } catch (e) { logger.warn('reconcile plan fail', { plan: planId, msg: String(e.message).slice(0, 150) }); }
  }

  // REPLANNING: chi danh gia cac plan VUA co task loi/bi chan trong vong nay,
  // khong quet toan bo plan moi nhip (tranh vong lap thuc thi <-> replan).
  const replanned = [];
  const failedPlanIds = new Set(results
    .filter((r) => ['error', 'unverified', 'failed', 'needs_human'].includes(String(r.status)))
    .map((r) => Number(r.plan_id)).filter(Boolean));
  if (failedPlanIds.size) {
    const replan = require('./replan');
    for (const planId of failedPlanIds) {
      try {
        const plan = await db.get('SELECT * FROM ai_plans WHERE id=?', [planId]);
        // 'failed' cung phai duoc replan: do chinh la plan vua that bai (co the
        // reconcile vua dong no o tren). Plan da xong/huy thi khong.
        if (!plan || !['running', 'needs_human', 'failed', 'proposed'].includes(String(plan.status))) continue;
        // Chua co ban sua nao cho plan nay => tranh tao trung khi worker chay lai.
        const child = await db.get('SELECT id FROM ai_plans WHERE parent_plan_id=? LIMIT 1', [planId]);
        if (child) continue;
        const triggers = await replan.detectTriggers(db, plan);
        // Loi ha tang tam thoi (system) da co retry/backoff o noteFailure: khong replan.
        const real = triggers.filter((t) => t.trigger !== 'resource_unavailable' || plan.status === 'running');
        if (!real.length) continue;
        const r = await db.tx((c) => replan.replan(c, planId, { trigger: real[0].trigger, reason: real[0].detail, actor: { id: null, username: 'worker', role: 'system' } }));
        replanned.push({ plan_id: planId, trigger: real[0].trigger, ...r, plan: undefined });
      } catch (e) { logger.warn('worker replan fail', { plan: planId, msg: String(e.message).slice(0, 150) }); }
    }
  }
  return { claimed: results.length, reclaimed: reclaim.reclaimed, results, plans_settled: settled, replanned };
}

module.exports = { runOnce, runTask, executorFor, parseInstructions, claimTask, reclaimExpiredLeases, LEASE_MINUTES, MAX_ATTEMPTS };
