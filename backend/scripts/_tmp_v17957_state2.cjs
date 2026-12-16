'use strict';
// Probe tam thoi (V17.957 baseline) - se xoa sau khi hoan tat.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');

(async () => {
  const orphanWithFb = await db.get(
    `SELECT COUNT(*) n FROM ai_tasks t
      WHERE t.status='queued' AND t.assignee_agent IS NULL AND t.assignee_user IS NULL
        AND EXISTS (SELECT 1 FROM ai_fallback f WHERE f.task_id=t.id AND f.status IN ('open','taken_over'))`
  );
  console.log('ORPHAN_WITH_OPEN_FALLBACK:', orphanWithFb.n);
  const sample = await db.query(
    `SELECT id, code, source, plan_id, dept_code, created_by_agent, created_at, sla_due_at, escalated
       FROM ai_tasks WHERE status='queued' AND assignee_agent IS NULL AND assignee_user IS NULL
      ORDER BY id LIMIT 5`
  );
  for (const s of sample) console.log('SAMPLE:', JSON.stringify(s));
  const bySource = await db.query(
    `SELECT source, COUNT(*) n FROM ai_tasks
      WHERE status='queued' AND assignee_agent IS NULL AND assignee_user IS NULL GROUP BY source`
  );
  console.log('ORPHAN_BY_SOURCE:', bySource.map((x) => `${x.source}=${x.n}`).join(' '));
  const fbNullTask = await db.get('SELECT COUNT(*) n FROM ai_fallback WHERE task_id IS NULL');
  console.log('FALLBACK_WITHOUT_TASK:', fbNullTask.n);
  const apOrphan = await db.get("SELECT COUNT(*) n FROM approvals a WHERE a.status='pending' AND NOT EXISTS (SELECT 1 FROM resource_dept r WHERE r.table_name='approvals' AND r.record_id=a.id)");
  console.log('PENDING_APPROVALS_WITHOUT_SCOPE:', apOrphan.n);
  const snap = await db.get('SELECT COUNT(*) n, COALESCE(SUM(LENGTH(payload::text)),0) bytes FROM ai_context_snapshots');
  console.log('SNAPSHOTS:', snap.n, 'bytes:', snap.bytes);
  await db.closePool();
})().catch((e) => { console.error('PROBE_FAIL:', e.message); process.exit(1); });
