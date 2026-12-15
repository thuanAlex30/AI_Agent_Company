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

/**
 * Tao task. Idempotent theo `idempotency_key`.
 * @param conn tx conn
 */
async function createTask(conn, {
  objective, dept_code = null, assignee_agent = null, assignee_user = null,
  priority = 'normal', due_at = null, plan_id = null, parent_task_id = null,
  source = 'plan', instructions = null, autonomy_level = 1,
  requires_verification = true, verification_method = null,
  idempotency_key = null, created_by_agent = null, sla_due_at = null,
}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!objective || !String(objective).trim()) throw new AppError('VALIDATION', 'Task can muc tieu', 400);
  if (!['low', 'normal', 'high', 'urgent'].includes(priority)) throw new AppError('VALIDATION', 'priority khong hop le', 400);
  if (!STATUSES.includes('queued')) throw new AppError('INTERNAL', 'state machine loi', 500);

  if (idempotency_key) {
    const dup = await c.get('SELECT * FROM ai_tasks WHERE idempotency_key=?', [idempotency_key]);
    if (dup) return { ...dup, deduped: true };
  }
  const code = newCode();
  const sla = sla_due_at || addHours(null, slaHoursFor(priority));
  const status = (assignee_agent || assignee_user) ? 'assigned' : 'queued';
  const r = await c.run(
    `INSERT INTO ai_tasks(code,plan_id,parent_task_id,source,created_by_agent,assignee_agent,assignee_user,dept_code,
       objective,instructions,priority,status,autonomy_level,due_at,sla_due_at,requires_verification,verification_method,idempotency_key)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [code, plan_id, parent_task_id, source, created_by_agent, assignee_agent, assignee_user, dept_code,
      String(objective).slice(0, 2000), instructions ? String(instructions).slice(0, 8000) : null,
      priority, status, autonomy_level, due_at, sla, requires_verification ? 1 : 0, verification_method, idempotency_key]
  );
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
  const task = await c.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
  if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
  if (TERMINAL.has(task.status)) throw new AppError('VALIDATION', 'Task da dong, khong gan lai', 400);
  await c.run('UPDATE ai_tasks SET assignee_agent=COALESCE(?,assignee_agent), assignee_user=COALESCE(?,assignee_user), updated_at=? WHERE id=?',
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
async function listTasks(conn, { status = null, dept_code = null, assignee_user = null, assignee_agent = null, limit = 100 } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const where = [];
  const params = [];
  if (status) { where.push('status=?'); params.push(status); }
  if (dept_code) { where.push('dept_code=?'); params.push(dept_code); }
  if (assignee_user) { where.push('assignee_user=?'); params.push(assignee_user); }
  if (assignee_agent) { where.push('assignee_agent=?'); params.push(assignee_agent); }
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return c.query(`SELECT * FROM ai_tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${lim}`, params);
}

/**
 * Quet task tre SLA: danh dau escalated + mo fallback cho nguoi.
 * Idempotent (chi chuyen task con mo, chua escalated).
 */
async function scanSlaBreaches(conn, { now = new Date().toISOString() } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  const rows = await c.query(
    "SELECT * FROM ai_tasks WHERE sla_due_at IS NOT NULL AND sla_due_at < ? AND escalated = FALSE AND status NOT IN ('completed','cancelled','failed','escalated') ORDER BY id LIMIT 200",
    [now]
  );
  let escalated = 0;
  for (const t of rows) {
    // Khong nem loi ca lan quet vi 1 task o trang thai khong chuyen duoc:
    // ghi nhan va bo qua (task van con nguyen, se xu ly lan sau).
    try {
      await transition(c, t.id, 'escalated', { actor: 'orchestrator', actorType: 'ai', note: 'Tre SLA tu dong escalate' });
      await c.run('UPDATE ai_tasks SET escalated=TRUE WHERE id=?', [t.id]);
      await c.run(
        "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status) VALUES(?,?,?,'high','open')",
        [t.id, t.assignee_agent, `Task tre SLA (${t.code})`]
      );
      escalated += 1;
    } catch (e) {
      try { require('../../common/logger').warn('sla escalate fail', { task: t.id, msg: String(e.message).slice(0, 200) }); } catch { /* best-effort */ }
    }
  }
  return { checked: rows.length, escalated };
}

module.exports = {
  TASK_FLOW, STATUSES, TERMINAL, assertTransition, slaHoursFor,
  createTask, transition, assign, addEvidence, listTasks, scanSlaBreaches,
  buildVerification: (conn, id, opts) => require('./verification').buildVerification(conn, id, opts),
};
