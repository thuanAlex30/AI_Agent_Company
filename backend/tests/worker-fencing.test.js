'use strict';
// worker-fencing.test.js — V17.957 regression cho F-01 (fencing token) va F-06 (lease renewal).
//
// Truoc fix: worker A het lease -> B claim lai -> A van release/heartbeat/complete duoc,
// xoa claim cua B ("FENCING THIEU: A da ghi de claim cua B").
// Sau fix: moi ghi cua worker deu kem owner + claim_generation; generation tang don dieu
// moi lan claim/reclaim nen token cu khong bao gio ghi de duoc trang thai moi.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');
const tasks = require('../src/modules/ai/tasks');
const worker = require('../src/modules/ai/worker');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();

async function adminUser() {
  return db.get("SELECT id FROM users WHERE username='admin'");
}

/** Use a registered read-only verifier. Stale workers must never reach the tool. */
async function newTask(tag) {
  const u = await adminUser();
  return tasks.createTask(db, {
    objective: `fencing ${tag}`,
    dept_code: 'ceo',
    assignee_agent: 'orchestrator',
    assignee_user: u.id,
    idempotency_key: uniq(`FENCE-${tag}`),
    instructions: JSON.stringify({ tool: 'order.check_fulfillment', args: { order_id: 1 } }),
  });
}

async function expire(id) {
  // Lease het han that trong DB (dong ho DB la nguon su that).
  await db.run('UPDATE ai_tasks SET claim_expires_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), id]);
}

async function row(id) {
  return db.get('SELECT claimed_by, claim_expires_at, lease_heartbeat_at, status, claim_generation, stale_attempts FROM ai_tasks WHERE id=?', [id]);
}

async function cleanup(id) {
  await db.run("UPDATE ai_tasks SET status='cancelled', claimed_by=NULL, claim_expires_at=NULL WHERE id=?", [id]);
  await db.run('DELETE FROM ai_fallback WHERE task_id=?', [id]);
}

test('V26: recovery verifies an existing action without repeating its mutation', async () => {
  await require('../src/modules/ai/orchestrator').ensureAgents();
  const target = await newTask('recovery-target');
  const args = { task_id: target.id, status: 'accepted' };
  const task = await tasks.createTask(db, {
    objective: 'verify committed mutation', assignee_agent: 'orchestrator', dept_code: 'ceo',
    assignee_user: target.assignee_user, instructions: { tool: 'task.progress', args },
  });
  try {
    const claim = await worker.claimTask(task.id);
    const action = await require('../src/modules/ai/gateway').execute({
      agentKey: 'orchestrator', taskId: task.id, tool: 'task.progress', args,
      idempotencyKey: `task:${task.id}:task.progress`, actor: await worker.executorFor(claim), fence: worker.fenceOf(claim),
    });
    assert.equal(action.ok, true);
    await expire(task.id);
    const resumed = await worker.runTask(await worker.claimTask(task.id));
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.action_id, action.actionId);
    assert.equal(resumed.verification.source, 'backend');
    assert.equal((await db.query('SELECT id FROM ai_actions WHERE task_id=?', [task.id])).length, 1);
    assert.equal((await db.query("SELECT id FROM ai_task_events WHERE task_id=? AND to_status='accepted'", [target.id])).length, 1);
  } finally {
    await cleanup(target.id);
  }
});

test('V29: a manual tool cannot bypass a live human takeover or forge worker instructions', async () => {
  await require('../src/modules/ai/orchestrator').ensureAgents();
  const task = await newTask('takeover');
  const gateway = require('../src/modules/ai/gateway');
  const request = { actor: await worker.executorFor(task), agentKey: 'orchestrator', taskId: task.id,
    tool: 'order.check_fulfillment', args: { order_id: 1 } };
  try {
    const claim = await worker.claimTask(task.id);
    await db.run('UPDATE ai_tasks SET instructions=? WHERE id=?', [JSON.stringify({ kind: 'human' }), task.id]);
    await assert.rejects(gateway.execute({ ...request, fence: worker.fenceOf(claim) }), { code: 'CONFLICT' });
    assert.equal(await worker.releaseClaim(task.id, claim), true);
    await tasks.openFallbackOnce(db, { taskId: task.id, reason: 'human review' });
    await assert.rejects(gateway.execute(request), { code: 'CONFLICT' });
    assert.equal(await db.get('SELECT id FROM ai_actions WHERE task_id=?', [task.id]), null);
  } finally { await cleanup(task.id); }
});

test('V26: cancellation releases only a live claim and does not consume a retry', async () => {
  const task = await newTask('cancelled');
  try {
    const claimed = await worker.claimTask(task.id);
    const out = await worker.runTask(claimed, { signal: AbortSignal.abort() });
    assert.equal(out.status, 'cancelled');
    assert.equal((await row(task.id)).claimed_by, null);
    assert.equal(Number((await db.get('SELECT attempts FROM ai_tasks WHERE id=?', [task.id])).attempts), 0);
    assert.equal(await db.get('SELECT id FROM ai_actions WHERE task_id=?', [task.id]), null);
  } finally { await cleanup(task.id); }
});

test('F01-001/002/003: A claim, lease het han, B claim lai duoc va generation tang', async () => {
  const t = await newTask('claim');
  try {
    const a = await worker.claimTask(t.id);
    assert.ok(a, 'A phai claim duoc');
    const genA = Number(a.claim_generation);
    assert.equal(genA, 1, 'claim dau tien = generation 1');

    // A con lease => B khong chen duoc.
    assert.equal(await worker.claimTask(t.id), null, 'khong duoc claim khi lease con hieu luc');

    await expire(t.id);
    const b = await worker.claimTask(t.id);
    assert.ok(b, 'B phai claim lai duoc khi lease het han');
    assert.equal(Number(b.claim_generation), genA + 1, 'generation phai tang khi doi chu');
    assert.equal(String(b.claimed_by), String(a.claimed_by));
  } finally { await cleanup(t.id); }
});

test('F01-004/005/006/007: worker cu (generation cu) khong release/heartbeat/complete duoc', async () => {
  const t = await newTask('stale');
  try {
    const aTask = await worker.claimTask(t.id);
    await expire(t.id);
    const bTask = await worker.claimTask(t.id);

    assert.equal(await worker.releaseClaim(t.id, aTask), false, 'A khong duoc xoa claim cua B');
    assert.equal(await worker.heartbeat(aTask), false, 'A khong duoc gia han lease cua B');

    const before = await row(t.id);
    const out = await worker.runTask(aTask);
    assert.equal(out.status, 'stale', 'A khong duoc hoan thanh task cua B');
    const after = await row(t.id);
    assert.equal(after.claimed_by, before.claimed_by, 'claim cua B phai con nguyen');
    assert.equal(Number(after.claim_generation), Number(before.claim_generation));
    assert.equal(after.status, 'assigned', 'trang thai khong bi A day sang in_progress');

    // noteFailure cua A cung khong duoc mo fallback / doi trang thai.
    const fb = await worker.noteFailure(aTask, 'loi gia tu worker cu', { retryable: false });
    assert.equal(fb.stale, true);
    assert.equal(await db.get('SELECT id FROM ai_fallback WHERE task_id=?', [t.id]), null, 'khong duoc mo fallback boi worker cu');
  } finally { await cleanup(t.id); }
});

test('F01-008: B (chu claim hien tai) van lam viec binh thuong sau khi A bi chan', async () => {
  const t = await newTask('b-ok');
  try {
    const aTask = await worker.claimTask(t.id);
    await expire(t.id);
    const bTask = await worker.claimTask(t.id);
    await worker.releaseClaim(t.id, aTask); // bi tu choi, khong anh huong
    assert.equal(await worker.heartbeat(bTask), true, 'B phai gia han duoc lease cua chinh minh');
    assert.equal(await worker.releaseClaim(t.id, bTask), true, 'B phai nha claim duoc');
    const r = await row(t.id);
    assert.equal(r.claimed_by, null);
  } finally { await cleanup(t.id); }
});

test('F01-009: worker cu khong phat su kien thanh cong', async () => {
  const t = await newTask('stale-event');
  try {
    const aTask = await worker.claimTask(t.id);
    await expire(t.id);
    await worker.claimTask(t.id);
    const before = await db.get('SELECT COUNT(*) c FROM ai_task_events WHERE task_id=?', [t.id]);
    await worker.runTask(aTask);
    const after = await db.get('SELECT COUNT(*) c FROM ai_task_events WHERE task_id=?', [t.id]);
    assert.equal(Number(after.c), Number(before.c), 'khong duoc ghi event moi tu worker cu');

    const success = await db.get(
      "SELECT id FROM ai_task_events WHERE task_id=? AND to_status IN ('completed','verification_pending')", [t.id]);
    assert.equal(success, null, 'khong co event thanh cong');
  } finally { await cleanup(t.id); }
});

test('F01-011/012: heartbeat gia han lease hop le, worker het han khong tu gia han duoc', async () => {
  const t = await newTask('hb');
  try {
    const a = await worker.claimTask(t.id);
    const before = await row(t.id);
    assert.equal(await worker.heartbeat(a), true);
    const after = await row(t.id);
    assert.ok(new Date(after.claim_expires_at) >= new Date(before.claim_expires_at), 'lease phai duoc gia han');
    assert.ok(after.lease_heartbeat_at, 'phai ghi nhan thoi diem gia han');

    await expire(t.id);
    assert.equal(await worker.heartbeat(a), false, 'lease da het han thi khong duoc tu gia han');
  } finally { await cleanup(t.id); }
});

test('Expired lease fences all writes even before another worker reclaims it', async () => {
  const task = await newTask('expired');
  try {
    const claim = await worker.claimTask(task.id);
    await expire(task.id);
    assert.equal(await worker.stillOwner(claim), false);
    assert.equal((await worker.runTask(claim)).status, 'stale');
    assert.equal((await worker.noteFailure(claim, 'expired retry')).stale, true);
    assert.equal((await worker.noteFailure(claim, 'expired failure', { retryable: false })).stale, true);
    assert.equal(await worker.releaseClaim(task.id, claim), false);
    assert.equal((await row(task.id)).status, 'assigned');
    assert.equal(await db.get('SELECT id FROM ai_fallback WHERE task_id=?', [task.id]), null);
    assert.equal(await db.get('SELECT id FROM ai_actions WHERE task_id=?', [task.id]), null);
  } finally { await cleanup(task.id); }
});

test('F01-013 / F06-008: worker crash -> reclaim -> task chay lai duoc, worker cu bi chan', async () => {
  const t = await newTask('crash');
  try {
    const aTask = await worker.claimTask(t.id);
    await expire(t.id);
    const r = await worker.reclaimExpiredLeases();
    assert.ok(r.reclaimed >= 1, 'phai thu hoi duoc lease het han');

    const afterReclaim = await row(t.id);
    assert.equal(afterReclaim.claimed_by, null, 'claim chet phai duoc giai phong');
    assert.equal(Number(afterReclaim.claim_generation), Number(aTask.claim_generation) + 1, 'thu hoi cung la doi chu => generation tang');

    // Worker cu tinh day sau khi bi thu hoi => bi chan (ke ca khi chua ai claim lai).
    assert.equal(await worker.releaseClaim(t.id, aTask), false);
    assert.equal(await worker.heartbeat(aTask), false);
    const out = await worker.runTask(aTask);
    assert.equal(out.status, 'stale');

    // Task van phuc hoi duoc cho worker moi.
    const b = await worker.claimTask(t.id);
    assert.ok(b, 'task phai claim lai duoc sau khi worker chet');
  } finally { await cleanup(t.id); }
});

test('F01-014: nhieu worker tranh claim cung luc -> chi 1 thang', async () => {
  const t = await newTask('race');
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => worker.claimTask(t.id)));
    const winners = results.filter(Boolean);
    assert.equal(winners.length, 1, `chi 1 worker duoc claim, thuc te ${winners.length}`);
    assert.equal(Number(winners[0].claim_generation), 1);
  } finally { await cleanup(t.id); }
});

test('F01-015: claim_generation don dieu (khong reset khi release/retry)', async () => {
  const t = await newTask('mono');
  try {
    const g = [];
    for (let i = 0; i < 3; i++) {
      const c = await worker.claimTask(t.id);
      assert.ok(c, `lan claim ${i + 1}`);
      g.push(Number(c.claim_generation));
      await worker.releaseClaim(t.id, c);
    }
    assert.deepEqual(g, [1, 2, 3], 'generation phai tang don dieu, khong reset');
  } finally { await cleanup(t.id); }
});

test('F06-002/003: heartbeat sau khi bi thu hoi / doi chu deu that bai', async () => {
  const t = await newTask('hb-stale');
  try {
    const a = await worker.claimTask(t.id);
    await expire(t.id);
    await worker.reclaimExpiredLeases();
    assert.equal(await worker.heartbeat(a), false, 'sau reclaim khong duoc gia han');

    const b = await worker.claimTask(t.id);
    assert.ok(b);
    assert.equal(await worker.heartbeat(a), false, 'sau khi B claim khong duoc gia han');
    assert.equal(await worker.heartbeat(b), true);
  } finally { await cleanup(t.id); }
});

test('F06-006 / F06-009: shutdown nha claim dung chu; heartbeat song song khong pha lease', async () => {
  const t = await newTask('shutdown');
  try {
    const a = await worker.claimTask(t.id);
    const [h1, h2] = await Promise.all([worker.heartbeat(a), worker.heartbeat(a)]);
    assert.ok(h1 && h2, 'heartbeat song song cua chu claim deu thanh cong (idempotent)');
    assert.equal(await worker.releaseClaim(t.id, a), true);
    const r = await row(t.id);
    assert.equal(r.claimed_by, null);
    assert.ok(await worker.claimTask(t.id), 'worker khac tiep nhan duoc sau shutdown');
  } finally { await cleanup(t.id); }
});
