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
    const row = await c.get('SELECT * FROM ai_agents WHERE key=?', [agentKey]);
    if (!row) return { agent: agentKey, tracked: false };
    const fails = Number(row.consecutive_failures || 0) + 1;
    const open = fails >= FAIL_THRESHOLD;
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
    const row = await c.get('SELECT * FROM ai_agents WHERE key=?', [agentKey]);
    if (!row) return { agent: agentKey, tracked: false };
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

/** Agent co duoc chay khong (circuit breaker). */
async function canRun(agentKey) {
  const row = await db.get('SELECT circuit_state, opened_at, status FROM ai_agents WHERE key=?', [agentKey]);
  if (!row) return { allowed: true, reason: 'agent chua dang ky (chay lan dau)' };
  if (row.status === 'disabled') return { allowed: false, reason: 'agent bi tat' };
  if (row.circuit_state === 'open') {
    const openedAt = row.opened_at ? new Date(row.opened_at).getTime() : 0;
    if (Date.now() - openedAt < RESET_MS) return { allowed: false, reason: 'circuit open (cho phuc hoi)' };
    return { allowed: true, halfOpen: true, reason: 'circuit half-open: thu 1 lan' };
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
      await c.run("UPDATE ai_tasks SET status='interrupted', updated_at=? WHERE id=? AND status=?", [new Date().toISOString(), t.id, t.status]);
      await c.run("INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,'failover','system',?)",
        [t.id, t.status, 'interrupted', String(reason).slice(0, 300)]);
      await c.run("INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,'high','open',?)",
        [t.id, agentKey, String(reason).slice(0, 400), JSON.stringify({ code: t.code, prev_status: t.status }).slice(0, 2000)]);
      n += 1;
    } catch (e) {
      logger.warn('interrupt task fail', { task: t.id, msg: String(e.message).slice(0, 150) });
    }
  }
  return n;
}

/** Nguoi tiep quan 1 muc trong hang doi fallback. */
async function takeOver(conn, id, user, note = null) {
  const c = conn && conn.run ? conn : db;
  const row = await c.get('SELECT * FROM ai_fallback WHERE id=?', [id]);
  if (!row) { const { AppError } = require('../../common/errors'); throw new AppError('NOT_FOUND', 'Khong tim thay muc fallback', 404); }
  if (row.status !== 'open') return row; // idempotent
  await c.run("UPDATE ai_fallback SET status='taken_over', assigned_user=?, payload=COALESCE(payload,'{}') WHERE id=?", [user?.id || null, id]);
  if (row.task_id) {
    await c.run('UPDATE ai_tasks SET assignee_user=?, updated_at=? WHERE id=?', [user?.id || null, new Date().toISOString(), row.task_id]);
    await c.run("INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,?,'human',?)",
      [row.task_id, 'interrupted', 'assigned', user?.username || 'human', String(note || 'Nguoi tiep quan tu fallback').slice(0, 300)]);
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
      // Nguoi da tiep quan => KHONG lay lai.
      if (Number(t.fallback_open || 0) > 0 || t.assignee_user) { keptHuman += 1; continue; }
      try {
        await c.run("UPDATE ai_tasks SET status='queued', assignee_agent=NULL, updated_at=? WHERE id=? AND status='interrupted'", [new Date().toISOString(), t.id]);
        await c.run("INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note) VALUES(?,?,?,'orchestrator','ai','phuc hoi: dua ve queued sau doi soat')",
          [t.id, 'interrupted', 'queued']);
        requeued += 1;
      } catch (e) { logger.warn('reconcile task fail', { task: t.id, msg: String(e.message).slice(0, 150) }); }
    }
    // Su kien 'dead' => dua lai ve pending de xu ly sau phuc hoi (dedupe_key giu nguyen
    // => neu da xu ly xong thi khong tao trung).
    const ev = await c.run("UPDATE ai_events SET status='pending', attempts=0 WHERE status='dead'");
    return { checked: rows.length, requeued, keptHuman, eventsRequeued: Number(ev.changes || 0) };
  });
}

/** Tong quan suc khoe AI cho Control Tower (du lieu that). */
async function health(conn) {
  const c = conn && conn.run ? conn : db;
  const agents = await c.query('SELECT key,status,circuit_state,consecutive_failures,opened_at,last_heartbeat_at FROM ai_agents ORDER BY key');
  const ev = await c.get("SELECT SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) p, SUM(CASE WHEN status='dead' THEN 1 ELSE 0 END) d, SUM(CASE WHEN status='processing' THEN 1 ELSE 0 END) pr FROM ai_events");
  const fb = await c.get("SELECT SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) o, SUM(CASE WHEN status='taken_over' THEN 1 ELSE 0 END) t FROM ai_fallback");
  const openAgents = agents.filter((a) => a.circuit_state === 'open').length;
  return {
    // Khong co agent nao dang mo circuit + khong co su kien chet => healthy.
    status: openAgents > 0 || Number(ev?.d || 0) > 0 ? 'degraded' : 'healthy',
    agents: agents.map((a) => ({ ...a, consecutive_failures: Number(a.consecutive_failures || 0) })),
    events: { pending: Number(ev?.p || 0), processing: Number(ev?.pr || 0), dead: Number(ev?.d || 0) },
    fallback: { open: Number(fb?.o || 0), taken_over: Number(fb?.t || 0) },
    circuit_open: openAgents,
  };
}

module.exports = {
  recordFailure, recordSuccess, canRun, interruptAgentTasks, takeOver, reconcile, health,
  FAIL_THRESHOLD, RESET_MS,
};
