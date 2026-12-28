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
const LEASE_MINUTES = Number(process.env.AI_TASK_LEASE_MINUTES || 10);
const MAX_ATTEMPTS = Number(process.env.AI_TASK_MAX_ATTEMPTS || 3);
const INSTANCE = `${os.hostname()}:${process.pid}`;

// FENCING (V17.957 · F-01/F-06): moi ghi cua worker phai chung minh "toi van la
// chu claim". `claim_generation` tang don dieu moi lan claim; worker cu giu
// generation cu => khong the ghi de trang thai cua worker moi.
function fenceOf(task) {
  if (!task || task.claimed_by == null) return null;
  return { owner: String(task.claimed_by), generation: Number(task.claim_generation || 0) };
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
  const state = { lost: false };
  const timer = setInterval(() => {
    heartbeat(task).then((ok) => { if (!ok) state.lost = true; }).catch(() => { state.lost = true; });
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const out = await fn();
    return { out, lost: state.lost };
  } finally {
    clearInterval(timer);
  }
}

/** UPDATE co fence: chi thanh cong khi owner + generation con dung. */
async function fencedRun(task, sql, params) {
  const f = fenceOf(task);
  if (!f) return { changes: 0, noFence: true };
  return db.run(`${sql} AND claimed_by=? AND claim_generation=?`, [...params, f.owner, f.generation]);
}

/** Fence con dung khong (doc lai tu DB, khong tin object trong bo nho). */
async function stillOwner(task) {
  const f = fenceOf(task);
  if (!f) return false;
  const row = await db.get('SELECT claimed_by, claim_generation, status FROM ai_tasks WHERE id=?', [task.id]);
  if (!row) return false;
  return String(row.claimed_by || '') === f.owner && Number(row.claim_generation || 0) === f.generation;
}

/**
 * Chuyen trang thai CHI khi con giu claim (fencing quanh state machine).
 * Worker cu khong the dua task cua worker moi sang in_progress/completed.
 */
async function fencedTransition(task, to, opts = {}) {
  return db.tx(async (c) => {
    const row = await c.lock('SELECT * FROM ai_tasks WHERE id=?', [task.id]);
    if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
    const f = fenceOf(task);
    if (!f || String(row.claimed_by || '') !== f.owner || Number(row.claim_generation || 0) !== f.generation) {
      throw new AppError('STALE_CLAIM', 'Worker khong con giu claim (fencing)', 409);
    }
    return tasks.transition(c, task.id, to, opts);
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
 *
 * FENCING (F-01): moi claim thanh cong TANG `claim_generation`. Gia tri nay la
 * token cua lan chiem huu nay; moi ghi sau do phai kem token (xem fencedRun).
 * Khong reset ve 0 khi release/retry => token luon don dieu.
 */
async function claimTask(id) {
  return db.get(
    `UPDATE ai_tasks SET claimed_by=?, claim_expires_at=NOW() + ? * INTERVAL '1 minute', lease_heartbeat_at=NOW(), claim_generation=COALESCE(claim_generation,0)+1,
            attempts=COALESCE(attempts,0)+1, updated_at=NOW()
      WHERE id=? AND status IN ${RUNNABLE}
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
  const now = new Date().toISOString();
  const until = new Date(Date.now() + LEASE_MINUTES * 60000).toISOString();
  const r = await db.run(
    `UPDATE ai_tasks SET claim_expires_at=?, lease_heartbeat_at=?, updated_at=?
      WHERE id=? AND claimed_by=? AND claim_generation=? AND claim_expires_at IS NOT NULL
        AND claim_expires_at > NOW()`,
    [until, now, now, task.id, f.owner, f.generation]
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
  if (!task) {
    const f = await db.get('SELECT claimed_by, claim_generation FROM ai_tasks WHERE id=?', [id]);
    if (!f || f.claimed_by == null) return false; // khong co gi de nha
    logger.warn('releaseClaim tu choi: thieu task/fence', { task: id, instance: INSTANCE });
    return false;
  }
  const r = await fencedRun(task, 'UPDATE ai_tasks SET claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL WHERE id=?', [id]);
  if (!Number(r?.changes || 0)) { await markStale(task, 'release'); return false; }
  return true;
}

/**
 * Ghi nhan loi: retry co backoff den max, het luot => fallback cho nguoi
 * (khong de task ket trong in_progress/verification_pending, khong retry vo han).
 *
 * FENCING (F-01): chi chu claim hien tai duoc ghi. Worker cu khong duoc danh dau
 * that bai task dang chay thanh cong cua worker moi, va khong duoc mo fallback sai.
 * Claim chi duoc nha SAU khi da chuyen trang thai (de transition van con fence).
 */
/**
 * Dat lai task ve trang thai RUNNABLE sau verification fail. Khong bao gio de
 * task o `verification_pending`.
 *
 * State machine cho phep verification_pending -> in_progress -> assigned,
 * KHONG cho verification_pending -> assigned. Ca 2 buoc nam trong 1 transaction
 * va deu kem owner + claim_generation (fence).
 */
async function requeueForRetry(task, next, msg) {
  const f = fenceOf(task);
  const fenceSql = f ? ' AND claimed_by=? AND claim_generation=?' : '';
  const fp = f ? [f.owner, f.generation] : [];
  return db.tx(async (c) => {
    // Buoc 1: verification_pending -> in_progress (trang thai runnable hop le).
    await c.run(
      `UPDATE ai_tasks SET status='in_progress', updated_at=? WHERE id=? AND status='verification_pending'${fenceSql}`,
      [new Date().toISOString(), task.id, ...fp]
    );
    // Buoc 2: in_progress -> assigned + backoff + nha claim (fence van con).
    const r = await c.run(
      `UPDATE ai_tasks SET status='assigned', next_retry_at=?, last_error=?,
              claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL, updated_at=?
        WHERE id=? AND status IN ('in_progress','assigned','accepted')${fenceSql}`,
      [next, msg, new Date().toISOString(), task.id, ...fp]
    );
    return Number(r?.changes || 0) > 0;
  });
}

async function noteFailure(task, reason, { retryable = true } = {}) {
  const attempts = Number(task.attempts || 1);
  const msg = String(reason || '').slice(0, 500);
  const f = fenceOf(task);
  const fenceSql = f ? ' AND claimed_by=? AND claim_generation=?' : '';
  const fenceParams = f ? [f.owner, f.generation] : [];
  if (retryable && attempts < MAX_ATTEMPTS) {
    const backoffMin = Math.min(60, Math.pow(2, attempts)); // 2, 4, 8... phut
    const next = new Date(Date.now() + backoffMin * 60000).toISOString();
    const ok = await requeueForRetry(task, next, msg);
    if (!ok) { await markStale(task, 'noteFailure(retry)'); return { stale: true, attempts }; }
    return { retry_at: next, attempts };
  }
  const r = await db.run(`UPDATE ai_tasks SET last_error=?, updated_at=? WHERE id=?${fenceSql}`,
    [msg, new Date().toISOString(), task.id, ...fenceParams]);
  if (!Number(r?.changes || 0)) { await markStale(task, 'noteFailure(final)'); return { stale: true, attempts }; }
  if (!(await hasOpenFallback(task.id))) {
    await tasks.openFallbackOnce(db, {
      taskId: task.id, agentKey: task.assignee_agent,
      reason: `Task that bai sau ${attempts} lan: ${msg}`.slice(0, 400),
      payload: { last_error: msg, attempts },
    });
  }
  // Dua task sang trang thai nguoi xu ly. Thu 'escalated' truoc (hop le tu
  // assigned/accepted/queued/blocked...), neu state machine khong cho thi 'failed'.
  // Van con claim => transition di qua fence (worker cu khong day duoc task moi).
  for (const st of ['escalated', 'failed']) {
    try {
      await fencedTransition(task, st, { actor: 'worker', actorType: 'system', note: `het luot thu lai: ${msg}`.slice(0, 300) });
      break;
    } catch (e) {
      if (isStaleError(e)) { await markStale(task, 'noteFailure(escalate)'); return { stale: true, attempts }; }
      logger.warn('worker escalate fail', { task: task.id, to: st, msg: String(e.message).slice(0, 150) });
    }
  }
  await releaseClaim(task.id, task);
  return { fallback: true, attempts };
}

/**
 * Thuc thi 1 task. Tra {task_id, code, status, action_id?, verification?, reason?}.
 */
async function runTask(task) {
  const ins = parseInstructions(task.instructions);
  const tool = ins && ins.tool ? String(ins.tool) : null;
  const args = (ins && ins.args && typeof ins.args === 'object') ? ins.args : {};

  const { verifierForTool, LEGACY_METHODS } = require('./verification');
  const vmethod = verifierForTool(tool);
  const legacy = LEGACY_METHODS.has(task.verification_method) && task.created_by_agent === 'orchestrator'
    && task.source === 'plan' && (ins?.kind == null || ins.kind === 'execution');
  if (!vmethod || (vmethod !== task.verification_method && !legacy) || ['analysis','human'].includes(ins?.kind)) {
    await noteFailure(task, 'Tool hoac verification_method khong hop le', { retryable: false });
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: 'khong_co_verification_method' };
  }
  if (legacy) {
    const updated = await db.tx(async (c) => {
      const f = fenceOf(task);
      if (!f) return false;
      const changed = await c.run(
        'UPDATE ai_tasks SET verification_method=?,updated_at=NOW() WHERE id=? AND claimed_by=? AND claim_generation=? AND verification_method=?',
        [vmethod, task.id, f.owner, f.generation, task.verification_method]);
      if (!changed.changes) return false;
      await c.run(
        "INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note,payload) VALUES(?,?,?,'worker','system','legacy verifier mapping',?)",
        [task.id, task.status, task.status, JSON.stringify({ previous: task.verification_method, method: vmethod, tool })]);
      return true;
    });
    if (!updated) return { task_id: task.id, status: 'stale' };
    task = { ...task, verification_method: vmethod };
  }

  // A pending verification can only resume the exact executed action. Never
  // replay a missing action or use unrelated task evidence to authorize a write.
  const prior = await db.get(
    `SELECT id FROM ai_actions WHERE task_id=? AND tool=? AND status='executed'
      AND (idempotency_key=? OR input=?::jsonb) ORDER BY id DESC LIMIT 1`,
    [task.id, tool, `task:${task.id}:${tool}`, JSON.stringify(args)]);
  if (task.status === 'verification_pending' && !prior) {
    await noteFailure(task, 'Khong tim thay action da thuc thi de phuc hoi', { retryable: false });
    return { task_id: task.id, status: 'needs_human', reason: 'missing_executed_action' };
  }
  const actor = prior ? null : await executorFor(task);
  if (actor && actor.invalid) {
    // Task da giao cho 1 nguoi cu the nhung nguoi do khong con hop le:
    // KHONG doi sang identity khac, KHONG lay quyen admin, KHONG chay side effect.
    // Ghi fallback co audit + chuyen sang cho nguoi xu ly lai.
    await db.tx(async (c) => {
      // F-02: 1 fallback dang mo cho 1 task (ON CONFLICT, khong abort tx).
      await tasks.openFallbackOnce(c, {
        taskId: task.id, agentKey: task.assignee_agent,
        reason: `Nguoi duoc giao khong con hop le: ${actor.reason}`.slice(0, 400),
        payload: { tool, assignee_user: actor.assignee_user, need: 'reassign_or_takeover' },
      });
      await c.run(
        'INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
        [task.id, task.status, task.status, 'worker', 'system',
          `Khong thuc thi: ${actor.reason} — can nguoi xu ly lai`.slice(0, 300)]
      );
      // FENCING: chi chu claim hien tai duoc nha claim.
      const f = fenceOf(task);
      if (f) {
        await c.run('UPDATE ai_tasks SET last_error=?, claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL, updated_at=? WHERE id=? AND claimed_by=? AND claim_generation=?',
          [String(actor.reason).slice(0, 500), new Date().toISOString(), task.id, f.owner, f.generation]);
      } else {
        await c.run('UPDATE ai_tasks SET last_error=?, claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL, updated_at=? WHERE id=?',
          [String(actor.reason).slice(0, 500), new Date().toISOString(), task.id]);
      }
    });
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: actor.reason };
  }
  if (!actor && !prior) {
    // Khong co danh tinh uy quyen => KHONG tu mo quyen. Chuyen cho nguoi.
    await db.tx(async (c) => {
      // F-02: 1 fallback dang mo cho 1 task.
      await tasks.openFallbackOnce(c, {
        taskId: task.id, agentKey: task.assignee_agent,
        reason: `Can nguoi co tham quyen thuc thi ${tool} (task ${task.code})`,
        payload: { tool, args, need: 'delegated_identity' },
      });
    });
    // V19.3: truyen `task` de nha claim co fence. Goi `releaseClaim(id)` khong
    // task se khong con xoa claim cua worker khac.
    await releaseClaim(task.id, task);
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: 'thieu danh tinh uy quyen' };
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

  if (prior && task.status !== 'verification_pending') {
    // Worker chet giua action va verification: KHONG goi tool lan 2 (side effect
    // trung). Chuyen thang sang verification doc lai DB.
    logger.info('worker resume verification after prior execution', { task: task.id, action: prior.id });
    task = await fencedTransition(task, 'verification_pending', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai',
      note: `phuc hoi sau crash: action ${prior.id} da thuc thi, khong thuc thi lai`,
    });
  }

  // FENCING TRUOC SIDE EFFECT: neu worker khac da claim lai task nay thi khong
  // duoc goi tool (khong tao side effect khong the dao nguoc, khong phat su kien
  // thanh cong gia). Doi soat lai tu DB ngay truoc khi thuc thi.
  if (!(await stillOwner(task))) {
    await markStale(task, 'truoc gateway.execute');
    return { task_id: task.id, code: task.code, status: 'stale', reason: 'worker khac da tiep quan task' };
  }

  // F-06: trong khi tool chay (co the lau), lease duoc gia han dinh ky va co fence.
  const exec = prior
    ? { out: { ok: true, actionId: prior.id }, lost: false }
    : await withLeaseHeartbeat(task, () => gateway.execute({
      agentKey: task.assignee_agent || 'orchestrator',
      tool,
      args,
      taskId: task.id,
      fence: fenceOf(task),
      actor,
      idempotencyKey: `task:${task.id}:${tool}`,
    }));
  const out = exec.out;
  if (exec.lost) {
    // Mat quyen so huu trong khi dang chay: ket qua khong con duoc ghi vao task.
    await markStale(task, 'heartbeat trong khi thuc thi');
    return { task_id: task.id, code: task.code, status: 'stale', reason: 'mat lease trong khi thuc thi' };
  }

  if (!out.ok) {
    // Bi chan boi policy / can nguoi: KHONG danh dau that bai gia, de hang doi nguoi.
    // FENCING: chi nha claim cua chinh minh.
    if (out.status === 'denied' && !out.requiresHuman) {
      // Fencing: cap nhat truoc khi nha claim (neu khong con owner, cap nhat
      // bi chan va khong duoc ghi de ket qua cua worker khac).
      await fencedRun(task, 'UPDATE ai_tasks SET last_error=?, updated_at=? WHERE id=?', [String(out.reason || '').slice(0, 500), new Date().toISOString(), task.id]);
    }
    await releaseClaim(task.id, task);
    return { task_id: task.id, code: task.code, status: out.status, reason: out.reason };
  }

  // VERIFY: luon doc lai DB thong qua verification_method da luu trong task.
  // Khong tin output tool, khong tin `verified` do AI/gateway khai (gateway chi
  // kiem tra ton tai ban ghi, khong chung minh nghiep vu da xong).
  if (!prior && task.status !== 'verification_pending') {
    task = await fencedTransition(task, 'verification_pending', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: 'da thuc thi, cho xac minh DB',
    });
  }
  let done;
  let verification;
  try {
    verification = await tasks.buildVerification(db, task.id, { actor, actionId: out.actionId });
    done = await fencedTransition(task, 'completed', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai',
      note: `xac minh tu DB: ${verification.method}`, verification,
    });
  } catch (e) {
    // FENCING: worker cu khong duoc ghi ket qua len task da bi nguoi/worker khac tiep quan.
    if (isStaleError(e)) {
      await markStale(task, 'verification');
      return { task_id: task.id, code: task.code, status: 'stale', reason: 'worker khac da tiep quan task' };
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
      await noteFailure(task, 'phe duyet bi tu choi', { retryable: false });
      return { task_id: task.id, code: task.code, status: 'rejected', action_id: out.actionId, reason: 'da_bi_tu_choi' };
    }
    // Retryable: noteFailure chuyen ve 'assigned' + next_retry_at => runnable.
    // Goi TRUOC releaseClaim de fence con hieu luc trong luc chuyen trang thai.
    const r = await noteFailure({ ...task, attempts: Number(task.attempts || 0) },
      isDbError ? `verification_error: ${e.message}` : e.message,
      { retryable: true });
    return {
      task_id: task.id, code: task.code,
      status: isDbError ? 'verification_error' : 'verification_failed',
      action_id: out.actionId, reason: String(e.message).slice(0, 200), ...r,
    };
  }
  // Fencing: ghi learning CHI khi con giu claim (tranh stale worker ghi ket qua
  // thanh cong sai cho task da duoc worker khac tiep quan).
  const learned = await db.tx(async (c) => {
    const row = await c.lock('SELECT status, claimed_by, claim_generation FROM ai_tasks WHERE id=?', [task.id]);
    const f = fenceOf(task);
    if (!f || !row || String(row.claimed_by || '') !== f.owner || Number(row.claim_generation || 0) !== f.generation) return false;
    await c.run(
      'INSERT INTO ai_learnings(plan_id,task_id,outcome,actual,notes) VALUES(?,?,?,?,?)',
      [task.plan_id || null, task.id, 'success', JSON.stringify({ action_id: out.actionId, verified: true }).slice(0, 4000),
        `Hoan thanh ${tool} va xac minh tu DB (${vmethod})`]
    );
    return true;
  });
  if (!learned) {
    await markStale(task, 'learning sau complete');
    return { task_id: task.id, code: task.code, status: 'stale', reason: 'worker khac da tiep quan task' };
  }
  await releaseClaim(task.id, task);
  return { task_id: task.id, code: task.code, status: done.status, action_id: out.actionId, verification: verification, method: vmethod };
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
      WHERE claim_expires_at IS NOT NULL AND claim_expires_at < NOW()
        AND status IN ${RUNNABLE}
        AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=ai_tasks.id AND f.status IN ('open','taken_over'))`,
    [now]
  );
  return { reclaimed: Number(r?.changes || 0) };
}

/** 1 vong: chay toi da `limit` task dang mo (goi tu cron hoac API). */
async function runOnce({ limit = 10 } = {}) {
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
      ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, id
      LIMIT ${Math.min(Math.max(Number(limit) || 10, 1), 50)}`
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
      // Fencing: neu noteFailure that bai (worker khac da tiep quan) thi KHONG
      // duoc goi releaseClaim(id) khong task — se xoa claim cua worker moi.
      try { await noteFailure(t, e.message, { retryable: true }); }
      catch (e2) { logger.warn('noteFailure sau exception that bai', { task: t.id, msg: String(e2.message || e2).slice(0, 150) }); }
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

module.exports = {
  runOnce, runTask, executorFor, parseInstructions, claimTask, reclaimExpiredLeases,
  heartbeat, releaseClaim, noteFailure, withLeaseHeartbeat, stillOwner, fenceOf,
  LEASE_MINUTES, MAX_ATTEMPTS,
};
