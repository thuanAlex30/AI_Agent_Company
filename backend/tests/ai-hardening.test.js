'use strict';
// ai-hardening.test.js — 3 nhom smoke check muc tieu cua dot hardening (khong phai suite day du).
//
//  1. Security        : khong gia danh agent, khong truy cap cheo phong ban, khong vuot quyen tool.
//  2. Task lifecycle  : verification rong khong the hoan thanh task; task cha khong dong khi task con mo.
//  3. Execution/recovery: worker khong thuc thi trung; human takeover cap nhat trang thai nhat quan.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');
const tasks = require('../src/modules/ai/tasks');
const gateway = require('../src/modules/ai/gateway');
const policy = require('../src/modules/ai/policy');
const failover = require('../src/modules/ai/failover');
const worker = require('../src/modules/ai/worker');
const { resolveExecutorAgent } = require('../src/modules/ai/gateway-identity');
const { assertAiScope } = require('../src/modules/ai/scope-guard');
const registry = require('../src/modules/ai/registry');
const orchestrator = require('../src/modules/ai/orchestrator');

test.before(async () => { await orchestrator.ensureAgents(); });

const uniq = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();

async function aUser(role) {
  let u = await db.get('SELECT id, username, role FROM users WHERE role=? AND account_status=? ORDER BY id LIMIT 1', [role, 'active']);
  if (!u) {
    // Tu tao du lieu test thay vi phu thuoc file test khac da tao truoc:
    // seed demo khong co du 18 role, nen "chay ca suite" va "chay rieng file"
    // tung cho ket qua khac nhau (test isolation).
    const bcrypt = require('bcryptjs');
    const uname = uniq(`hardening_${role}`);
    const hash = await bcrypt.hash('Test@1234', 10);
    await db.run('INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,?,?) ON CONFLICT(username) DO NOTHING', [uname, hash, role, 'active']);
    u = await db.get('SELECT id, username, role FROM users WHERE username=?', [uname]);
  }
  assert.ok(u, `can user role ${role} trong seed`);
  return { ...u, dept_code: null };
}

test('reasoning: department reasoning is persisted in the Central AI plan diagnosis', async () => {
  const reasoning = {
    summary: 'Low win-rate finding requires review.', confidence: 0.7,
    missing_information: ['campaign attribution'], risks: ['Incomplete context'],
    evidence_codes: ['low_win_rate'], model: 'mock-model',
  };
  const planPayload = { agent: 'sales', status: 'attention', findings: [{ code: 'low_win_rate', message: 'Win rate fell', severity: 'medium' }], reasoning, actions: [] };
  let storedDiagnosis;
  const conn = {
    run: async (sql, params) => {
      if (sql.startsWith('INSERT INTO ai_plans')) {
        storedDiagnosis = JSON.parse(params[4]);
        return { lastInsertRowid: 1, changes: 1 };
      }
      return { lastInsertRowid: 1 };
    },
    get: async sql => sql.includes('FROM ai_plans WHERE trigger_event_id') ? null : { id: 1, code: 'PLAN-TEST' },
  };
  const originalTx = db.tx;
  db.tx = async (fn) => fn(conn);
  try {
    await orchestrator.handleAgentFinding({ id: 1, payload: planPayload, dept_code: 'sales' });
    assert.deepEqual(storedDiagnosis.reasoning, reasoning);
  } finally {
    db.tx = originalTx;
  }
});

test('V29: agent findings cannot impersonate another department or grant their own autonomy', async () => {
  const payload = { agent: 'finance', actions: [{ level: 3, tool: 'reminder.send', args: { scope: 'all' } }] };
  await assert.rejects(orchestrator.handleAgentFinding({ dept_code: 'sales', payload }), { code: 'FORBIDDEN' });
  const rollback = new Error('isolated finding');
  await assert.rejects(db.tx(async (c) => {
    const event = await c.get("INSERT INTO ai_events(event_type,dept_code,payload,dedupe_key) VALUES('agent_finding','finance',?,?) RETURNING *",
      [JSON.stringify(payload), uniq('FINDING')]);
    const result = await orchestrator.handleAgentFinding(event);
    assert.equal(Number((await c.get('SELECT autonomy_level FROM ai_tasks WHERE id=?', [result.tasks[0].task_id])).autonomy_level), 1);
    assert.equal(await c.get('SELECT id FROM ai_learnings WHERE plan_id=?', [result.plan_id]), null);
    throw rollback;
  }), (error) => error === rollback);
});

test('sec1: khong gia danh agent ngoai phong ban (agent_key tu body bi bo qua)', async () => {
  const sale = await aUser('sales');
  // Nguoi phong ban sales khong duoc chay nhu agent cua supply.
  await assert.rejects(
    () => resolveExecutorAgent(db, sale, { requestedAgent: 'supply' }),
    (e) => e.status === 403,
    'sales khong duoc dieu khien Supply AI'
  );
  // Khong co agent_key va task_id => tu choi ro rang, khong mac dinh orchestrator.
  await assert.rejects(() => resolveExecutorAgent(db, sale, {}), (e) => e.status === 400);
});

test('sec2: task cua phong ban khac khong doc duoc (IDOR doi ID)', async () => {
  const sale = await aUser('sales');
  assert.throws(() => assertAiScope(sale, 'supply', 'ai_tasks#1'), (e) => e.status === 403);
  assert.throws(() => assertAiScope(sale, null, 'ai_tasks#1'), (e) => e.status === 403, 'khong ro phong ban => fail-closed');
});

test('sec3: quyen tool theo RBAC + Level 3 khong tu chay', async () => {
  // staff khong co quyen payments.write => tool tien bi tu choi.
  const staff = { id: 8, role: 'staff', dept_code: 'qa', username: 'staff' };
  const d = policy.decide({ agentKey: 'finance', tool: 'finance.record_payment', actor: staff, args: { amount: 1000 } });
  assert.equal(d.allow, false);
  // Du CEO cung khong tu duyet.
  const ceo = await aUser('ceo');
  const d2 = policy.decide({ agentKey: 'finance', tool: 'approval.decide', actor: { ...ceo, dept_code: 'ceo' }, args: {} });
  assert.equal(d2.allow, false);
  assert.equal(d2.requiresHuman, true);
});

test('life1: verification rong khong the hoan thanh task', async () => {
  const t = await tasks.createTask(db, { objective: 'Smoke: xac minh rong', dept_code: 'qa', idempotency_key: uniq('SMOKE-EMPTY') });
  await db.run("UPDATE ai_tasks SET status='in_progress' WHERE id=?", [t.id]);
  // {} khong phai bang chung: khong co action/bang chung => khong vao duoc trang thai xac minh.
  await assert.rejects(() => tasks.transition(db, t.id, 'verification_pending', {}), (e) => e.status === 400);
  await db.run("UPDATE ai_tasks SET status='verification_pending' WHERE id=?", [t.id]);
  // verified:true do client tu gui KHONG duoc chap nhan.
  await assert.rejects(
    () => tasks.transition(db, t.id, 'completed', { verification: { verified: true, verified_by: 1 } }),
    (e) => e.status === 400
  );
  const row = await db.get('SELECT status FROM ai_tasks WHERE id=?', [t.id]);
  assert.notEqual(row.status, 'completed');
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
});

test('life2: task cha khong hoan thanh khi task con con mo', async () => {
  const parent = await tasks.createTask(db, { objective: 'Smoke: parent', dept_code: 'qa', idempotency_key: uniq('SMOKE-PARENT') });
  const child = await tasks.createTask(db, { objective: 'Smoke: child', dept_code: 'qa', parent_task_id: parent.id, idempotency_key: uniq('SMOKE-CHILD') });
  await db.run("UPDATE ai_tasks SET status='verification_pending' WHERE id=?", [parent.id]);
  await assert.rejects(
    () => tasks.transition(db, parent.id, 'completed', {
      verification: { verified: true, source: 'backend', method: 'test', verified_at: new Date().toISOString() },
    }),
    (e) => e.status === 400 && /task con/i.test(e.message)
  );
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id IN (?,?)", [parent.id, child.id]);
});

test('life3: task.progress khong nhan `verification` do client gui', async () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/modules/ai/tools.js'), 'utf8');
  assert.ok(!/verification:\s*args\.verification/.test(src), 'tools.js khong duoc dung args.verification');
  const routeSrc = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/ai.js'), 'utf8');
  assert.ok(!/req\.body\.verification/.test(routeSrc), 'routes/ai.js khong duoc doc req.body.verification');
});

test('exec1: worker claim nguyen tu — 2 worker khong cung chay 1 task', async () => {
  const agent = registry.DEPARTMENT_AGENTS.find((a) => a.dept === 'qa') || registry.DEPARTMENT_AGENTS[0];
  const u = await aUser('ceo');
  const t = await tasks.createTask(db, {
    objective: 'Smoke: claim', dept_code: agent.dept, assignee_agent: agent.key, assignee_user: u.id,
    idempotency_key: uniq('SMOKE-CLAIM'),
  });
  const first = await worker.claimTask(t.id);
  const second = await worker.claimTask(t.id);
  assert.ok(first, 'lan claim dau thanh cong');
  assert.equal(second, null, 'lan claim thu 2 bi tu choi (dang co lease)');
  // Lease het han => thu hoi duoc va chay lai duoc.
  await db.run('UPDATE ai_tasks SET claim_expires_at=? WHERE id=?', [new Date(Date.now() - 60000).toISOString(), t.id]);
  const reclaimed = await worker.reclaimExpiredLeases();
  assert.ok(reclaimed.reclaimed >= 1);
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
});

test('exec2: human takeover nhat quan + khong tiep quan 2 lan', async () => {
  const u = await aUser('ceo');
  const t = await tasks.createTask(db, { objective: 'Smoke: takeover', dept_code: 'ceo', idempotency_key: uniq('SMOKE-TAKEOVER') });
  const r = await db.run("INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status) VALUES(?,?,?,'high','open') RETURNING id", [t.id, 'orchestrator', 'smoke']);
  const fbId = r.lastInsertRowid;
  const out = await db.tx((c) => failover.takeOver(c, fbId, { ...u, dept_code: 'ceo' }, 'smoke'));
  assert.equal(out.status, 'taken_over');
  assert.equal(Number(out.assigned_user), Number(u.id));
  const taskRow = await db.get('SELECT assignee_user FROM ai_tasks WHERE id=?', [t.id]);
  assert.equal(Number(taskRow.assignee_user), Number(u.id), 'task duoc giao cho nguoi tiep quan');
  // Nguoi khac tiep quan lai => 409 (khong ghi de).
  const u2 = await aUser('owner');
  await assert.rejects(() => db.tx((c) => failover.takeOver(c, fbId, { ...u2, dept_code: 'ceo' })), (e) => e.status === 409);
  // Nguoi khong co quyen takeover => 403.
  // F-02 (V17.957): 1 task chi co 1 fallback dang mo (unique index o DB), nen
  // dung task KHAC cho phep thu quyen, khong tao fallback thu 2 cho cung task.
  const staff = await aUser('staff');
  const t2 = await tasks.createTask(db, { objective: 'Smoke: takeover perm', dept_code: 'qa', idempotency_key: uniq('SMOKE-TAKEOVER2') });
  const r2 = await db.run("INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status) VALUES(?,?,?,'normal','open') RETURNING id", [t2.id, 'qa', 'smoke2']);
  await assert.rejects(() => db.tx((c) => failover.takeOver(c, r2.lastInsertRowid, { ...staff, dept_code: 'qa' })), (e) => e.status === 403);
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id IN (?,?)", [t.id, t2.id]);
  await db.run('DELETE FROM ai_fallback WHERE id IN (?,?)', [fbId, r2.lastInsertRowid]);
});

test('exec3: reconcile KHONG lay lai viec nguoi da tiep quan', async () => {
  const u = await aUser('ceo');
  const t = await tasks.createTask(db, { objective: 'Smoke: reconcile', dept_code: 'ceo', assignee_agent: 'ceo', idempotency_key: uniq('SMOKE-REC') });
  await db.run("UPDATE ai_tasks SET status='interrupted', assignee_user=? WHERE id=?", [u.id, t.id]);
  const out = await failover.reconcile('ceo');
  const row = await db.get('SELECT status FROM ai_tasks WHERE id=?', [t.id]);
  assert.equal(row.status, 'interrupted', 'khong lay lai task cua nguoi');
  assert.ok(out.keptHuman >= 1);
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
});

test('V27: gateway rechecks the live role and session even for reads', async () => {
  const actor = await aUser('ceo');
  const request = { agentKey: 'ceo', tool: 'agent.status', args: {} };
  for (const stale of [{ ...actor, role: 'owner' }, { ...actor, av: -1 }]) {
    await assert.rejects(gateway.execute({ ...request, actor: stale }), { code: 'FORBIDDEN' });
  }
});

test('exec4: gateway khong cho agent thay the chu so huu nghiep vu', async () => {
  const ceo = await aUser('ceo');
  const out = await gateway.execute({
    agentKey: 'ceo', tool: 'po.create', actor: { ...ceo, dept_code: 'ceo' },
    args: { amount: 100000, code: uniq('PO-SMOKE') },
  });
  assert.equal(out.ok, false);
  assert.match(String(out.reason), /supply|Central AI/i);
});

test('V26: concurrent retries share one action, changed payload or delegation conflicts', async () => {
  const actor = await aUser('ceo');
  const args = { dept_code: 'ceo', objective: uniq('ACTION'), instructions: { note: 'review', source: 'test' } };
  const request = { agentKey: 'ceo', actor, tool: 'task.create', idempotencyKey: uniq('KEY'), args };
  const pair = await Promise.all([
    gateway.execute(request),
    gateway.execute({ ...request, args: { instructions: { source: 'test', note: 'review' }, objective: args.objective, dept_code: 'ceo' } }),
  ]);
  assert.equal(pair.filter((r) => r.deduped).length, 1);
  assert.equal(pair[0].actionId, pair[1].actionId);
  assert.equal(pair[0].output.id, pair[1].output.id);
  assert.equal((await db.query('SELECT id FROM ai_tasks WHERE objective=?', [args.objective])).length, 1);
  for (const change of [
    { args: { ...args, instructions: { ...args.instructions, note: 'changed' } } },
    { actor: await aUser('owner') },
    { actor: { ...actor, dept_code: 'sales' } },
  ]) {
    await assert.rejects(gateway.execute({ ...request, ...change }), { code: 'CONFLICT' });
  }
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [pair[0].output.id]);
});

test('V26: runOnce claims one at a time, preserves handler outcomes and rejects a failed ACK', async (t) => {
  const queue = [2, 0, 1].map((event_version, i) => ({
    id: i + 1, event_type: 'test.event', event_version, locked_by: 'consumer', locked_generation: 1,
  }));
  const sequence = [];
  t.mock.method(db, 'query', async (sql, params) => {
    if (!sql.includes("UPDATE ai_events SET status='processing'")) return [];
    assert.equal(params.at(-1), 1);
    sequence.push('claim');
    return [queue.shift()];
  });
  t.mock.method(db, 'get', async () => ({ id: 1 }));
  t.mock.method(db, 'tx', async (fn) => fn({ lock: db.get, get: db.get }));
  t.mock.method(db, 'run', async (sql) => {
    if (sql.includes('locked_generation=COALESCE')) return { changes: 0 };
    const status = sql.match(/SET status='(\w+)'/)[1];
    sequence.push(status);
    return { changes: status === 'done' ? 0 : 1 };
  });
  t.mock.method(require('../src/modules/ai/replan'), 'sweep', async () => ({ replanned: 0 }));
  t.mock.method(require('../src/modules/ai/event-integrity'), 'raiseBacklogAlerts', async () => ({}));
  const out = await orchestrator.runOnce({ limit: 3 });
  assert.deepEqual(sequence, ['claim', 'pending', 'claim', 'dead', 'claim', 'done']);
  assert.deepEqual(out.results.map((r) => r.outcome), ['deferred', 'dead_letter', 'stale']);
});

test('sla1: task tre SLA o verification_pending van escalate duoc (khong ket vinh vien)', async () => {
  const t = await tasks.createTask(db, { objective: 'Smoke: sla verify', dept_code: 'qa', idempotency_key: uniq('SMOKE-SLA') });
  // Dua task vao verification_pending roi cho SLA qua han.
  await db.run("UPDATE ai_tasks SET status='verification_pending', sla_due_at=?, escalated=FALSE WHERE id=?", [new Date(Date.now() - 60000).toISOString(), t.id]);
  const r = await tasks.scanSlaBreaches(db);
  assert.ok(r.escalated >= 1, 'phai escalate duoc task verification_pending qua han');
  const row = await db.get('SELECT status, escalated FROM ai_tasks WHERE id=?', [t.id]);
  assert.equal(String(row.status), 'escalated');
  assert.equal(row.escalated === true || Number(row.escalated) === 1, true);
  await db.run("UPDATE ai_tasks SET status='cancelled' WHERE id=?", [t.id]);
});

test('sched1: truy van ton kho thap chay duoc (alias SQL dung, khong 500)', async () => {
  // Truoc day WHERE dung alias `s` trong khi subquery khai bao `s2`
  // => "missing FROM-clause entry for table s" lam hong ca cron tick.
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/common/scheduler.js'), 'utf8');
  const where = src.slice(src.indexOf('WHERE COALESCE((SELECT SUM('));
  const line = where.slice(0, where.indexOf('ORDER BY'));
  const declared = [...line.matchAll(/FROM stock_moves (\w+)/g)].map((m) => m[1]);
  const used = [...line.matchAll(/SUM\((\w+)\.qty\)/g)].map((m) => m[1]);
  assert.ok(declared.length && used.length);
  for (const u of used) assert.ok(declared.includes(u), `alias ${u} phai duoc khai bao trong subquery`);
});
