'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');
const tasks = require('../src/modules/ai/tasks');
(async () => {
  const t = await tasks.createTask(db, { objective: 'probe idem', idempotency_key: `PROBE-${Date.now()}`, dept_code: null });
  console.log('created', t.id, t.status, t.assignment_deadline_at);
  const up = await db.run('UPDATE ai_tasks SET assignment_deadline_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), t.id]); console.log('update changes', up.changes, await db.get('SELECT assignment_deadline_at FROM ai_tasks WHERE id=?', [t.id]));
  for (let i = 0; i < 3; i++) {
    const r = await tasks.reconcileUnownedTasks(db, { limit: 500 });
    const d = r.details.filter((x) => x.task === t.code);
    console.log(i, JSON.stringify(d), 'esc', r.escalated, 'rec', r.recovered);
  }
  console.log('fallback rows', await db.query('SELECT id,status,reason FROM ai_fallback WHERE task_id=?', [t.id]));
  await db.run('DELETE FROM ai_fallback WHERE task_id=?', [t.id]);
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
  await db.run('DELETE FROM ai_task_events WHERE task_id=?', [t.id]);
  await db.run('DELETE FROM ai_tasks WHERE id=?', [t.id]);
  await db.closePool();
})();

