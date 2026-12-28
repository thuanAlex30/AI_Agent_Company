'use strict';
// gateway-identity.js — DANH TINH UY QUYEN khi thuc thi tool (§II.2, §II.3).
//
// LO HONG CU: `/api/ai/execute` nhan thang `agent_key` tu body => bat ky ai co 1
// quyen AI cung co the "dong vai" agent dac quyen (vd `ceo`, `orchestrator`) de
// dung quyen/han muc ma agent do co. Agent phai duoc XAC THUC tu:
//   1. task that (assignee_agent) khi thuc thi cho 1 task, hoac
//   2. entry trong ai_agents (enabled, dung phong ban) khi chay thu cong,
//   3. va nguoi goi phai co quyen dieu khien agent do (khong tu nang quyen).
// Khong file nao o day tin `req.body.role`/`req.body.permissions`.

const { AppError } = require('../../common/errors');
const { canAccessDept } = require('../../common/scope');

/** Quyen dieu khien toan doanh nghiep (duoc chay bat ky agent nao). */
const GLOBAL_CONTROL = new Set(['owner', 'ceo']);

// Shared row locks keep revocation and execution serialized without blocking
// other tools delegated by the same user. Acquire after the action/task locks.
async function lockExecutor(conn, actor, agent) {
  const id = require('../../common/db').asNumericId(actor?.id);
  if (!id) throw new AppError('FORBIDDEN', 'Thieu nguoi uy quyen', 403);
  const user = await conn.get(
    `SELECT id, username, role, employee_code, auth_version FROM users
      WHERE id=? AND account_status='active' AND (locked_until IS NULL OR locked_until<=clock_timestamp())
      FOR SHARE`, [id]);
  if (!user || user.role !== actor.role || (actor.av != null && String(actor.av) !== String(user.auth_version))) {
    throw new AppError('FORBIDDEN', 'Quyen thuc thi da thay doi', 403);
  }
  const emp = user.employee_code == null ? null : await conn.get(
    'SELECT dept_code, status FROM employees WHERE code=? FOR SHARE', [user.employee_code]);
  if (user.employee_code != null && (!emp || emp.status === 'off')) {
    throw new AppError('FORBIDDEN', 'Nhan su khong con hoat dong', 403);
  }
  const fresh = { id: user.id, username: user.username, role: user.role, dept_code: emp?.dept_code ?? null };
  if (!GLOBAL_CONTROL.has(user.role) && (actor.dept_code ?? null) !== fresh.dept_code) {
    throw new AppError('FORBIDDEN', 'Phong ban da thay doi', 403);
  }
  const registered = await conn.get('SELECT department, status FROM ai_agents WHERE key=? FOR SHARE', [agent.key]);
  if (!canAccessDept(fresh, agent.dept) || !registered || registered.department !== agent.dept || registered.status === 'disabled') {
    throw new AppError('FORBIDDEN', 'Agent khong duoc phep thuc thi', 403);
  }
  return fresh;
}

/**
 * Xac dinh agent thuc thi tu ngu canh THAT (khong tu body).
 * @param {object} conn
 * @param {object} user nguoi da xac thuc (req.user)
 * @param {{taskId?: number|null, requestedAgent?: string|null}} opts
 * @returns {Promise<{agentKey: string, dept: string, source: string, task: object|null}>}
 */
async function resolveExecutorAgent(conn, user, opts = {}) {
  const requested = opts.requestedAgent ? String(opts.requestedAgent).trim().slice(0, 40) : null;
  const registry = require('./registry');
  const taskId = opts.taskId == null ? null : Number(opts.taskId);

  // 1. Co task: agent phai dung la agent duoc giao task do.
  if (taskId !== null) {
    if (!Number.isSafeInteger(taskId) || !/^[1-9]\d*$/.test(String(opts.taskId))) throw new AppError('VALIDATION', 'task_id khong hop le', 400);
    const task = await conn.get(
      'SELECT id, code, status, dept_code, assignee_agent, assignee_user, autonomy_level FROM ai_tasks WHERE id=?', [taskId]
    );
    if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
    if (!['assigned', 'accepted', 'in_progress'].includes(task.status)) {
      throw new AppError('FORBIDDEN', 'Task khong o trang thai cho phep thuc thi', 403);
    }
    if (task.assignee_user && String(task.assignee_user) !== String(user.id)) {
      throw new AppError('FORBIDDEN', 'Task dang giao cho nguoi khac', 403);
    }
    const agentKey = task.assignee_agent ? String(task.assignee_agent) : null;
    if (!agentKey) throw new AppError('FORBIDDEN', 'Task khong co agent phu trach', 403);
    if (requested && requested !== agentKey) {
      throw new AppError('FORBIDDEN', 'Khong duoc thuc thi bang agent khac agent duoc giao task', 403);
    }
    const agent = registry.getAgent(agentKey);
    // Nguoi goi khong thuoc pham vi phong ban cua agent (va khong phai cap dieu hanh) => chan.
    if (!GLOBAL_CONTROL.has(String(user.role)) &&
        (!task.dept_code || !canAccessDept(user, task.dept_code) || !canAccessDept(user, agent.dept))) {
      throw new AppError('FORBIDDEN', `Task thuoc phong ban ngoai pham vi (${task.dept_code})`, 403);
    }
    if (agent.dept && task.dept_code && agent.dept !== task.dept_code && agentKey !== registry.ORCHESTRATOR.key) {
      throw new AppError('FORBIDDEN', `Agent ${agentKey} khong so huu nghiep vu phong ban ${task.dept_code}`, 403);
    }
    return { agentKey, dept: agent.dept || null, source: 'task', task };
  }

  // 2. Khong co task: can agent duoc chi dinh va phai co quyen dieu khien.
  if (!requested) throw new AppError('VALIDATION', 'Can agent_key hoac task_id', 400);
  const agent = registry.getAgent(requested);
  const row = await conn.get('SELECT key, department, status FROM ai_agents WHERE key=?', [requested]);
  if (!row || !row.department || row.department !== agent.dept || row.status === 'disabled') {
    throw new AppError('FORBIDDEN', `Agent ${requested} dang tat`, 403);
  }
  const dept = (row && row.department) || agent.dept || null;
  const role = String(user.role || '');
  if (!GLOBAL_CONTROL.has(role)) {
    // Chi duoc dieu khien agent trong phong ban minh co tham quyen.
    if (!dept || !canAccessDept(user, dept)) {
      throw new AppError('FORBIDDEN', `Agent ${requested} thuoc phong ban ngoai pham vi cua ban`, 403);
    }
  }
  return { agentKey: requested, dept, source: 'manual', task: null };
}

module.exports = { resolveExecutorAgent, lockExecutor, GLOBAL_CONTROL };
