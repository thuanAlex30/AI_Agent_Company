'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');
const tasks = require('../src/modules/ai/tasks');
(async () => {
  const u = await db.get("SELECT id FROM users WHERE username='admin'");
  const t = await tasks.createTask(db, { objective: 'probe fb dup', idempotency_key: `PROBEFB-${Date.now()}`, assignee_agent: 'orchestrator' });
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push(await tasks.openFallbackOnce(db, { taskId: t.id, agentKey: 'orchestrator', reason: `probe ${i}`, payload: { i } }));
  }
  console.log('ids', ids);
  console.log('rows', await db.query('SELECT id,status FROM ai_fallback WHERE task_id=?', [t.id]));
  await db.run('DELETE FROM ai_fallback WHERE task_id=?', [t.id]);
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
  await db.run('DELETE FROM ai_task_events WHERE task_id=?', [t.id]);
  await db.run('DELETE FROM ai_tasks WHERE id=?', [t.id]);
  await db.closePool();
})();
