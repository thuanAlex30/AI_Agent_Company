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
const { AppError } = require('../../common/errors');
const gateway = require('./gateway');
const tasks = require('./tasks');

const RUNNABLE = "('assigned','accepted','in_progress','verification_pending')";
const LEASE_MINUTES = Math.min(60, Math.max(0.05, Number(process.env.AI_TASK_LEASE_MINUTES) || 10));
const MAX_ATTEMPTS = Math.min(100, Math.max(1, Math.trunc(Number(process.env.AI_TASK_MAX_ATTEMPTS)) || 3));
const LIVE_FENCE = ' AND claimed_by=? AND claim_generation=? AND claim_expires_at > clock_timestamp()';
const INSTANCE = `${os.hostname()}:${process.pid}`;

// FENCING (V17.957 · F-01/F-06): moi ghi cua worker phai chung minh "toi van la
// chu claim". `claim_generation` tang don dieu moi lan claim; worker cu giu
// generation cu => khong the ghi de trang thai cua worker moi.
function fenceOf(task) {
  if (!task?.claimed_by || task.claim_generation == null || !Number.isSafeInteger(Number(task.claim_generation))) return null;
  return { owner: String(task.claimed_by), generation: Number(task.claim_generation) };
}

function isStaleError(e) {
  return Boolean(e && (e.code === 'STALE_CLAIM' || (e.code === 'CONFLICT' && /fencing|worker khac/i.test(String(e.message || '')))));
}

/** Ghi nhan mot lan worker cu co ghi bi tu choi (khong doi state, chi dem + log). */
async function markStale(task, what) {
  const f = fenceOf(task);
  try {
    await db.run('UPDATE ai_tasks SET stale_attempts=COALESCE(stale_attempts,0)+1 WHERE id=?', [task.id]);
  } catch { /* best-effort */ }
  logger.warn('worker stale write bi chan (fencing)', {
    task: task.id, what, owner: f ? f.owner : null, generation: f ? f.generation : null, instance: INSTANCE,
  });
}

/**
 * Chay 1 viec dai trong khi van gia han lease (F-06).
 *
 * Heartbeat chi thanh cong khi owner + generation con dung; mat quyen so huu thi
 * dung gia han va danh dau `lost` de caller biet ket qua khong con dang tin.
 * Interval nho hon lease (1/3) de tre mang ngan khong lam mat lease.
 */
async function withLeaseHeartbeat(task, fn) {
  const intervalMs = Math.max(1000, Math.floor((LEASE_MINUTES * 60000) / 3));
  const state = { lost: false, renewing: null };
  const timer = setInterval(() => {
    if (state.lost || state.renewing) return;
    state.renewing = heartbeat(task).then((ok) => { if (!ok) state.lost = true; })
      .catch(() => { state.lost = true; }).finally(() => { state.renewing = null; });
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  let out;
  try {
    out = await fn();
  } finally {
    clearInterval(timer);
    await state.renewing;
  }
  return { out, lost: state.lost };
}

/** UPDATE co fence: chi thanh cong khi owner + generation con dung. */
async function fencedRun(task, sql, params, c = db) {
  const f = fenceOf(task);
  if (!f) return { changes: 0, noFence: true };
  return c.run(sql + LIVE_FENCE, [...params, f.owner, f.generation]);
}

async function stillOwner(task) {
  const f = fenceOf(task);
  if (!f) return false;
  return !!await db.get(
    `SELECT id FROM ai_tasks WHERE id=? AND status IN ${RUNNABLE}${LIVE_FENCE}
       AND NOT EXISTS (SELECT 1 FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over'))`,
    [task.id, f.owner, f.generation, task.id]);
}

// A failed final fence must roll back the task event, fallback and learning too.
async function finishClaim(c, task) {
  const r = await fencedRun(task,
    'UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL WHERE id=?', [task.id], c);
  if (!r.changes) throw new AppError('STALE_CLAIM', 'Worker da het lease', 409);
}

async function fencedTransition(task, to, opts = {}) {
  return db.tx(async (c) => {
    const fence = fenceOf(task);
    await tasks.lockWorkerClaim(c, task.id, fence);
    const next = await tasks.transition(c, task.id, to, opts);
    await tasks.lockWorkerClaim(c, task.id, fence);
    return next;
  });
}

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
        return { invalid: true, reason: `nguoi duoc giao ${u.username} da nghi viec`, assignee_user: u.id };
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
  const configured = db.asNumericId(process.env.AI_EXECUTOR_USER);
  if (Number.isSafeInteger(configured) && configured > 0) {
    const u = await db.get('SELECT id, username, role, employee_code, account_status FROM users WHERE id=?', [configured]);
    if (u && String(u.account_status || 'active') === 'active') {
      const emp = u.employee_code ? await db.get('SELECT dept_code, status FROM employees WHERE code=?', [u.employee_code]) : null;
      if (emp?.status === 'off') return null;
      return { id: u.id, username: u.username, role: u.role, dept_code: emp ? emp.dept_code : null };
    }
  }
  return null;
}

/**
 * CLAIM nguyen tu 1 task: chi worker nao UPDATE duoc dong (status con mo va
 * lease da het/chua co) moi duoc chay. Tra null neu worker khac dang giu.
 *
 * FENCING (F-01): moi claim thanh cong TANG `claim_generation`. Gia tri nay la
 * token cua lan chiem huu nay; moi ghi sau do phai kem token (xem fencedRun).
 * Khong reset ve 0 khi release/retry => token luon don dieu.
 */
async function claimTask(id, { executable = false } = {}) {
  return db.get(
    `UPDATE ai_tasks SET claimed_by=?, claim_expires_at=clock_timestamp() + ? * INTERVAL '1 minute', lease_heartbeat_at=clock_timestamp(), claim_generation=COALESCE(claim_generation,0)+1,
            attempts=COALESCE(attempts,0)+1, updated_at=NOW()
      WHERE id=? AND status IN ${RUNNABLE}
        ${executable ? "AND assignee_agent IS NOT NULL AND verification_method IS DISTINCT FROM 'human:evidence'" : ''}
        -- V19.3: task co human fallback DANG MO khong duoc worker claim lai
        -- (tranh hot loop: tao fallback -> retry -> tao fallback ...).
        AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=ai_tasks.id AND f.status IN ('open','taken_over'))
        -- F-06: so sanh han lease bang dong ho DB, khong bang dong ho worker.
        AND (claim_expires_at IS NULL OR claim_expires_at < NOW())
        AND (next_retry_at IS NULL OR next_retry_at <= NOW())
        -- V15: khong claim khi dependency bat buoc chua xong (kiem tra lai trong
        -- chinh cau lenh de 2 worker khong chen qua khe).
        AND NOT EXISTS (
          SELECT 1 FROM ai_task_deps d JOIN ai_tasks dep ON dep.id=d.depends_on
           WHERE d.task_id=ai_tasks.id AND dep.status NOT IN ('completed','cancelled')
        ) RETURNING *`,
    [INSTANCE, LEASE_MINUTES, id]
  );
}

/**
 * Gia han lease khi task con chay lau (F-06).
 *
 * Chi thanh cong khi owner + generation con dung VA lease chua het han:
 * worker da bi claim lai hoac da tre qua han thi KHONG duoc tu gia han
 * (nen khong the giu task vinh vien). So sanh han bang dong ho DB (NOW()),
 * khong phu thuoc dong ho cua worker.
 */
async function heartbeat(task) {
  const f = fenceOf(task);
  if (!f) return false;
  const r = await db.run(
    `UPDATE ai_tasks SET claim_expires_at=clock_timestamp() + ? * INTERVAL '1 minute',
            lease_heartbeat_at=clock_timestamp(), updated_at=clock_timestamp()
      WHERE id=? AND status IN ${RUNNABLE}${LIVE_FENCE}
       AND NOT EXISTS (SELECT 1 FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over'))`,
    [LEASE_MINUTES, task.id, f.owner, f.generation, task.id]
  );
  if (!Number(r?.changes || 0)) { await markStale(task, 'heartbeat'); return false; }
  return true;
}

/**
 * Nha claim cua CHINH worker nay. Worker cu (generation da doi) khong duoc xoa
 * claim cua worker moi.
 */
async function releaseClaim(id, task = null) {
  // Khong co task => KHONG duoc phep ghi. V19.3: duong goi cu `releaseClaim(id)`
  // tung xoa claimed_by CUA WORKER KHAC (vi khong kem owner/generation) — day la
  // lo hong fencing. Moi caller phai truyen task dang giu claim cua chinh no.
  if (!task || String(task.id) !== String(id)) return false;
  const r = await fencedRun(task, 'UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL WHERE id=?', [id]);
  if (!Number(r?.changes || 0)) { await markStale(task, 'release'); return false; }
  return true;
}

/** Retry or escalate atomically, including the fenced release. */
async function noteFailure(task, reason, { retryable = true } = {}) {
  const msg = logger.redactMeta(String(reason || '')).slice(0, 500);
  try {
    return await db.tx(async (c) => {
      const current = await tasks.lockWorkerClaim(c, task.id, fenceOf(task));
      const attempts = Number(current.attempts || 1);
      if (retryable && attempts < MAX_ATTEMPTS) {
        const delay = Math.min(60, 2 ** attempts);
        if (current.status === 'verification_pending') {
          await tasks.transition(c, task.id, 'in_progress', { actor: 'worker', actorType: 'system', note: 'retry verification' });
        }
        const row = await c.get(
          `UPDATE ai_tasks SET status='assigned', next_retry_at=clock_timestamp() + ? * INTERVAL '1 minute',
                  last_error=?, updated_at=clock_timestamp() WHERE id=? RETURNING next_retry_at`,
          [delay, msg, task.id]);
        const from = current.status === 'verification_pending' ? 'in_progress' : current.status;
        if (from !== 'assigned') {
          await c.run(
            "INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,'assigned','worker','system',?)",
            [task.id, from, `retry after ${delay} minutes`]);
        }
        await finishClaim(c, task);
        return { retry_at: row.next_retry_at, attempts };
      }
      await c.run('UPDATE ai_tasks SET last_error=? WHERE id=?', [msg, task.id]);
      await tasks.openFallbackOnce(c, {
        taskId: task.id, agentKey: current.assignee_agent,
        reason: `Task that bai sau ${attempts} lan: ${msg}`.slice(0, 400),
        payload: { last_error: msg, attempts },
      });
      await tasks.transition(c, task.id, 'escalated', {
        actor: 'worker', actorType: 'system', note: `het luot thu lai: ${msg}`.slice(0, 300),
      });
      await finishClaim(c, task);
      return { fallback: true, attempts };
    });
  } catch (e) {
    if (!isStaleError(e)) throw e;
    await markStale(task, 'noteFailure');
    return { stale: true, attempts: Number(task.attempts || 0) };
  }
}

/**
 * Thuc thi 1 task. Tra {task_id, code, status, action_id?, verification?, reason?}.
 */
async function runTask(task, { signal } = {}) {
  if (signal?.aborted && task.claimed_by == null) return { task_id: task.id, status: 'cancelled' };
  // Direct callers must acquire a real claim too. Never refresh a stale token.
  const claimed = task.claimed_by == null ? await claimTask(task.id, { executable: true }) : task;
  if (!claimed || !await stillOwner(claimed)) return { task_id: task.id, code: task.code, status: 'stale' };
  const budget = Math.min(3600000, Math.max(1000, Number(process.env.AI_TASK_TIMEOUT_MS) || 300000));
  const timeout = AbortSignal.timeout(budget);
  try { return await runClaimedTask(claimed, signal ? AbortSignal.any([signal, timeout]) : timeout); }
  catch (e) {
    // Keep the claim intact. Reconciliation after expiry uses the same action key.
    if (e.code === 'COMMIT_UNKNOWN') {
      logger.warn('ai task commit unknown', { task: task.id, generation: claimed.claim_generation });
      return { task_id: task.id, code: task.code, status: 'unknown', reason: e.code };
    }
    if (signal?.aborted) {
      const cancelled = await fencedRun(claimed,
        `UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL,
             attempts=GREATEST(0, attempts-1) WHERE id=? AND status IN ${RUNNABLE}`, [task.id]);
      return { task_id: task.id, status: cancelled.changes ? 'cancelled' : 'stale' };
    }
    if (!isStaleError(e)) {
      const retryable = !['VALIDATION', 'FORBIDDEN', 'CONFLICT', 'NOT_FOUND'].includes(e.code);
      const failed = await noteFailure(claimed, e.message, { retryable });
      return { task_id: task.id, code: task.code, ...failed,
        status: failed.stale ? 'stale' : failed.fallback ? 'needs_human' : 'retrying',
        reason: timeout.aborted ? 'timeout' : String(e.message).slice(0, 200) };
    }
    await markStale(claimed, 'runTask');
    return { task_id: task.id, code: task.code, status: 'stale' };
  }
}

async function runClaimedTask(task, signal) {
  signal.throwIfAborted();
  if (Number(task.attempts) > MAX_ATTEMPTS) {
    const failed = await noteFailure(task, 'Vuot ngan sach thu lai', { retryable: false });
    return { task_id: task.id, status: failed.stale ? 'stale' : 'needs_human' };
  }
  const ins = parseInstructions(task.instructions);
  const tool = ins && ins.tool ? String(ins.tool) : null;
  const args = (ins && ins.args && typeof ins.args === 'object') ? ins.args : {};

  const { verifierForTool, LEGACY_METHODS } = require('./verification');
  const vmethod = verifierForTool(tool);
  const legacy = LEGACY_METHODS.has(task.verification_method) && task.created_by_agent === 'orchestrator'
    && task.source === 'plan' && (ins?.kind == null || ins.kind === 'execution');
  if (!vmethod || (vmethod !== task.verification_method && !legacy) || ['analysis','human'].includes(ins?.kind)) {
    const failed = await noteFailure(task, 'Tool hoac verification_method khong hop le', { retryable: false });
    if (failed.stale) return { task_id: task.id, status: 'stale' };
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: 'khong_co_verification_method' };
  }
  if (legacy) {
    const updated = await db.tx(async (c) => {
      const f = fenceOf(task);
      await tasks.lockWorkerClaim(c, task.id, f);
      const changed = await c.run(
        'UPDATE ai_tasks SET verification_method=?,updated_at=NOW() WHERE id=? AND claimed_by=? AND claim_generation=? AND verification_method=?',
        [vmethod, task.id, f.owner, f.generation, task.verification_method]);
      if (!changed.changes) return false;
      await c.run(
        "INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note,payload) VALUES(?,?,?,'worker','system','legacy verifier mapping',?)",
        [task.id, task.status, task.status, JSON.stringify({ previous: task.verification_method, method: vmethod, tool })]);
      await tasks.lockWorkerClaim(c, task.id, f);
      return true;
    });
    if (!updated) return { task_id: task.id, status: 'stale' };
    task = { ...task, verification_method: vmethod };
  }

  // Re-resolve delegation on recovery too. The gateway checks the complete
  // stored action under the task lock before any new execution.
  const actor = await executorFor(task);
  signal.throwIfAborted();
  if (actor?.invalid || !actor) {
    const reason = actor?.invalid ? actor.reason : 'thieu danh tinh uy quyen';
    await db.tx(async (c) => {
      const current = await tasks.lockWorkerClaim(c, task.id, fenceOf(task));
      await tasks.openFallbackOnce(c, {
        taskId: task.id, agentKey: task.assignee_agent,
        reason: actor?.invalid ? `Nguoi duoc giao khong con hop le: ${reason}` : `Can nguoi co tham quyen thuc thi ${tool} (task ${task.code})`,
        payload: actor?.invalid ? { tool, assignee_user: actor.assignee_user, need: 'reassign_or_takeover' }
          : { tool, args, need: 'delegated_identity' },
      });
      await c.run(
        'INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
        [task.id, current.status, current.status, 'worker', 'system', `Khong thuc thi: ${reason}`.slice(0, 300)]);
      await c.run('UPDATE ai_tasks SET last_error=?, updated_at=NOW() WHERE id=?', [reason.slice(0, 500), task.id]);
      await finishClaim(c, task);
    });
    return { task_id: task.id, code: task.code, status: 'needs_human', reason };
  }

  // Task dang mo => bat dau lam viec (state machine: assigned/accepted -> in_progress).
  // FENCING: chuyen trang thai chi thanh cong khi con giu claim (worker cu khong
  // the day task cua worker moi sang in_progress).
  if (!['in_progress','verification_pending'].includes(task.status)) {
    try {
      task = await fencedTransition(task, 'in_progress', {
        actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: `worker bat dau: ${tool}`,
      });
    } catch (e) {
      if (isStaleError(e)) {
        await markStale(task, 'bat dau thuc thi');
        return { task_id: task.id, code: task.code, status: 'stale', reason: 'worker khac da tiep quan task' };
      }
      throw e;
    }
  }

  // Gateway writes are entirely transactional and lock the task. Renew
  // before entry instead of blocking another pool connection behind that
  // same lock. Gateway checks clock_timestamp() again before commit.
  signal.throwIfAborted();
  if (!await heartbeat(task)) return { task_id: task.id, status: 'stale' };
  const out = await gateway.execute({
    agentKey: task.assignee_agent || 'orchestrator', tool, args, taskId: task.id,
    fence: fenceOf(task), signal, actor, idempotencyKey: `task:${task.id}:${tool}`,
  });
  signal.throwIfAborted();

  if (!out.ok) {
    // Bi chan boi policy / can nguoi: KHONG danh dau that bai gia, de hang doi nguoi.
    // FENCING: chi nha claim cua chinh minh.
    if (out.status === 'denied') {
      const failed = await noteFailure(task, out.reason || 'Policy denied', { retryable: false });
      if (failed.stale) return { task_id: task.id, status: 'stale' };
    } else if (!await releaseClaim(task.id, task)) return { task_id: task.id, status: 'stale' };
    return { task_id: task.id, code: task.code, status: out.status, reason: out.reason };
  }

  // VERIFY: luon doc lai DB thong qua verification_method da luu trong task.
  // Khong tin output tool, khong tin `verified` do AI/gateway khai (gateway chi
  // kiem tra ton tai ban ghi, khong chung minh nghiep vu da xong).
  if (task.status !== 'verification_pending') {
    task = await fencedTransition(task, 'verification_pending', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: 'da thuc thi, cho xac minh DB',
    });
  }
  let done;
  let verification;
  try {
    signal.throwIfAborted();
    done = await db.tx(async (c) => {
      const claimed = await tasks.lockWorkerClaim(c, task.id, fenceOf(task));
      // The gateway committed in a previous transaction. Recheck delegated
      // authority under the task lock before attaching verified evidence.
      await require('./gateway-identity').lockExecutor(c, actor, require('./registry').getAgent(claimed.assignee_agent));
      signal.throwIfAborted();
      verification = await tasks.buildVerification(c, claimed, { actor, actionId: out.actionId });
      const completed = await tasks.transition(c, task.id, 'completed', {
        actor: task.assignee_agent || 'orchestrator', actorType: 'ai',
        note: `xac minh tu DB: ${verification.method}`, verification,
      });
      await c.run(
        'INSERT INTO ai_learnings(plan_id,task_id,outcome,actual,notes) VALUES(?,?,?,?,?)',
        [task.plan_id || null, task.id, 'success', JSON.stringify({ action_id: out.actionId, verified: true }),
          `Hoan thanh ${tool} va xac minh tu DB (${vmethod})`]);
      await finishClaim(c, task);
      signal.throwIfAborted();
      return completed;
    }, { signal });
  } catch (e) {
    if (e.code === 'COMMIT_UNKNOWN') throw e;
    signal.throwIfAborted();
    // FENCING: worker cu khong duoc ghi ket qua len task da bi nguoi/worker khac tiep quan.
    if (isStaleError(e)) {
      await markStale(task, 'verification');
      return { task_id: task.id, code: task.code, status: 'stale', reason: 'worker khac da tiep quan task' };
    }
    if (e.code === 'FORBIDDEN') {
      const failed = await noteFailure(task, e.message, { retryable: false });
      return { task_id: task.id, status: failed.stale ? 'stale' : 'needs_human', action_id: out.actionId };
    }
    const isDbError = e.code === 'VERIFICATION_DB_ERROR';
    const outcome = String(e.details?.verification?.outcome || '');
    // APPROVAL PENDING: chua co quyet dinh => KHONG duoc completed, nhung cung
    // khong phai loi: giu nguyen trang thai cho nguoi duyet, khong dot attempts
    // va khong day sang fallback (se retry vo han / leo thang sai).
    if (outcome === 'pending' || outcome === 'waiting_child') {
      const waitChild = outcome === 'waiting_child';
      const wrote = await fencedRun(task,
        `UPDATE ai_tasks SET last_error=?, next_retry_at=NOW()+INTERVAL '2 minutes', updated_at=NOW(),
            claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL,
            attempts=GREATEST(0, attempts-1) WHERE id=?`,
        [waitChild ? 'dang cho task con' : 'dang cho quyet dinh phe duyet', task.id]);
      if (!wrote.changes) return { task_id: task.id, status: 'stale' };
      return { task_id: task.id, code: task.code, status: waitChild ? 'waiting_child' : 'awaiting_approval', action_id: out.actionId };
    }
    // APPROVAL REJECTED: terminal outcome rieng. Khong retry vo han.
    // Khong nha claim truoc khi chuyen trang thai (fencing phai con hieu luc).
    if (outcome === 'rejected') {
      const failed = await noteFailure(task, 'phe duyet bi tu choi', { retryable: false });
      if (failed.stale) return { task_id: task.id, status: 'stale' };
      return { task_id: task.id, code: task.code, status: 'rejected', action_id: out.actionId, reason: 'da_bi_tu_choi' };
    }
    // Retryable: noteFailure chuyen ve 'assigned' + next_retry_at => runnable.
    // Goi TRUOC releaseClaim de fence con hieu luc trong luc chuyen trang thai.
    const r = await noteFailure({ ...task, attempts: Number(task.attempts || 0) },
      isDbError ? `verification_error: ${e.message}` : e.message,
      { retryable: true });
    return {
      task_id: task.id, code: task.code,
      status: r.stale ? 'stale' : isDbError ? 'verification_error' : 'verification_failed',
      action_id: out.actionId, reason: String(e.message).slice(0, 200), ...r,
    };
  }
  return { task_id: task.id, code: task.code, status: done.status, action_id: out.actionId, verification, method: vmethod };
}

/**
 * Thu hoi lease het han cua worker da chet: task quay ve trang thai cho chay lai
 * (khong de ket `in_progress` mai mai). Khong lay viec nguoi da tiep quan.
 *
 * FENCING: viec thu hoi cung la mot lan doi chu => tang `claim_generation`.
 * Nho vay worker cu (generation truoc) khong the ghi de sau khi bi thu hoi, ke ca
 * khi no tinh day truoc khi worker moi claim.
 */
async function reclaimExpiredLeases() {
  // F-06: het han xac dinh bang dong ho DB (NOW()), khong bang dong ho worker.
  const now = new Date().toISOString();
  const r = await db.run(
    `UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL,
            claim_generation=COALESCE(claim_generation,0)+1,
            status=CASE WHEN status='in_progress' THEN 'assigned' ELSE status END, updated_at=?
      WHERE id IN (SELECT t.id FROM ai_tasks t
        WHERE t.claim_expires_at IS NOT NULL AND t.claim_expires_at < NOW()
          AND t.status IN ${RUNNABLE}
          AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=t.id AND f.status IN ('open','taken_over'))
        ORDER BY t.claim_expires_at, t.id LIMIT 100 FOR UPDATE OF t SKIP LOCKED)`,
    [now]
  );
  return { reclaimed: Number(r?.changes || 0) };
}

/** 1 vong: chay toi da `limit` task dang mo (goi tu cron hoac API). */
async function runOnce({ limit = 10, signal } = {}) {
  signal?.throwIfAborted();
  const reclaim = await reclaimExpiredLeases();
  const candidates = await db.query(
    `SELECT id FROM ai_tasks WHERE status IN ${RUNNABLE} AND assignee_agent IS NOT NULL
       AND (claim_expires_at IS NULL OR claim_expires_at < NOW())
       AND (next_retry_at IS NULL OR next_retry_at <= NOW())
       AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=ai_tasks.id AND f.status IN ('open','taken_over'))
       AND verification_method IS DISTINCT FROM 'human:evidence'
       -- V15: dependency bat buoc phai xong (completed/cancelled) truoc khi chay.
       AND NOT EXISTS (
         SELECT 1 FROM ai_task_deps d JOIN ai_tasks dep ON dep.id=d.depends_on
          WHERE d.task_id=ai_tasks.id AND dep.status NOT IN ('completed','cancelled')
       )
      -- Every task eventually joins the overdue queue even without an SLA.
      ORDER BY CASE WHEN LEAST(sla_due_at, created_at + INTERVAL '24 hours') <= NOW() THEN -1 WHEN priority='urgent' THEN 0
                    WHEN priority='high' THEN 1 WHEN priority='normal' THEN 2 ELSE 3 END,
               LEAST(sla_due_at, created_at + INTERVAL '24 hours'), id
      LIMIT ${Math.min(Math.max(Math.trunc(Number(limit)) || 10, 1), 50)}`
  );
  const results = [];
  const planIds = new Set();
  for (const cand of candidates) {
    if (signal?.aborted) break;
    // Claim truoc khi chay: 2 worker dong thoi khong the cung thuc thi 1 task.
    const t = await claimTask(cand.id, { executable: true });
    if (!t) continue;
    if (t.plan_id) planIds.add(t.plan_id);
    const started = Date.now();
    try {
      const r = await runTask(t, { signal });
      // Gan plan_id de vong replanning biet plan nao vua that bai (khong doan).
      results.push({ ...r, plan_id: t.plan_id || null });
    } catch (e) {
      logger.error('ai task worker fail', { task:t.id, plan_id:t.plan_id, generation:t.claim_generation,
        attempts:t.attempts, code:e.code, duration_ms:Date.now()-started });
      if (e.code === 'COMMIT_UNKNOWN') {
        results.push({ task_id:t.id, status:'unknown', reason:e.code, plan_id:t.plan_id });
        continue;
      }
      // Fencing: neu noteFailure that bai (worker khac da tiep quan) thi KHONG
      // duoc goi releaseClaim(id) khong task — se xoa claim cua worker moi.
      try { await noteFailure(t, e.message, { retryable: true }); }
      catch (e2) { logger.warn('noteFailure sau exception that bai', { task: t.id, msg: String(e2.message || e2).slice(0, 150) }); }
      results.push({ task_id: t.id, code: t.code, status: 'error', reason: String(e.message).slice(0, 200), plan_id: t.plan_id || null });
    }
  }
  if (signal?.aborted) return { claimed: results.length, reclaimed: reclaim.reclaimed, results, plans_settled: [], replanned: [] };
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
    .filter((r) => r.fallback === true || ['error', 'unverified', 'failed', 'needs_human'].includes(String(r.status)))
    .map((r) => r.plan_id).filter(Boolean));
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
        if (!r.deduped) replanned.push({ plan_id: planId, trigger: real[0].trigger, ...r, plan: undefined });
      } catch (e) { logger.warn('worker replan fail', { plan: planId, msg: String(e.message).slice(0, 150) }); }
    }
  }
  return { claimed: results.length, reclaimed: reclaim.reclaimed, results, plans_settled: settled, replanned };
}

module.exports = {
  runOnce, runTask, executorFor, parseInstructions, claimTask, reclaimExpiredLeases,
  heartbeat, releaseClaim, noteFailure, withLeaseHeartbeat, stillOwner, fenceOf,
  LEASE_MINUTES, MAX_ATTEMPTS,
};
