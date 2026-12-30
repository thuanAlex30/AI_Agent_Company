'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const db = require('../src/common/db');
const orchestrator = require('../src/modules/ai/orchestrator');
const tasks = require('../src/modules/ai/tasks');
const worker = require('../src/modules/ai/worker');
const failover = require('../src/modules/ai/failover');
const { replan } = require('../src/modules/ai/replan');

test.before(() => orchestrator.ensureAgents());

test('direct delivery cannot create a plan behind a claimed event', async () => {
  const event = await db.get(
    "INSERT INTO ai_events(event_type,payload,dedupe_key) VALUES('order_created','{}',?) RETURNING *",
    [`ai-takeover-${require('node:crypto').randomUUID()}`]);
  const claim = await db.get(
    `UPDATE ai_events SET status='processing', locked_by='ai-test', locked_generation=1,
       locked_until=clock_timestamp()+INTERVAL '1 minute' WHERE id=? RETURNING *`, [event.id]);
  assert.equal((await orchestrator.handleEvent(event)).stale, true);
  assert.ok(!await db.get('SELECT id FROM ai_plans WHERE trigger_event_id=?', [event.id]));
  const result = await orchestrator.handleEvent(claim);
  assert.ok(result.plan_id);
  assert.equal(await orchestrator.finishEvent(event.id, { ok: true, claim }), true);
});

test('concurrent worker and sweep create one revision and one learning', async () => {
  const plan = await orchestrator.createPlan(db, { objective: 'concurrent revision', status: 'failed' });
  const results = await Promise.all([1, 2].map(() =>
    db.tx((c) => replan(c, plan.id, { trigger: 'task_failure' }))));
  assert.equal(results[0].plan.id, results[1].plan.id);
  assert.equal(results.filter(r => r.deduped).length, 1);
  assert.equal((await db.query('SELECT id FROM ai_plan_revisions WHERE plan_id=?', [plan.id])).length, 1);
  assert.equal((await db.query("SELECT id FROM ai_learnings WHERE plan_id=? AND outcome_kind='replan'", [plan.id])).length, 1);
});

test('takeover revokes the old generation and blocks a worker retry', async () => {
  const user = await db.get("SELECT id, username, role FROM users WHERE username='admin'");
  const task = await tasks.createTask(db, { objective: 'takeover test', assignee_agent: 'orchestrator', dept_code: 'ceo' });
  const claim = await worker.claimTask(task.id);
  const fallback = await tasks.openFallbackOnce(db, { taskId: task.id, agentKey: 'orchestrator', reason: 'takeover' });
  await failover.takeOver(db, fallback, { ...user, dept_code: 'ceo' });
  const row = await db.get('SELECT * FROM ai_tasks WHERE id=?', [task.id]);
  assert.equal(row.claimed_by, null);
  assert.equal(row.lease_heartbeat_at, null);
  assert.ok(Number(row.claim_generation) > Number(claim.claim_generation));
  assert.equal((await worker.noteFailure(claim, 'late retry')).stale, true);
  assert.ok(!await worker.claimTask(task.id));
  assert.equal((await db.query("SELECT id FROM ai_task_events WHERE task_id=? AND actor_type='human'", [task.id])).length, 1);
});
