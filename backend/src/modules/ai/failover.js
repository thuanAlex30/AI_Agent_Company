'use strict';
// failover.js — KHI AI GAP SU CO (§VI). Doanh nghiep phai tiep tuc chay.
//
// Bat bien:
//   - KHONG danh dau task "hoan thanh gia" khi AI loi.
//   - KHONG thuc thi 1 hanh dong 2 lan (idempotency key cua gateway lo).
//   - KHONG mat su kien chua xu ly (ai_events giu 'pending'/'dead').
//   - KHONG tu mo quyen de "chay tiep".
//   - Ghi nhan CHINH XAC task bi gian doan => 'interrupted'.
//   - Chuyen viec phu hop sang NGUOI (ai_fallback).
//   - Thong bao cho nguoi truc.
//   - AI phuc hoi: doi soat truoc khi tiep tuc, KHONG ghi de ket qua cua nguoi.

const db = require('../../common/db');
const logger = require('../../common/logger');

const FAIL_THRESHOLD = Number(process.env.AI_CIRCUIT_FAIL_THRESHOLD || 5);
const RESET_MS = Number(process.env.AI_CIRCUIT_RESET_MS || 60000);

/**
 * Ghi nhan 1 lan loi cua agent. Du nguong => mo circuit (open) va dua task
 * dang chay cua agent do sang hang doi nguoi.
 */
async function recordFailure(agentKey, reason) {
  return db.tx(async (c) => {
    const row = await c.get('SELECT * FROM ai_agents WHERE key=? FOR UPDATE', [agentKey]);
    if (!row) return { agent: agentKey, tracked: false };
    if (row.status === 'disabled') return { agent: agentKey, circuit: row.circuit_state, disabled: true };
    const fails = Number(row.consecutive_failures || 0) + 1;
    const open = row.circuit_state === 'half_open' || fails >= FAIL_THRESHOLD;
    await c.run(
      "UPDATE ai_agents SET consecutive_failures=?, circuit_state=?, opened_at=?, status=?, updated_at=? WHERE key=?",
      [fails, open ? 'open' : row.circuit_state, open ? new Date().toISOString() : row.opened_at, open ? 'degraded' : row.status, new Date().toISOString(), agentKey]
    );
    let moved = 0;
    if (open) moved = await interruptAgentTasks(c, agentKey, `Circuit open: ${String(reason || '').slice(0, 200)}`);
    return { agent: agentKey, failures: fails, circuit: open ? 'open' : row.circuit_state, interrupted: moved };
  });
}

/** Thanh cong => dong circuit lai (chi khi da het thoi gian cho). */
async function recordSuccess(agentKey) {
  return db.tx(async (c) => {
    const row = await c.get('SELECT * FROM ai_agents WHERE key=? FOR UPDATE', [agentKey]);
    if (!row) return { agent: agentKey, tracked: false };
    // Agent bi TAT boi quan tri: thanh cong khong duoc tu bat lai.
    if (row.status === 'disabled') {
      await c.run('UPDATE ai_agents SET last_heartbeat_at=?, updated_at=? WHERE key=?', [new Date().toISOString(), new Date().toISOString(), agentKey]);
      return { agent: agentKey, circuit: row.circuit_state, disabled: true };
    }
    if (row.circuit_state === 'closed') {
      const now = new Date().toISOString();
      await c.run('UPDATE ai_agents SET consecutive_failures=0, last_heartbeat_at=?, updated_at=? WHERE key=?', [now, now, agentKey]);
      return { agent: agentKey, circuit: 'closed' };
    }
    const openedAt = row.opened_at ? new Date(row.opened_at).getTime() : 0;
    const cooled = !openedAt || Date.now() - openedAt >= RESET_MS;
    if (row.circuit_state === 'half_open' || (row.circuit_state === 'open' && cooled)) {
      await c.run("UPDATE ai_agents SET circuit_state='closed', consecutive_failures=0, opened_at=NULL, status='online', updated_at=? WHERE key=?", [new Date().toISOString(), agentKey]);
      return { agent: agentKey, circuit: 'closed' };
    }
    await c.run('UPDATE ai_agents SET last_heartbeat_at=?, updated_at=? WHERE key=?', [new Date().toISOString(), new Date().toISOString(), agentKey]);
    return { agent: agentKey, circuit: row.circuit_state };
  });
}

/**
 * Agent co duoc chay khong (circuit breaker).
 *
 * HALF-OPEN chi cho DUNG 1 request thu: chuyen open -> half_open bang UPDATE co
 * dieu kien (nguyen tu). Neu nhieu request cung thay 'open' nhu truoc day thi
 * tat ca cung chay "thu" => dong loat vao agent dang loi.
 */
async function canRun(agentKey) {
  const row = await db.get('SELECT circuit_state, opened_at, status FROM ai_agents WHERE key=?', [agentKey]);
  if (!row) return { allowed: true, reason: 'agent chua dang ky (chay lan dau)' };
  if (row.status === 'disabled') return { allowed: false, reason: 'agent bi tat' };
  if (row.circuit_state === 'open') {
    const openedAt = row.opened_at ? new Date(row.opened_at).getTime() : 0;
    if (Date.now() - openedAt < RESET_MS) return { allowed: false, reason: 'circuit open (cho phuc hoi)' };
    // Gianh quyen thu: chi 1 request doi duoc open -> half_open.
    const claimed = await db.run(
      "UPDATE ai_agents SET circuit_state='half_open', updated_at=? WHERE key=? AND status<>'disabled' AND circuit_state='open' AND opened_at IS NOT DISTINCT FROM ?",
      [new Date().toISOString(), agentKey, row.opened_at]
    );
    if (!Number(claimed?.changes || 0)) return { allowed: false, reason: 'circuit half-open: request khac dang thu' };
    return { allowed: true, halfOpen: true, reason: 'circuit half-open: thu 1 lan' };
  }
  if (row.circuit_state === 'half_open') {
    // Da co request thu khac dang chay.
    return { allowed: false, reason: 'circuit half-open: dang co 1 lan thu' };
  }
  return { allowed: true, reason: row.circuit_state };
}

/**
 * Task dang chay cua agent => 'interrupted' + hang doi nguoi.
 * KHONG dat 'completed'. KHONG xoa task.
 */
async function interruptAgentTasks(c, agentKey, reason) {
  const rows = await c.query(
    "SELECT * FROM ai_tasks WHERE assignee_agent=? AND status IN ('assigned','accepted','in_progress','blocked','verification_pending') ORDER BY id LIMIT 200",
    [agentKey]
  );
  let n = 0;
  for (const t of rows) {
    try {
      const moved = await c.run(
        `UPDATE ai_tasks SET status='interrupted', updated_at=?, claimed_by=NULL, claim_expires_at=NULL,
                lease_heartbeat_at=NULL, claim_generation=COALESCE(claim_generation,0)+1
          WHERE id=? AND status=? AND assignee_agent=?
            AND NOT EXISTS (SELECT 1 FROM ai_fallback WHERE task_id=ai_tasks.id AND status='taken_over')`,
        [new Date().toISOString(), t.id, t.status, agentKey]);
      if (!moved.changes) continue;
      await c.run("INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,'failover','system',?)",
        [t.id, t.status, 'interrupted', String(reason).slice(0, 300)]);
      // F-02: 1 fallback dang mo cho 1 task (unique index o DB).
      await require('./tasks').openFallbackOnce(c, {
        taskId: t.id, agentKey, reason: String(reason).slice(0, 400),
        payload: { code: t.code, prev_status: t.status },
      });
      n += 1;
    } catch (e) {
      logger.warn('interrupt task fail', { task: t.id, msg: String(e.message).slice(0, 150) });
    }
  }
  return n;
}

/**
 * Nguoi tiep quan 1 muc trong hang doi fallback.
 *
 * Bat bien (§V.3):
 *   - Chi nguoi co quyen (`ai.takeover`) VA dung pham vi phong ban duoc tiep quan.
 *   - Fallback phai con `open`; tiep quan 2 lan => chi 1 nguoi thang (UPDATE co dieu kien).
 *   - Cap nhat fallback + task trong CUNG transaction, dong bo lich su event.
 *   - AI KHONG lay lai viec nguoi da tiep quan (reconcile kiem tra assignee_user).
 */
async function takeOver(conn, id, user, note = null) {
  if (!conn || conn === db) return db.tx((c) => takeOver(c, id, user, note));
  const c = conn;
  const { AppError } = require('../../common/errors');
  const { canAccessDept, resolveScope } = require('../../common/scope');
  const policy = require('./policy');
  const uid = db.asNumericId(user?.id);
  if (uid == null) throw new AppError('AUTH', 'Chua dang nhap', 401);
  if (!policy.roleHas(user.role, 'ai.takeover')) {
    throw new AppError('FORBIDDEN', `Vai ${user.role} khong co quyen tiep quan`, 403);
  }
  const row = await c.get('SELECT * FROM ai_fallback WHERE id=?', [id]);
  if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay muc fallback', 404);
  if (row.status !== 'open') {
    // Idempotent CHI khi chinh nguoi do da tiep quan; nguoi khac => 409.
    if (row.status === 'taken_over' && db.asNumericId(row.assigned_user) === uid) return row;
    throw new AppError('CONFLICT', `Muc fallback da duoc xu ly (${row.status})`, 409);
  }
  const task = row.task_id ? await c.get('SELECT * FROM ai_tasks WHERE id=? FOR UPDATE', [row.task_id]) : null;
  if (row.task_id != null && !task) throw new AppError('CONFLICT', 'Nhiệm vụ không còn tồn tại.', 409);
  if (task && ['completed', 'cancelled'].includes(task.status)) {
    throw new AppError('CONFLICT', 'Nhiệm vụ đã đóng.', 409);
  }
  const dept = task ? task.dept_code : null;
  const s = resolveScope(user);
  if (!s.allDepts && dept && !canAccessDept(user, dept)) {
    throw new AppError('FORBIDDEN', `Muc fallback thuoc phong ban ${dept} ngoai pham vi cua ban`, 403);
  }
  if (!s.allDepts && !dept && row.assigned_user != null && db.asNumericId(row.assigned_user) !== uid) {
    throw new AppError('FORBIDDEN', 'Muc fallback da chi dinh cho nguoi khac', 403);
  }
  // Cap nhat NGUYEN TU: 2 nguoi tiep quan dong thoi => chi 1 thang.
  const claim = await c.run(
    "UPDATE ai_fallback SET status='taken_over', assigned_user=?, resolution_note=? WHERE id=? AND status='open' AND task_id IS NOT DISTINCT FROM ?::bigint AND assigned_user IS NOT DISTINCT FROM ?::bigint",
    [uid, note ? String(note).slice(0, 500) : null, id, row.task_id, row.assigned_user]
  );
  if (!Number(claim?.changes || 0)) throw new AppError('CONFLICT', 'Muc fallback vua duoc nguoi khac tiep quan', 409);
  if (row.task_id) {
    await c.run(`UPDATE ai_tasks SET assignee_user=?, claimed_by=NULL, claim_expires_at=NULL,
                   lease_heartbeat_at=NULL, claim_generation=COALESCE(claim_generation,0)+1, updated_at=? WHERE id=?`,
      [uid, new Date().toISOString(), row.task_id]);
    await c.run("INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,'human',?)",
      [row.task_id, task.status, task.status, user.username || 'human', String(note || 'Nguoi tiep quan tu fallback').slice(0, 300)]);
  }
  return c.get('SELECT * FROM ai_fallback WHERE id=?', [id]);
}

/**
 * AI PHUC HOI: doi soat truoc khi tiep tuc.
 * - Khong dung lai task nguoi da dong (khong ghi de ket qua con nguoi).
 * - Task interrupted con hop le => dua ve queued de lam lai AN TOAN
 *   (gateway idempotent => khong thuc thi hanh dong trung).
 */
async function reconcile(agentKey = null) {
  return db.tx(async (c) => {
    const params = [];
    let where = "t.status='interrupted'";
    if (agentKey) { where += ' AND t.assignee_agent=?'; params.push(agentKey); }
    const rows = await c.query(
      `SELECT t.*, (SELECT COUNT(*) FROM ai_fallback f WHERE f.task_id=t.id AND f.status IN ('open','taken_over')) AS fallback_open
         FROM ai_tasks t WHERE ${where} ORDER BY t.id LIMIT 200`, params);
    let requeued = 0, keptHuman = 0;
    for (const t of rows) {
      // Nguoi da tiep quan => KHONG lay lai (fallback open/taken_over hoac da co assignee_user).
      if (Number(t.fallback_open || 0) > 0 || t.assignee_user) { keptHuman += 1; continue; }
      try {
        // Chi doi khi van con interrupted va KHONG co nguoi (kiem tra lai trong cau lenh).
        // F-02: task quay lai 'queued' khong owner phai co hen gio xu ly (DB CHECK + reconciler).
        const r = await c.run(
          `UPDATE ai_tasks SET status='queued', assignee_agent=NULL, claimed_by=NULL, claim_expires_at=NULL,
                  assignment_deadline_at=COALESCE(assignment_deadline_at, ?), updated_at=?
            WHERE id=? AND status='interrupted' AND assignee_user IS NULL
              AND NOT EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=ai_tasks.id AND f.status IN ('open','taken_over'))`,
          [new Date(Date.now() + require('./tasks').ASSIGN_WAIT_MINUTES * 60000).toISOString(), new Date().toISOString(), t.id]
        );
        if (!Number(r?.changes || 0)) { keptHuman += 1; continue; }
        await c.run("INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,'orchestrator','ai','phuc hoi: dua ve queued sau doi soat')",
          [t.id, 'interrupted', 'queued']);
        requeued += 1;
      } catch (e) { logger.warn('reconcile task fail', { task: t.id, msg: String(e.message).slice(0, 150) }); }
    }
    // Su kien 'dead' => thu lai MOT lan sau phuc hoi (khong reset attempts ve 0:
    // neu reset se thanh vong lap retry vo han; dedupe_key giu nguyen nen khong
    // tao plan/task trung).
    const ev = await c.run(
      "UPDATE ai_events SET status='pending', attempts=GREATEST(COALESCE(attempts,0)-1,0), locked_until=NULL, locked_by=NULL WHERE status='dead'"
    );
    return { checked: rows.length, requeued, keptHuman, eventsRequeued: Number(ev.changes || 0) };
  });
}

/**
 * Tong quan suc khoe AI cho Control Tower (du lieu that).
 *
 * V15.2: khi co `user`, dem events/fallback theo PHAM VI nguoi xem (khong dua
 * so lieu toan doanh nghiep cho tai khoan phong ban) va chi tra agent trong
 * pham vi. Khong truyen user = nguoi goi noi bo (worker / tool da scope rieng).
 */
async function health(conn, user = null) {
  const c = conn && conn.run ? conn : db;
  const { scopeParams, fallbackScopeWhere } = require('./scope-guard');
  const sp = user ? scopeParams(user) : { all: true };
  const deptEvent = user ? require('./scope-guard').deptScopeWhere(user, { column: 'e.dept_code' }) : { sql: 'TRUE', params: [] };
  const fbScope = user ? fallbackScopeWhere(user) : { sql: 'TRUE', params: [] };
  const agents = await c.query('SELECT key,department,status,circuit_state,consecutive_failures,opened_at,last_heartbeat_at FROM ai_agents ORDER BY key');
  const ev = await c.get(
    `SELECT SUM(CASE WHEN e.status='pending' THEN 1 ELSE 0 END) p,
            SUM(CASE WHEN e.status='dead' THEN 1 ELSE 0 END) d,
            SUM(CASE WHEN e.status='processing' THEN 1 ELSE 0 END) pr
       FROM ai_events e WHERE ${deptEvent.sql}`, deptEvent.params);
  const fb = await c.get(
    `SELECT SUM(CASE WHEN f.status='open' THEN 1 ELSE 0 END) o, SUM(CASE WHEN f.status='taken_over' THEN 1 ELSE 0 END) t
       FROM ai_fallback f WHERE ${fbScope.sql}`, fbScope.params);
  // Chi agent trong pham vi moi tinh vao trang thai he thong cua nguoi xem.
  const visible = user
    ? require('./scope-guard').filterAgentStatus(user, agents.map((a) => ({ ...a, dept: a.department })))
    : agents;
  const openAgents = visible.filter((a) => a && a.circuit_state === 'open').length;
  return {
    // Khong co agent nao dang mo circuit + khong co su kien chet => healthy.
    status: openAgents > 0 || Number(ev?.d || 0) > 0 ? 'degraded' : 'healthy',
    agents: visible.filter(Boolean).map((a) => ({ ...a, consecutive_failures: Number(a.consecutive_failures || 0) })),
    events: { pending: Number(ev?.p || 0), processing: Number(ev?.pr || 0), dead: Number(ev?.d || 0) },
    fallback: { open: Number(fb?.o || 0), taken_over: Number(fb?.t || 0) },
    circuit_open: openAgents,
    scope: user ? { level: sp.all ? 'enterprise' : 'department', depts: sp.all ? 'ALL' : sp.depts } : { level: 'enterprise' },
  };
}

module.exports = {
  recordFailure, recordSuccess, canRun, interruptAgentTasks, takeOver, reconcile, health,
  FAIL_THRESHOLD, RESET_MS,
};
