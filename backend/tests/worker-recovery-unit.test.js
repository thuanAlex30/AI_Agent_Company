'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const db = require('../src/common/db');
const worker = require('../src/modules/ai/worker');
const tasks = require('../src/modules/ai/tasks');
const orchestrator = require('../src/modules/ai/orchestrator');

test('mixed task outcomes fail the plan and record partial progress', async () => {
  const writes = [];
  const conn = {
    get: async sql => sql.includes('COUNT(*)') ? { done: 1, bad: 1, total: 2 } : { id: 3, status: 'running' },
    run: async (sql, args) => { writes.push(args); return { changes: 1 }; },
  };
  assert.equal(await orchestrator.reconcilePlanStatus(conn, 3), 'failed');
  assert.equal(writes[0][0], 'failed');
  assert.equal(writes[1][1], 'partial');
});

test('empty plans request help once without a completion timestamp or terminal learning', async () => {
  const writes = [];
  const conn = {
    get: async sql => sql.includes('COUNT(*)') ? { total: 0 } : { status: writes.length ? 'needs_human' : 'running' },
    run: async sql => { writes.push(sql); return { changes: 1 }; },
  };
  assert.equal(await orchestrator.reconcilePlanStatus(conn, 3), 'needs_human');
  assert.equal(await orchestrator.reconcilePlanStatus(conn, 3), null);
  assert.equal(writes.length, 1);
  assert.doesNotMatch(writes[0], /completed_at/);
});

test('verification retries log reassignment before releasing the claim', async t => {
  const task = { id: 2, claimed_by: 'unit', claim_generation: 2, attempts: 1, status: 'verification_pending' };
  const writes = [];
  const conn = {
    get: async () => ({ next_retry_at: 'later' }),
    run: async (sql, args) => { writes.push({ sql, args }); return { changes: 1 }; },
  };
  t.mock.method(db, 'tx', async fn => fn(conn));
  t.mock.method(tasks, 'lockWorkerClaim', async () => task);
  t.mock.method(tasks, 'transition', async (c, id, to) => assert.equal(to, 'in_progress'));
  assert.equal((await worker.noteFailure(task, 'retry')).retry_at, 'later');
  assert.match(writes[0].sql, /ai_task_events.*'assigned'/);
  assert.deepEqual(writes[0].args.slice(0, 2), [2, 'in_progress']);
  assert.match(writes[1].sql, /claimed_by=NULL/);
});

test('exhausted verification retries trigger plan recovery after escalation', async t => {
  const task = { id: 2, plan_id: 3, claimed_by: 'unit', claim_generation: 2,
    attempts: worker.MAX_ATTEMPTS, status: 'verification_pending', assignee_user: 1,
    assignee_agent: 'orchestrator', instructions: { tool: 'order.check_fulfillment' },
    verification_method: 'order.check_fulfillment' };
  const recovery = require('../src/modules/ai/replan');
  t.mock.method(db, 'tx', async fn => fn(db));
  t.mock.method(db, 'run', async () => ({ changes: 1 }));
  t.mock.method(db, 'query', async () => [{ id: 2 }]);
  t.mock.method(db, 'get', async sql => {
    if (sql.includes('parent_plan_id')) return null;
    if (sql.includes('FROM ai_plans')) return { id: 3, status: 'failed' };
    if (sql.includes('FROM users')) return { id: 1, username: 'unit' };
    return task;
  });
  t.mock.method(tasks, 'lockWorkerClaim', async () => task);
  t.mock.method(tasks, 'transition', async () => ({}));
  t.mock.method(tasks, 'openFallbackOnce', async () => 1);
  t.mock.method(tasks, 'buildVerification', async () => { throw new Error('verification mismatch'); });
  t.mock.method(require('../src/modules/ai/gateway'), 'execute', async () => ({ ok: true, actionId: 8 }));
  t.mock.method(require('../src/modules/ai/gateway-identity'), 'lockExecutor', async () => {});
  t.mock.method(orchestrator, 'reconcilePlanStatus', async () => 'failed');
  t.mock.method(recovery, 'detectTriggers', async () => [{ trigger: 'task_failure' }]);
  t.mock.method(recovery, 'replan', async () => ({}));
  const result = await worker.runOnce();
  assert.equal(result.results[0].status, 'verification_failed');
  assert.equal(result.results[0].fallback, true);
  assert.equal(result.replanned[0].plan_id, 3);
});
