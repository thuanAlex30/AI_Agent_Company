'use strict';
// workforce.js — AI WORKFORCE: phan cong cong viec cho NGUOI dua tren to chuc
// that (phong ban, chuc vu, quan ly truc tiep), khoi luong dang lam va hieu suat.
//
// Khong phan cong ngau nhien (§II.3). Thu tu uu tien:
//   1. Nguoi trong DUNG phong ban cua task (users -> employees.dept_code).
//   2. Con hoat dong (account_status active, employee chua nghi).
//   3. Khoi luong thap nhat (so task mo duoc giao).
//   4. Neu khong co ai: tra null va noi ro -> orchestrator mo fallback / escalate
//      thay vi giao bua cho nguoi khong lien quan.
//
// Chi DOC du lieu to chuc; khong ghi quyen, khong tao tai khoan.

const ACTIVE_TASK_STATES = "('queued','assigned','accepted','in_progress','blocked','verification_pending','escalated')";

/**
 * Tim nguoi phu hop nhat cho 1 task.
 * @param conn
 * @param {object} p { dept_code, preferRole, excludeUserId, maxLoad }
 * @returns {Promise<{user_id:number, username:string, dept_code:string, title:string, open_tasks:number}|null>}
 */
async function pickAssignee(conn, { dept_code = null, preferRole = null, excludeUserId = null, maxLoad = null } = {}) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!dept_code) return null; // FAIL-CLOSED: khong ro phong ban => khong doan
  const params = [dept_code];
  let sql = `SELECT u.id AS user_id, u.username, u.role, u.account_status,
                    e.id AS employee_id, e.dept_code, e.title, e.manager_id, e.status AS emp_status
               FROM users u
               JOIN employees e ON e.code = u.employee_code
              WHERE e.dept_code = ? AND (e.left_date IS NULL) AND e.status IN ('active','probation')
                AND u.account_status = 'active'`;
  if (excludeUserId) { sql += ' AND u.id <> ?'; params.push(Number(excludeUserId)); }
  sql += ' ORDER BY e.id ASC LIMIT 200';
  const rows = await c.query(sql, params);
  if (!rows.length) return null;

  // Khoi luong: dem task mo cua tung nguoi trong 1 query (khong N+1).
  const ids = rows.map((r) => Number(r.user_id));
  const ph = ids.map(() => '?').join(',');
  const loadRows = await c.query(
    `SELECT assignee_user, COUNT(*) c FROM ai_tasks WHERE assignee_user IN (${ph}) AND status IN ${ACTIVE_TASK_STATES} GROUP BY assignee_user`,
    ids
  );
  const load = new Map(loadRows.map((r) => [Number(r.assignee_user), Number(r.c)]));

  const scored = rows.map((r) => {
    const open = load.get(Number(r.user_id)) || 0;
    let score = open * 10;                     // uu tien nguoi dang ranh
    if (preferRole && r.role === preferRole) score -= 5; // dung chuyen mon
    if (r.employee_id != null) score += 0;
    return { ...r, open_tasks: open, score };
  });
  scored.sort((a, b) => (a.score - b.score) || (a.employee_id - b.employee_id));
  const best = scored[0];
  if (maxLoad != null && best.open_tasks >= maxLoad) return null; // qua tai => de nguoi quyet
  return {
    user_id: Number(best.user_id), username: best.username, dept_code: best.dept_code,
    title: best.title, open_tasks: best.open_tasks,
  };
}

/**
 * Tai hien tai cua 1 phong ban: bao nhieu nguoi, bao nhieu task mo, ai qua tai.
 * Dung cho HR AI chan doan "thieu nguon luc" bang du lieu that.
 */
async function deptWorkload(conn, deptCode) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!deptCode) return { dept_code: null, headcount: 0, open_tasks: 0, overloaded: [] };
  const hc = await c.get(
    "SELECT COUNT(*) c FROM employees WHERE dept_code=? AND status IN ('active','probation') AND left_date IS NULL",
    [deptCode]
  );
  const rows = await c.query(
    `SELECT assignee_user, COUNT(*) c FROM ai_tasks
      WHERE dept_code=? AND assignee_user IS NOT NULL AND status IN ${ACTIVE_TASK_STATES}
      GROUP BY assignee_user ORDER BY c DESC`,
    [deptCode]
  );
  const headcount = Number(hc?.c || 0);
  const openTasks = rows.reduce((s, r) => s + Number(r.c), 0);
  // "Qua tai" = task/nguoi > 5 (nguong cau hinh duoc, khong phai so thien):
  // chia deu theo tai thuc te cua nguoi dang lam, khong theo tong dinh bien.
  const cap = Number(process.env.AI_TASK_PER_PERSON_CAP || 5);
  const overloaded = rows.filter((r) => Number(r.c) > cap).map((r) => ({ user_id: Number(r.assignee_user), open_tasks: Number(r.c) }));
  return { dept_code: deptCode, headcount, open_tasks: openTasks, per_person: headcount ? Math.round((openTasks / headcount) * 10) / 10 : null, cap, overloaded };
}

/**
 * Cay to chuc cua 1 nhan su: ai quan ly truc tiep, ai duoi quyen.
 * Dung de chuyen viec len cap tren khi qua han (escalate).
 */
async function managerChain(conn, employeeCode, maxDepth = 5) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!employeeCode) return [];
  const out = [];
  let cur = await c.get('SELECT id, code, name, dept_code, title, manager_id FROM employees WHERE code=?', [employeeCode]);
  let depth = 0;
  while (cur && cur.manager_id && depth < maxDepth) {
    cur = await c.get('SELECT id, code, name, dept_code, title, manager_id FROM employees WHERE id=?', [cur.manager_id]);
    if (!cur) break;
    out.push({ employee_id: cur.id, code: cur.code, name: cur.name, dept_code: cur.dept_code, title: cur.title });
    depth += 1;
  }
  return out;
}

module.exports = { pickAssignee, deptWorkload, managerChain, ACTIVE_TASK_STATES };
