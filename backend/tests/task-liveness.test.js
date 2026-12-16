'use strict';
// task-liveness.test.js — V17.957 F-02: task assignment, fallback va orphan recovery.
//
// Lo hong truoc fix: createTask() dat status='queued' khi khong co assignee, trong khi
// worker chi lay task co assignee_agent => task nam trong queue VINH VIEN, khong ai biet.
// Sau fix: task khong owner co assignment_deadline_at (DB CHECK bao ve), duoc
// reconcileUnownedTasks phat hien, giao lai hoac escalate kem ly do; idempotent.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');
const { get, run } = db;
const tasks = require('../src/modules/ai/tasks');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();

async function admin() { return get("SELECT * FROM users WHERE username='admin'"); }

async function mk(opts) {
  return tasks.createTask(db, { objective: `liveness ${opts.tag || ''}`, idempotency_key: uniq('LIVE'), ...opts });
}

async function cleanup(id) {
  await run('DELETE FROM ai_fallback WHERE task_id=?', [id]);
  await run('DELETE FROM ai_task_events WHERE task_id=?', [id]);
  await run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [id]);
  await run('DELETE FROM ai_tasks WHERE id=?', [id]);
}

test('F02-001: task tao voi agent hop le => assigned, khong can hen gio', async () => {
  const t = await mk({ tag: 'agent', dept_code: 'ceo', assignee_agent: 'orchestrator' });
  try {
    assert.equal(t.status, 'assigned');
    assert.equal(t.assignment_deadline_at, null);
  } finally { await cleanup(t.id); }
});

test('F02-002: task tao voi nguoi hop le => assigned', async () => {
  const u = await admin();
  const t = await mk({ tag: 'human', dept_code: 'ceo', assignee_user: u.id });
  try {
    assert.equal(t.status, 'assigned');
    assert.equal(Number(t.assignee_user), Number(u.id));
  } finally { await cleanup(t.id); }
});

test('F02-005: task khong owner KHONG the ton tai vo han (co hen gio + CHECK o DB)', async () => {
  const t = await mk({ tag: 'unowned', dept_code: 'ceo' });
  try {
    assert.equal(t.status, 'queued');
    assert.ok(t.assignment_deadline_at, 'phai co assignment_deadline_at');

    // Rang buoc DB: khong duong nao tao task queued khong owner ma khong co hen gio.
    await assert.rejects(
      () => run("INSERT INTO ai_tasks(code,objective,status,dept_code) VALUES(?,?,'queued','ceo')", [uniq('NO-DEADLINE'), 'x']),
      (e) => /ai_tasks_queued_needs_deadline|check constraint/i.test(String(e.message)),
      'DB phai tu choi task queued khong owner, khong hen gio'
    );
  } finally { await cleanup(t.id); }
});

test('F02-003/004: reconciliation giao duoc cho nguoi trong phong ban', async () => {
  const t = await mk({ tag: 'recover', dept_code: 'ceo' });
  try {
    const r = await tasks.reconcileUnownedTasks(db, { limit: 500 });
    assert.ok(r.scanned >= 1);
    const after = await get('SELECT * FROM ai_tasks WHERE id=?', [t.id]);
    assert.ok(after.assignee_user, 'phai duoc giao cho nguoi');
    assert.equal(after.assignment_deadline_at, null, 'da co owner => bo hen gio');
  } finally { await cleanup(t.id); }
});

test('F02-006/014: qua hen ma khong giao duoc => escalate + fallback kem ly do', async () => {
  const t = await mk({ tag: 'escalate', dept_code: null });
  try {
    // Chua qua hen => chi cho.
    let r = await tasks.reconcileUnownedTasks(db, { limit: 500 });
    assert.ok(r.details.some((d) => d.task === t.code && d.action === 'wait'));

    // Qua hen => escalate.
    await run('UPDATE ai_tasks SET assignment_deadline_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), t.id]);
    r = await tasks.reconcileUnownedTasks(db, { limit: 500 });
    assert.ok(r.escalated >= 1);
    const fb = await get("SELECT * FROM ai_fallback WHERE task_id=? AND status='open'", [t.id]);
    assert.ok(fb, 'phai mo hang doi nguoi');
    assert.match(String(fb.reason), /khong co nguoi\/agent phu trach/i);
  } finally { await cleanup(t.id); }
});

test('F02-010: reconciliation idempotent (khong tao fallback/assignment trung)', async () => {
  const t = await mk({ tag: 'idem', dept_code: null });
  try {
    await run('UPDATE ai_tasks SET assignment_deadline_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), t.id]);
    await tasks.reconcileUnownedTasks(db, { limit: 500 });
    await tasks.reconcileUnownedTasks(db, { limit: 500 });
    await tasks.reconcileUnownedTasks(db, { limit: 500 });
    const n = await get('SELECT COUNT(*) c FROM ai_fallback WHERE task_id=?', [t.id]);
    assert.equal(Number(n.c), 1, 'chi 1 fallback du chay 3 lan');
  } finally { await cleanup(t.id); }
});

test('F02-012: legacy orphan task recovery co dry-run (khong ghi khi dryRun)', async () => {
  const t = await mk({ tag: 'dry', dept_code: 'ceo' });
  try {
    const r = await tasks.reconcileUnownedTasks(db, { limit: 500, dryRun: true });
    assert.equal(r.dry_run, true);
    const after = await get('SELECT assignee_user, assignee_agent FROM ai_tasks WHERE id=?', [t.id]);
    assert.equal(after.assignee_user, null, 'dry-run khong duoc ghi');
    assert.equal(after.assignee_agent, null);
    assert.ok(r.recovered >= 1, 'dry-run van bao se lam gi');
  } finally { await cleanup(t.id); }
});

test('F02-015: pham vi phong ban duoc giu khi reconciliation giao viec', async () => {
  const t = await mk({ tag: 'scope', dept_code: 'ceo' });
  try {
    await tasks.reconcileUnownedTasks(db, { limit: 500 });
    const after = await get('SELECT * FROM ai_tasks WHERE id=?', [t.id]);
    assert.equal(after.dept_code, 'ceo', 'khong duoc doi phong ban cua task');
    const u = await get('SELECT e.dept_code FROM users u JOIN employees e ON e.code=u.employee_code WHERE u.id=?', [after.assignee_user]);
    assert.equal(u.dept_code, 'ceo', 'nguoi duoc giao phai cung phong ban');
  } finally { await cleanup(t.id); }
});

test('F02-007/008: agent/nguoi khong con hieu luc khong duoc chon', async () => {
  const t = await mk({ tag: 'inactive', dept_code: null });
  try {
    const r = await tasks.reconcileUnownedTasks(db, { limit: 500 });
    const after = await get('SELECT assignee_user, assignee_agent FROM ai_tasks WHERE id=?', [t.id]);
    assert.equal(after.assignee_user, null, 'khong giao cho nguoi khong hieu luc');
    assert.equal(after.assignee_agent, null);
    assert.ok(r.details.some((d) => d.task === t.code));
  } finally { await cleanup(t.id); }
});

test('F02-011: giao viec dong thoi khong tao owner khac nhau', async () => {
  const t = await mk({ tag: 'race', dept_code: 'ceo' });
  try {
    await Promise.all([
      tasks.reconcileUnownedTasks(db, { limit: 500 }),
      tasks.reconcileUnownedTasks(db, { limit: 500 }),
    ]);
    const after = await get('SELECT * FROM ai_tasks WHERE id=?', [t.id]);
    assert.ok(after.assignee_user);
    const events = await db.query("SELECT note FROM ai_task_events WHERE task_id=? AND note LIKE 'doi soat:%'", [t.id]);
    assert.ok(events.length <= 1, 'khong duoc giao 2 lan');
  } finally { await cleanup(t.id); }
});

