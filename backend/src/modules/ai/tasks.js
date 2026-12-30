'use strict';
// tasks.js — AI WORKFORCE TASK ENGINE: vong doi task co STATE MACHINE, SLA,
// bang chung, xac minh. Day la noi cong viec THAT SU duoc giao va theo doi
// (khong phai bang task rong de dashboard trong co du lieu).
//
// Bat bien:
//   - Moi chuyen trang thai di qua TASK_FLOW (giong ORDER_FLOW/IT_FLOW).
//   - Moi chuyen trang thai ghi 1 dong ai_task_events (lich su co that).
//   - `completed` chi tu `verification_pending` khi da co verification_result
//     (khong duoc danh dau "xong" ma khong kiem tra).
//   - Idempotency: cung idempotency_key => tra task cu, khong tao trung.
//   - Khong bao gio xoa task; task loi thi `failed`/`escalated`/`interrupted`.

const crypto = require('crypto');
const { AppError } = require('../../common/errors');
const { insertedId } = require('../../common/db');

// State machine (nguon: docs/contract/state-machines.md, muc AI_TASK_FLOW).
const TASK_FLOW = {
  queued: ['assigned', 'cancelled', 'escalated'],
  assigned: ['accepted', 'in_progress', 'cancelled', 'escalated', 'interrupted'],
  accepted: ['in_progress', 'blocked', 'cancelled', 'escalated', 'interrupted'],
  in_progress: ['verification_pending', 'blocked', 'failed', 'cancelled', 'escalated', 'interrupted'],
  blocked: ['in_progress', 'escalated', 'cancelled', 'failed'],
  verification_pending: ['completed', 'failed', 'in_progress', 'escalated'],
  failed: ['queued', 'cancelled', 'escalated'],
  interrupted: ['queued', 'assigned', 'cancelled'],
  escalated: ['assigned', 'accepted', 'cancelled'],
  completed: [],
  cancelled: [],
};

const STATUSES = Object.keys(TASK_FLOW);
const TERMINAL = new Set(['completed', 'cancelled']);

// Check the database clock after lock acquisition. NOW() would keep the
// transaction's start time even after a long lock wait or tool execution.
async function lockWorkerClaim(c, id, fence) {
  if (fence?.owner && Number.isSafeInteger(fence.generation)) {
    const row = await c.lock(
      `SELECT * FROM ai_tasks WHERE id=? AND claimed_by=? AND claim_generation=?
         AND status IN ('assigned','accepted','in_progress','verification_pending')`,
      [id, fence.owner, fence.generation]);
    if (row && await c.get(
      `SELECT id FROM ai_tasks WHERE id=? AND claim_expires_at > clock_timestamp()
       AND NOT EXISTS (SELECT 1 FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over'))`,
      [id, id])) return row;
  }
  throw new AppError('STALE_CLAIM', 'Worker khong con giu claim (fencing)', 409);
}

function assertTransition(from, to) {
  if (from === to) return;
  if (!STATUSES.includes(to)) throw new AppError('VALIDATION', `Trang thai task "${to}" khong ton tai`, 400);
  if (!(TASK_FLOW[from] || []).includes(to)) {
    throw new AppError('VALIDATION', `Chuyen task ${from} -> ${to} khong hop le`, 400);
  }
}

function newCode() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `AI-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/** SLA theo do uu tien (manifest.conventions.sla_hours) tinh tu luc tao. */
function slaHoursFor(priority) {
  const fs = require('fs');
  const path = require('path');
  let hours = { urgent: 2, high: 4, normal: 24, low: 72 };
  try {
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'docs/contract/manifest.json'), 'utf8'));
    if (m.conventions && m.conventions.sla_hours) hours = m.conventions.sla_hours;
  } catch { /* contract thieu: dung mac dinh (verify se bao) */ }
  return Number(hours[priority] ?? hours.normal);
}

function addHours(h, n) { return new Date(Date.now() + n * 3600000).toISOString(); }

/** Thoi han mac dinh de mot task khong owner duoc xu ly (phut). */
const ASSIGN_WAIT_MINUTES = Number(process.env.AI_TASK_ASSIGN_WAIT_MINUTES || 30);

/**
 * Tao task. Idempotent theo `idempotency_key`.
 *
 * F-02 (V17.957): moi task phai co EXECUTION MODE ro rang. Khi khong co
 * assignee, task khong duoc "queued vo han": no co `assignment_deadline_at`
 * (hen gio cho nguoi) va duoc reconciliation phat hien/escalate truoc han
 * (xem reconcileUnownedTasks). Rang buoc nay cung duoc bao ve o DB (CHECK).
 * @param conn tx conn
 */
async function createTask(conn, {
  objective, dept_code = null, assignee_agent = null, assignee_user = null,
  priority = 'normal', due_at = null, plan_id = null, parent_task_id = null,
  source = 'plan', instructions = null, autonomy_level = 1,
  requires_verification = true, verification_method = null,
  idempotency_key = null, created_by_agent = null, sla_due_at = null,
  assignment_deadline_at = null,
}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!objective || !String(objective).trim()) throw new AppError('VALIDATION', 'Task can muc tieu', 400);
  if (!['low', 'normal', 'high', 'urgent'].includes(priority)) throw new AppError('VALIDATION', 'priority khong hop le', 400);
  if (!STATUSES.includes('queued')) throw new AppError('INTERNAL', 'state machine loi', 500);

  const { VERIFIERS, verifierForTool } = require('./verification');
  if (instructions && typeof instructions === 'object') instructions = JSON.stringify(instructions);
  let ins;
  try { ins = JSON.parse(instructions); } catch { /* human instructions may be free text */ }
  if (ins?.tool) {
    const expected = verifierForTool(ins.tool);
    if (!expected || (verification_method && verification_method !== expected)) {
      throw new AppError('VALIDATION', 'Tool va verification_method khong khop', 400);
    }
    verification_method = expected;
    requires_verification = true;
  } else if (!VERIFIERS.has(verification_method)) {
    // A goal in natural language is a review criterion, never an executable verifier.
    if (verification_method) instructions = JSON.stringify({ instructions, review_criteria: verification_method });
    verification_method = 'human:evidence';
  }
  if (instructions && instructions.length > 8000) throw new AppError('VALIDATION', 'instructions qua dai', 400);
  const code = newCode();
  const sla = sla_due_at || addHours(null, slaHoursFor(priority));
  const hasOwner = Boolean(assignee_agent || assignee_user);
  const status = hasOwner ? 'assigned' : 'queued';
  // F-02: task khong owner LUON co hen gio xu ly (khong de queue vo han).
  const assignDeadline = hasOwner ? assignment_deadline_at
    : (assignment_deadline_at || addHours(null, ASSIGN_WAIT_MINUTES / 60));
  const r = await c.run(
    `INSERT INTO ai_tasks(code,plan_id,parent_task_id,source,created_by_agent,assignee_agent,assignee_user,dept_code,
       objective,instructions,priority,status,autonomy_level,due_at,sla_due_at,requires_verification,verification_method,idempotency_key,
       assignment_deadline_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [code, plan_id, parent_task_id, source, created_by_agent, assignee_agent, assignee_user, dept_code,
      String(objective).slice(0, 2000), instructions ? String(instructions).slice(0, 8000) : null,
      priority, status, autonomy_level, due_at, sla, requires_verification ? 1 : 0, verification_method, idempotency_key,
      assignDeadline]
  );
  if (idempotency_key != null && !r.changes) {
    // A concurrent delivery can commit while INSERT waits. Read its row in
    // a fresh statement and leave the creation event to the winner.
    const dup = await c.get('SELECT * FROM ai_tasks WHERE idempotency_key=?', [idempotency_key]);
    if (!dup || (parent_task_id && String(dup.parent_task_id) !== String(parent_task_id))) {
      throw new AppError('CONFLICT', 'Task da thuoc ve yeu cau khac', 409);
    }
    return { ...dup, deduped: true };
  }
  const id = insertedId(r, 'ai_tasks');
  await c.run(
    'INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
    [id, null, status, created_by_agent || 'system', 'ai', 'tao task']
  );
  const row = await c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
  return row;
}

/**
 * Chuyen trang thai theo state machine. Ghi lich su.
 * `completed` bat buoc co verification_result do BACKEND tao (buildVerification),
 * khong nhan object xac minh do client/AI tu khai.
 */
async function transition(conn, id, toStatus, { actor = 'system', actorType = 'ai', note = null, payload = null, verification = null } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  // Khoa dong task: 2 lan chuyen dong thoi khong the cung thanh cong.
  const task = typeof c.lock === 'function'
    ? await c.lock('SELECT * FROM ai_tasks WHERE id=?', [id])
    : await c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
  if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
  assertTransition(task.status, toStatus);
  if (task.status === toStatus) return task; // idempotent
  // Vao trang thai xac minh chi khi THAT SU co gi de xac minh (hanh dong da thuc
  // thi hoac bang chung da ghi) — khong nhan object rong.
  if (toStatus === 'verification_pending') {
    const executed = await c.get("SELECT id FROM ai_actions WHERE task_id=? AND status='executed' LIMIT 1", [id]);
    const hasEvidence = task.evidence && String(task.evidence) !== '{}' && String(task.evidence) !== 'null';
    if (!executed && !hasEvidence) {
      throw new AppError('VALIDATION', 'Khong the chuyen sang xac minh khi chua co hanh dong/bang chung', 400);
    }
  }
  if (toStatus === 'completed') {
    if (task.requires_verification) {
      // Chi chap nhan bang chung do backend tao (buildVerification dat source).
      if (!verification || verification.source !== 'backend' || verification.verified !== true) {
        throw new AppError('VALIDATION', 'Task can xac minh tu backend truoc khi hoan thanh (khong danh dau xong gia)', 400);
      }
    }
    // Task cha khong duoc dong khi con task con dang mo.
    const openChild = await c.get(
      "SELECT id, code FROM ai_tasks WHERE parent_task_id=? AND status NOT IN ('completed','cancelled') LIMIT 1", [id]
    );
    if (openChild) {
      throw new AppError('VALIDATION', `Khong the hoan thanh task cha khi task con ${openChild.code} con mo`, 400);
    }
  }
  const now = new Date().toISOString();
  const sets = ['status=?', 'updated_at=?'];
  const params = [toStatus, now];
  if (['cancelled', 'interrupted', 'blocked'].includes(toStatus)) {
    sets.push('claimed_by=NULL', 'claim_expires_at=NULL', 'lease_heartbeat_at=NULL');
  }
  if (toStatus === 'in_progress' && !task.started_at) { sets.push('started_at=?'); params.push(now); }
  if (toStatus === 'completed') { sets.push('completed_at=?'); params.push(now); }
  if (verification) {
    sets.push('verification_result=?'); params.push(JSON.stringify(verification));
    sets.push('verified_at=?'); params.push(now);
    sets.push('verified_by=?'); params.push(verification.verified_by || null);
  }
  params.push(id);
  await c.run(`UPDATE ai_tasks SET ${sets.join(', ')} WHERE id=?`, params);
  await c.run(
    'INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note,payload) VALUES(?,?,?,?,?,?,?)',
    [id, task.status, toStatus, actor, actorType, note, payload ? JSON.stringify(payload) : null]
  );
  return c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
}

/** Gan task cho agent/nhan su (tu dong hoac thu cong). */
async function assign(conn, id, { agentKey = null, userId = null, actor = 'system', actorType = 'ai', note = null }) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const task = await (c.lock || c.get)('SELECT * FROM ai_tasks WHERE id=?', [id]);
  if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
  if (TERMINAL.has(task.status)) throw new AppError('VALIDATION', 'Task da dong, khong gan lai', 400);
  await c.run(`UPDATE ai_tasks SET assignee_agent=COALESCE(?,assignee_agent), assignee_user=COALESCE(?,assignee_user),
    assignment_deadline_at=NULL, claimed_by=NULL, claim_expires_at=NULL, lease_heartbeat_at=NULL, updated_at=? WHERE id=?`,
    [agentKey, userId, new Date().toISOString(), id]);
  if (task.status === 'queued') {
    await c.run('UPDATE ai_tasks SET status=? WHERE id=? AND status=?', ['assigned', id, 'queued']);
    await c.run('INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
      [id, 'queued', 'assigned', actor, actorType, note || `giao cho ${agentKey || ('user#' + userId)}`]);
  } else {
    await c.run('INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
      [id, task.status, task.status, actor, actorType, note || `doi nguoi phu trach -> ${agentKey || ('user#' + userId)}`]);
  }
  return c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
}

/** Ghi bang chung thuc hien (khong doi trang thai). */
async function addEvidence(conn, id, evidence, { actor = 'system', actorType = 'ai', note = null } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const task = await c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
  if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
  const merged = task.evidence ? { ...(typeof task.evidence === 'string' ? JSON.parse(task.evidence) : task.evidence), ...evidence } : evidence;
  await c.run('UPDATE ai_tasks SET evidence=?, updated_at=? WHERE id=?', [JSON.stringify(merged), new Date().toISOString(), id]);
  await c.run('INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note,payload) VALUES(?,?,?,?,?,?,?)',
    [id, task.status, task.status, actor, actorType, note || 'ghi bang chung', JSON.stringify(evidence)]);
  return c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
}

/** Danh sach task theo bo loc (scope do caller quyet dinh). */
async function listTasks(conn, { status = null, dept_code = null, assignee_user = null, assignee_agent = null, limit = 100, actor = null } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const where = [];
  const params = [];
  if (actor) {
    const scope = require('./scope-guard').deptScopeWhere(actor);
    where.push(scope.sql);
    params.push(...scope.params);
  }
  if (status) { where.push('status=?'); params.push(status); }
  if (dept_code) { where.push('dept_code=?'); params.push(dept_code); }
  if (assignee_user) { where.push('assignee_user=?'); params.push(assignee_user); }
  if (assignee_agent) { where.push('assignee_agent=?'); params.push(assignee_agent); }
  const lim = Math.min(Math.max(Math.trunc(Number(limit)) || 100, 1), 500);
  return c.query(`SELECT * FROM ai_tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${lim}`, params);
}

/**
 * Quet task tre SLA: danh dau escalated + mo fallback cho nguoi.
 * Idempotent (chi chuyen task con mo, chua escalated).
 */
/**
 * Quet task tre SLA va escalate.
 *
 * Truoc day chi lay MOT lo 200 dong `ORDER BY id LIMIT 200`. Khi backlog lon hon
 * 200, cac task co id cao (task moi tao) khong bao gio duoc xu ly vi
 * `escalated = FALSE` cua lo dau van con day hang doi => task tre SLA bi "doi
 * vinh vien" (dung loi test sla1 the hien khi chay ca suite). Nay: lap theo
 * trang cho toi khi hang doi het hoac het ngan sach `maxBatches`.
 */
async function scanSlaBreaches(conn, { now = new Date().toISOString(), maxBatches = 20 } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const BATCH = 200;
  let checked = 0;
  let escalated = 0;
  // Cursor theo id: moi vong lay tiep cac dong sau id da xu ly. Neu task khong
  // chuyen duoc trang thai, `escalated` van FALSE nhung id da qua cursor nen
  // khong bi xu ly lap vo han trong cung 1 lan quet.
  let cursor = 0;
  for (let round = 0; round < maxBatches; round++) {
    const rows = await c.query(
      "SELECT * FROM ai_tasks WHERE sla_due_at IS NOT NULL AND sla_due_at < ? AND escalated = FALSE AND status NOT IN ('completed','cancelled','failed','escalated') AND id > ? ORDER BY id LIMIT ?",
      [now, cursor, BATCH]
    );
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;
    checked += rows.length;
    for (const t of rows) {
      // Khong nem loi ca lan quet vi 1 task o trang thai khong chuyen duoc:
      // ghi nhan va bo qua (task van con nguyen, se xu ly lan sau).
      try {
        await transition(c, t.id, 'escalated', { actor: 'orchestrator', actorType: 'ai', note: 'Tre SLA tu dong escalate' });
        await c.run('UPDATE ai_tasks SET escalated=TRUE WHERE id=?', [t.id]);
        // F-02: 1 fallback dang mo cho 1 task (khong tao trung khi quet lap lai).
        await openFallbackOnce(c, { taskId: t.id, agentKey: t.assignee_agent, reason: `Task tre SLA (${t.code})` });
        escalated += 1;
      } catch (e) {
        try { require('../../common/logger').warn('sla escalate fail', { task: t.id, msg: String(e.message).slice(0, 200) }); } catch { /* best-effort */ }
      }
    }
    if (rows.length < BATCH) break;
  }
  return { checked, escalated };
}

/**
 * F-02: mo hang doi nguoi cho task MOT lan duy nhat (nguyen tu).
 *
 * Nhieu duong (worker, SLA, failover, reconciliation) co the cung mo fallback cho
 * 1 task trong cung thoi diem. Unique partial index
 * `uq_ai_fallback_one_open_per_task` bao ve o DB; ham nay dung ON CONFLICT de
 * khong lam abort transaction cua caller.
 *
 * @returns {Promise<number|null>} id cua fallback dang mo (moi hoac da co)
 */
async function openFallbackOnce(c, { taskId = null, agentKey = null, reason, severity = 'high', payload = null }) {
  const db = require('../../common/db');
  const conn = (c && c.run) ? c : db;
  const p = payload == null ? null : (typeof payload === 'string' ? payload : JSON.stringify(payload).slice(0, 4000));
  const r = await conn.run(
    `INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,?,'open',?)
     ON CONFLICT (task_id) WHERE task_id IS NOT NULL AND status IN ('open','taken_over') DO NOTHING`,
    [taskId, agentKey, String(reason).slice(0, 500), severity, p]
  );
  if (Number(r?.changes || 0) === 1) return r.lastInsertRowid;
  if (taskId == null) return null;
  const row = await conn.get("SELECT id FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over') ORDER BY id LIMIT 1", [taskId]);
  return row?.id ?? null;
}

/**
 * F-02 (V17.957): doi soat task dang mo ma KHONG co owner (agent/user).
 *
 * Truoc day nhung task nay nam im trong 'queued' mai mai: worker chi lay task co
 * `assignee_agent`, khong ai thong bao, khong ai phat hien. Ham nay:
 *   - phan loai task khong owner theo execution mode con kha thi;
 *   - thu phuc hoi theo policy (giao cho nguoi phu hop trong phong ban);
 *   - escalate + mo fallback neu khong the, kem ly do ro rang;
 *   - IDEMPOTENT: chay lai khong tao assignment/fallback trung;
 *   - ghi audit trail (ai_task_events) cho moi thay doi.
 *
 * KHONG tu giao cho agent chi vi agent ton tai (giu nguyen chinh sach cu).
 */
async function reconcileUnownedTasks(conn, { now = new Date().toISOString(), limit = 200, dryRun = false } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const rows = await c.query(
    `SELECT t.* FROM ai_tasks t
      WHERE t.status IN ('queued','assigned','accepted')
        AND t.assignee_agent IS NULL AND t.assignee_user IS NULL
        AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=t.id AND f.status IN ('open','taken_over'))
      ORDER BY t.id LIMIT ${Math.min(Math.max(Number(limit) || 200, 1), 500)}`
  );
  const out = { scanned: rows.length, recovered: 0, escalated: 0, skipped: 0, dry_run: !!dryRun, details: [] };
  const nowMs = new Date(now).getTime();
  const isDue = (v) => v != null && new Date(v).getTime() <= nowMs;

  for (const t of rows) {
    const overdue = isDue(t.assignment_deadline_at);
    // 1) Thu giao cho nguoi phu hop trong phong ban (khong doan neu khong ro).
    let pick = null;
    try {
      if (t.dept_code) pick = await require('./workforce').pickAssignee(c, { dept_code: t.dept_code });
    } catch { pick = null; }
    if (pick && pick.user_id) {
      if (!dryRun) {
        // Giao viec NGUYEN TU: chi thanh cong khi task van chua co owner
        // => 2 reconciler dong thoi khong giao 2 lan / ghi 2 event.
        const up = await c.run(
          `UPDATE ai_tasks SET assignee_user=?, assignment_deadline_at=NULL,
                  status=CASE WHEN status='queued' THEN 'assigned' ELSE status END, updated_at=?
            WHERE id=? AND assignee_user IS NULL AND assignee_agent IS NULL`,
          [pick.user_id, new Date().toISOString(), t.id]
        );
        if (Number(up?.changes || 0) === 1) {
          await c.run(
            'INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,?,?)',
            [t.id, t.status, t.status === 'queued' ? 'assigned' : t.status, 'reconciler', 'system',
              `doi soat: task khong owner, giao cho ${pick.username} (${t.dept_code || 'khong ro phong ban'})`]
          );
        } else {
          out.skipped += 1;
          out.details.push({ task: t.code, action: 'raced' });
          continue;
        }
      }
      out.recovered += 1;
      out.details.push({ task: t.code, action: 'assigned', user: pick.username });
      continue;
    }
    // 2) Khong giao duoc: chi escalate khi da qua hen, neu khong thi doi.
    if (!overdue) { out.skipped += 1; out.details.push({ task: t.code, action: 'wait', deadline: t.assignment_deadline_at }); continue; }
    if (!dryRun) {
      // Chi 1 fallback mo cho 1 task (unique index bao ve o DB).
      const fbId = await openFallbackOnce(c, {
        taskId: t.id, agentKey: t.assignee_agent,
        reason: `Task khong co nguoi/agent phu trach qua han (${t.code})`,
        payload: { dept_code: t.dept_code, deadline: t.assignment_deadline_at, source: t.source },
      });
      const hadEvent = await c.get(
        "SELECT id FROM ai_task_events WHERE task_id=? AND note LIKE 'Khong the giao viec:%' LIMIT 1", [t.id]);
      if (fbId && !hadEvent) {
        await c.run(
          "INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,'reconciler','system',?)",
          [t.id, t.status, t.status, `Khong the giao viec: da mo hang doi nguoi (${t.code})`]
        );
      }
      if (fbId && !hadEvent) out.escalated += 1;
      else out.skipped += 1;
    } else {
      out.escalated += 1;
    }
    out.details.push({ task: t.code, action: 'escalated', deadline: t.assignment_deadline_at });
  }
  return out;
}

module.exports = {
  TASK_FLOW, STATUSES, TERMINAL, assertTransition, slaHoursFor, lockWorkerClaim,
  createTask, transition, assign, addEvidence, listTasks, scanSlaBreaches, reconcileUnownedTasks, openFallbackOnce,
  ASSIGN_WAIT_MINUTES,
  buildVerification: (conn, id, opts) => require('./verification').buildVerification(conn, id, opts),
};
