'use strict';
// Probe tam thoi (V17.957 Stage 2) - CHUNG MINH F-01 da duoc fence:
// worker A (generation cu) khong the release / heartbeat / complete de len B.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const db = require('../src/common/db');
const tasks = require('../src/modules/ai/tasks');
const worker = require('../src/modules/ai/worker');

(async () => {
  const u = await db.get("SELECT id FROM users WHERE username='admin'");
  const t = await tasks.createTask(db, {
    objective: 'F-01 probe', dept_code: 'ceo', assignee_agent: 'orchestrator', assignee_user: u.id,
    idempotency_key: `F01PROBE-${Date.now()}`,
    instructions: JSON.stringify({ tool: 'task.list', args: {} }),
  });

  // Worker A claim -> giu object tren bo nho (generation = 1).
  const aTask = await worker.claimTask(t.id);
  console.log('A claimed_by =', aTask.claimed_by, 'gen =', aTask.claim_generation);

  // Lease cua A het han (A treo).
  await db.run('UPDATE ai_tasks SET claim_expires_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), t.id]);

  // Worker B claim lai -> generation tang.
  const bTask = await worker.claimTask(t.id);
  console.log('B claimed_by =', bTask.claimed_by, 'gen =', bTask.claim_generation);

  const before = await db.get('SELECT claimed_by, claim_expires_at, status, claim_generation FROM ai_tasks WHERE id=?', [t.id]);

  // A (stale) thu moi duong ghi.
  const releaseOk = await worker.releaseClaim(t.id, aTask);
  const hbOk = await worker.heartbeat(aTask);
  let completeBlocked = false;
  try { await worker.runTask(aTask); } catch (e) { completeBlocked = e.code === 'STALE_CLAIM'; }

  const after = await db.get('SELECT claimed_by, claim_expires_at, status, claim_generation FROM ai_tasks WHERE id=?', [t.id]);
  console.log('BEFORE A writes:', JSON.stringify(before));
  console.log('AFTER  A writes:', JSON.stringify(after));
  console.log('releaseClaim(A) =', releaseOk, '| heartbeat(A) =', hbOk, '| complete(A) blocked =', completeBlocked);

  const intact = after.claimed_by === bTask.claimed_by && Number(after.claim_generation) === Number(bTask.claim_generation);
  console.log(intact ? 'FENCING OK: A khong ghi de duoc claim cua B' : 'FENCING THIEU: A da ghi de claim cua B');

  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
  await db.closePool();
  process.exit(intact && !releaseOk && !hbOk ? 0 : 1);
})().catch((e) => { console.error('PROBE_FAIL:', e.message); process.exit(1); });
