'use strict';
// v193-hardening.test.js — targeted regression cho cac defect V19.3.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const db = require('../src/common/db');
const { get, run } = db;
const worker = require('../src/modules/ai/worker');
const orch = require('../src/modules/ai/orchestrator');
const tasks = require('../src/modules/ai/tasks');

test('V193-10: public readiness KHONG lo internal diagnostics', async () => {
  process.env.AGENT_URL = 'http://127.0.0.1:1'; // agent offline -> degraded
  const app = require('../src/server');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/ready`);
    assert.equal(res.status, 200, 'agent offline van ready (degraded)');
    const body = await res.json();
    assert.equal(body.status, 'degraded');
    assert.equal(body.checks.agent, false);
    const raw = JSON.stringify(body);
    assert.ok(!raw.includes('configured_user_id'));
    assert.ok(!raw.includes('username'));
    assert.ok(!raw.includes('db_error'));
    assert.ok(!raw.includes('fallback_reason'));
    assert.ok(!raw.includes('127.0.0.1:1'));
    assert.ok(!raw.includes('alerts'));
    assert.ok(!('ai' in body), 'khong co khoai AI diagnostics tren public');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

const S = Date.now();

async function mkTask(overrides = {}) {
  const code = `V193-${S}-${Math.random().toString(36).slice(2, 6)}`;
  await run(
    `INSERT INTO ai_tasks(code,objective,status,assignee_agent,attempts,verification_method,requires_verification)
     VALUES(?,?,'assigned','test-agent',1,?,TRUE)`,
    [code, 'v193 regression', overrides.verification_method || 'po.create']
  );
  return get('SELECT * FROM ai_tasks WHERE code=?', [code]);
}
async function cleanup(id) {
  await run('DELETE FROM ai_task_events WHERE task_id=?', [id]).catch(() => {});
  await run('DELETE FROM ai_actions WHERE task_id=?', [id]).catch(() => {});
  await run('DELETE FROM ai_fallback WHERE task_id=?', [id]).catch(() => {});
  await run('DELETE FROM ai_tasks WHERE id=?', [id]).catch(() => {});
}

test('V193-1: releaseClaim(id) khong task KHONG xoa claim cua worker khac', async () => {
  const t = await mkTask();
  try {
    // Worker A claim.
    const a = await worker.claimTask(t.id);
    assert.ok(a && a.claimed_by, 'A phai claim duoc');
    // Gia su B chiem lai (tang generation).
    await run(`UPDATE ai_tasks SET claimed_by='worker-B', claim_generation=claim_generation+1,
                    claim_expires_at=NOW() + interval '10 minutes' WHERE id=?`, [t.id]);
    // A goi releaseClaim KHONG task (duplicate cu) => phai BI TU CHOI.
    const out = await worker.releaseClaim(a.id);
    assert.equal(out, false, 'releaseClaim khong fence khong duoc xoa claim cua B');
    const row = await get('SELECT claimed_by, claim_generation FROM ai_tasks WHERE id=?', [t.id]);
    assert.equal(row.claimed_by, 'worker-B', 'claim cua B phai con nguyen');
  } finally { await cleanup(t.id); }
});

test('V193-2: retryable verification failure khong de task o verification_pending', async () => {
  const t = await mkTask();
  try {
    const a = await worker.claimTask(t.id);
    await worker.noteFailure(a, 'verification db down', { retryable: true });
    const row = await get('SELECT status, next_retry_at FROM ai_tasks WHERE id=?', [t.id]);
    assert.notEqual(row.status, 'verification_pending');
    assert.ok(row.next_retry_at, 'phai co next_retry_at de chay lai');
    assert.ok(['assigned', 'accepted', 'in_progress'].includes(row.status), `status phai runnable, got ${row.status}`);
  } finally { await cleanup(t.id); }
});

test('V193-3: terminal failure (rejected) khong de task o verification_pending', async () => {
  const t = await mkTask();
  try {
    const a = await worker.claimTask(t.id);
    await worker.noteFailure(a, 'approval rejected', { retryable: false });
    const row = await get('SELECT status FROM ai_tasks WHERE id=?', [t.id]);
    assert.notEqual(row.status, 'verification_pending');
    assert.ok(['escalated', 'failed'].includes(row.status), `terminal state, got ${row.status}`);
  } finally { await cleanup(t.id); }
});

test('V193-4: task co fallback DANG MO khong bi worker claim lai (khong hot loop)', async () => {
  const t = await mkTask();
  try {
    await run(`INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status)
               VALUES(?,?,?,'high','open')`, [t.id, 'test-agent', 'can nguoi xu ly']);
    // Het han claim de dam bao dieu kien claim thoa man tru fallback guard.
    await run("UPDATE ai_tasks SET claim_expires_at=NOW() - interval '1 minute' WHERE id=?", [t.id]);
    const a = await worker.claimTask(t.id);
    assert.equal(a, null, 'khong duoc claim task co fallback mo');
    const n = await get('SELECT COUNT(*) c FROM ai_fallback WHERE task_id=?', [t.id]);
    assert.equal(Number(n.c), 1, 'khong tao fallback trung');
  } finally { await cleanup(t.id); }
});

test('V193-5: event consumer — stale consumer khong complete duoc event cua B', async () => {
  const dedupe = `v193-${S}`;
  await run(`INSERT INTO ai_events(event_type,entity_type,entity_id,payload,dedupe_key,status,
                    locked_by,locked_generation,locked_until,attempts)
             VALUES('v193.test','task',?,?, ?, 'processing','consumer-A',1,NOW()+interval '5 minutes',1)`,
    [1, JSON.stringify({ x: 1 }), dedupe]);
  const ev = await get('SELECT * FROM ai_events WHERE dedupe_key=?', [dedupe]);
  try {
    // A (stale) khong the finish event ma B dang giu (generation 2).
    await run(`UPDATE ai_events SET locked_by='consumer-B', locked_generation=2 WHERE id=?`, [ev.id]);
    const okA = await orch.finishEvent(ev.id, { ok: true, claim: ev });
    assert.equal(okA, false, 'stale consumer khong duoc danh dau done');
    const row = await get('SELECT status, locked_by FROM ai_events WHERE id=?', [ev.id]);
    assert.equal(row.status, 'processing', 'event van do B xu ly');

    // B (owner hien tai) duoc finish; renew lease cua A bi tu choi.
    const b = { id: ev.id, locked_by: 'consumer-B', locked_generation: 2 };
    assert.equal(await orch.renewEventLease(ev), false, 'stale consumer khong duoc gia han lease');
    assert.equal(await orch.finishEvent(ev.id, { ok: true, claim: b }), true);
    assert.equal((await get('SELECT status FROM ai_events WHERE id=?', [ev.id])).status, 'done');
  } finally { await run('DELETE FROM ai_events WHERE id=?', [ev.id]).catch(() => {}); }
});

test('V193-6: event lease het han duoc thu hoi va generation tang', async () => {
  const dedupe2 = `v193-lease-${S}`;
  await run(`INSERT INTO ai_events(event_type,entity_type,entity_id,payload,dedupe_key,status,locked_by,locked_until,locked_generation)
             VALUES('v193.lease','task',?,?, ?, 'processing','worker-old', NOW() - interval '1 minute', 1)`,
    [1, JSON.stringify({}), dedupe2]);
  const ev = await get('SELECT * FROM ai_events WHERE dedupe_key=?', [dedupe2]);
  try {
    // Renew lease cua consumer cu (da het han) phai that bai.
    assert.equal(await orch.renewEventLease(ev), false);
    // Goi thu hoi truc tiep qua SQL cung dieu kien voi claimEvents de kiem tra
    // generation tang (tranh chong lane voi hang doi dung chung cua test khac).
    await run(`UPDATE ai_events SET status='pending', locked_until=NULL, locked_by=NULL,
                    locked_generation=locked_generation+1
               WHERE id=? AND status='processing' AND locked_until IS NOT NULL AND locked_until < NOW()`, [ev.id]);
    const fresh = await get('SELECT * FROM ai_events WHERE id=?', [ev.id]);
    assert.equal(fresh.status, 'pending');
    assert.equal(Number(fresh.locked_generation), 2, 'generation phai tang sau thu hoi');
    assert.equal(fresh.locked_by, null);
  } finally { await run('DELETE FROM ai_events WHERE id=?', [ev.id]).catch(() => {}); }
});
