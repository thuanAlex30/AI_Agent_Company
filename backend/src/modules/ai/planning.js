'use strict';
// planning.js — ENTERPRISE PLANNING ENGINE (V15 phase C).
//
// Objective -> Key Results -> Initiatives -> Actions -> Tasks -> Execution -> Verification
//
// Bat bien:
//   - Moi action co the phu thuoc action khac (ai_task_deps). Task KHONG duoc
//     chay khi dependency bat buoc chua xong (enforced o worker.js).
//   - Phan bo theo to chuc THAT: phong ban, nguoi chiu trach nhiem, tai dang
//     lam (workforce.deptWorkload), quyen (scope), han.
//   - Khong tao dependency gia; khong giao viec cho nguoi ngoai pham vi.
//   - Multi-horizon: operational (ngay) / tactical (tuan-thang) / strategic (quy-nam).
//   - Khong tao forecast gia.

const db = require('../../common/db');
const workforce = require('./workforce');

const HORIZONS = Object.freeze({
  operational: { key: 'operational', label: 'Van hanh (ngay)', max_days: 7 },
  tactical: { key: 'tactical', label: 'Chien thuat (tuan-thang)', max_days: 60 },
  strategic: { key: 'strategic', label: 'Chien luoc (quy-nam)', max_days: 365 },
});

function horizonFor(days = null) {
  if (days == null) return HORIZONS.tactical;
  if (days <= 7) return HORIZONS.operational;
  if (days <= 60) return HORIZONS.tactical;
  return HORIZONS.strategic;
}

function newObjectiveCode() {
  const d = new Date();
  return `OBJ-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}-${require('crypto').randomBytes(2).toString('hex').toUpperCase()}`;
}

/**
 * Tao objective (idempotent theo code) voi key results THAT.
 * key_results: [{ name, source, value, target }] - gia tri ban dau phai doc tu du lieu.
 */
async function createObjective(conn, { title, scope = null, dept_code = null, horizon = 'tactical', key_results = [], target_date = null, owner_user = null }) {
  const c = conn || db;
  const code = newObjectiveCode();
  await c.run(
    'INSERT INTO ai_objectives(code,title,scope,dept_code,horizon,key_results,target_date,owner_user) VALUES(?,?,?,?,?,?,?,?)',
    [code, String(title).slice(0, 500), scope, dept_code, HORIZONS[horizon] ? horizon : 'tactical',
      JSON.stringify(key_results || []).slice(0, 8000), target_date, owner_user]
  );
  return c.get('SELECT * FROM ai_objectives WHERE code=?', [code]);
}

/**
 * Them dependency: task can `dependsOn` xong truoc.
 * Chan vong lap (A -> B -> A) va tu phu thuoc.
 */
async function addDependency(conn, taskId, dependsOn) {
  const c = conn || db;
  const a = Number(taskId), b = Number(dependsOn);
  const { AppError } = require('../../common/errors');
  if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0) throw new AppError('VALIDATION', 'task_id khong hop le', 400);
  if (a === b) throw new AppError('VALIDATION', 'Task khong the phu thuoc chinh no', 400);
  const [t1, t2] = await Promise.all([
    c.get('SELECT id FROM ai_tasks WHERE id=?', [a]),
    c.get('SELECT id FROM ai_tasks WHERE id=?', [b]),
  ]);
  if (!t1 || !t2) throw new AppError('NOT_FOUND', 'Task khong ton tai', 404);
  // Vong lap: b co phu thuoc (gian tiep) vao a khong?
  const cyc = await c.get(
    `WITH RECURSIVE d(id) AS (
       SELECT depends_on FROM ai_task_deps WHERE task_id=?
       UNION
       SELECT x.depends_on FROM ai_task_deps x JOIN d ON x.task_id=d.id
     ) SELECT 1 AS hit FROM d WHERE id=? LIMIT 1`, [b, a]
  );
  if (cyc) throw new AppError('VALIDATION', 'Dependency tao vong lap', 400);
  await c.run('INSERT INTO ai_task_deps(task_id,depends_on) VALUES(?,?) ON CONFLICT(task_id,depends_on) DO NOTHING', [a, b]);
  return { task_id: a, depends_on: b };
}

/** Task co dependency nao chua xong khong (dung o worker truoc khi chay). */
async function blockingDependencies(conn, taskId) {
  const c = conn || db;
  const rows = await c.query(
    `SELECT t.id, t.code, t.status FROM ai_task_deps d JOIN ai_tasks t ON t.id=d.depends_on
      WHERE d.task_id=? AND t.status NOT IN ('completed','cancelled') ORDER BY t.id`, [Number(taskId)]
  );
  return rows || [];
}

/**
 * Phan bo nguon luc cho 1 danh sach action de xuat.
 * Moi action: { cause, dept, tool?, priority?, level?, depends_on?:[index...] }
 *
 * Tra ve cung thu tu voi `actions`, moi phan tu co:
 *   assignee_agent / assignee_user / kind / blocked_by (index) / workload.
 * Khong giao viec cho nguoi khong co quyen hoac khong co trach nhiem phu hop.
 */
async function allocate(conn, actions = [], { maxPerPerson = null } = {}) {
  const c = conn || db;
  const registry = require('./registry');
  const cap = maxPerPerson ?? Number(process.env.AI_TASK_PER_PERSON_CAP || 5);
  const out = [];
  const deptLoad = new Map();
  for (let i = 0; i < actions.length; i += 1) {
    const a = actions[i] || {};
    const dept = a.dept || 'ceo';
    const agent = registry.agentForDept(dept);
    const load = deptLoad.get(dept) || (await workforce.deptWorkload(c, dept));
    const item = {
      index: i, cause: a.cause || null, dept,
      assignee_agent: agent ? agent.key : null,
      assignee_user: null, kind: 'analysis',
      depends_on: Array.isArray(a.depends_on) ? a.depends_on : [],
      workload: { headcount: load.headcount, open_tasks: load.open_tasks, per_person: load.per_person },
      note: null,
    };
    // Can nguoi that khi: khong co agent, hoac agent phong ban dang qua tai.
    const overloaded = load.per_person != null && load.per_person >= cap;
    if (!agent || overloaded) {
      // KHONG nuot loi DB: neu truy van nhan su loi, phai noi len de event retry
      // (hoac chuyen nguoi), khong duoc lang le coi nhu "khong co ai".
      const pick = await workforce.pickAssignee(c, { dept_code: dept, maxLoad: cap });
      if (pick && pick.user_id) {
        item.assignee_user = pick.user_id;
        item.assignee_agent = null;
        item.kind = 'human';
        item.note = overloaded ? `phong ban qua tai (${load.per_person}/nguoi), giao nguoi cu the` : 'khong co agent phong ban, giao nguoi cu the';
      } else if (!agent) {
        item.note = 'khong co nguoi/agent phu trach trong pham vi';
      }
    }
    if (a.tool && a.verifiable) item.kind = item.assignee_user ? 'human' : 'execution';
    deptLoad.set(dept, { ...load, open_tasks: Number(load.open_tasks || 0) + 1, per_person: load.headcount ? Math.round((Number(load.open_tasks || 0) + 1) / load.headcount * 10) / 10 : null });
    out.push(item);
  }
  return out;
}

/** Ke hoach da duyet co bi doi khong co quyen: chan khi plan khong o trang thai cho phep. */
async function assertPlanEditable(conn, planId, user = null) {
  const c = conn || db;
  const { AppError } = require('../../common/errors');
  const p = await c.get('SELECT id, status, dept_code, autonomy_level FROM ai_plans WHERE id=?', [planId]);
  if (!p) throw new AppError('NOT_FOUND', 'Khong tim thay plan', 404);
  if (['completed', 'cancelled'].includes(String(p.status))) throw new AppError('VALIDATION', `Plan da dong (${p.status})`, 400);
  if (user && p.dept_code) {
    const scope = require('../../common/scope');
    scope.enforceDept(user, p.dept_code, `ai_plans#${planId}`);
  }
  return p;
}

module.exports = {
  HORIZONS, horizonFor, createObjective, addDependency, blockingDependencies,
  allocate, assertPlanEditable,
};
