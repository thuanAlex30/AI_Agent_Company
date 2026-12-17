'use strict';
// actor-provenance.test.js — V17.957 AI-01: identity provenance & self-requested approval.
//
// Lo hong truoc fix:
//   - gateway.execute({ selfRequested }) nhan BOOLEAN TU CALLER; khong noi nao tinh
//     gia tri nay => luon false => guard chong tu duyet khong bao gio chay.
//   - policy.decide() chi chan khi `selfRequested === true`, nen `undefined`/gia tri
//     la deu di qua.
//   - ai_actions khong ghi ai khoi tao / ai thuc thi / thay mat ai => khong truy vet duoc.
// Sau fix: backend tu tinh provenance tu DB that, ghi vao ai_actions, va policy
// fail-closed khi provenance khong xac dinh.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');
const { get, run } = db;
const gateway = require('../src/modules/ai/gateway');
const policy = require('../src/modules/ai/policy');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`;

async function admin() { return get("SELECT * FROM users WHERE username='admin'"); }

test('AI01-001: user khoi tao hanh dong => initiated_by_user la user that', async () => {
  const u = await admin();
  const p = await gateway.resolveProvenance(db, { agentKey: 'orchestrator', tool: 'approval.request', actor: u, args: {} });
  assert.equal(p.initiatedByUser, Number(u.id));
  assert.equal(p.selfRequested, false);
});

test('AI01-002: agent khoi tao hanh dong => self_requested false neu khong phai requester', async () => {
  const u = await admin();
  const p = await gateway.resolveProvenance(db, { agentKey: 'orchestrator', tool: 'finance.record_payment', actor: u, args: {} });
  assert.equal(p.selfRequested, false);
});

test('AI01-003: agent thay mat user duyet chinh de xuat cua user do => self_requested true', async () => {
  const u = await admin();
  const r = await run(
    "INSERT INTO approvals(ref_type,ref_id,requester,level,status,note) VALUES('expense',?,?,'manager','pending','provenance')",
    [Math.floor(Math.random() * 1000000), u.id]
  );
  const apId = r.lastInsertRowid;
  try {
    const p = await gateway.resolveProvenance(db, { agentKey: 'orchestrator', tool: 'approval.decide', actor: u, args: { ref_id: apId } });
    assert.equal(p.selfRequested, true, 'actor la requester => khong duoc tu duyet');
  } finally { await run('DELETE FROM approvals WHERE id=?', [apId]); }
});

test('AI01-004: agent khong the tu duyet hanh dong cua chinh no (policy)', () => {
  // approval.request la muc 2 (manager co quyen) => guard SoD la thu duoc do,
  // khong bi luat "Level 3 luon can nguoi" che mat.
  const u = { id: 1, role: 'manager', dept_code: 'sales', username: 'x' };
  const blocked = policy.decide({ agentKey: 'orchestrator', tool: 'approval.request', actor: u, args: {}, context: { selfRequested: true } });
  assert.equal(blocked.allow, false);
  assert.equal(blocked.requiresHuman, true);
  assert.match(blocked.reason, /tu duyet/i);
  // approval.decide van bi chan boi luat Level 3 (phong thu nhieu lop).
  const lvl3 = policy.decide({ agentKey: 'orchestrator', tool: 'approval.decide', actor: u, args: {}, context: { selfRequested: true } });
  assert.equal(lvl3.allow, false);
  assert.equal(lvl3.level, 3);
});

test('AI01-005: provenance KHONG XAC DINH => fail-closed, khong cho tu duyet', () => {
  const u = { id: 1, role: 'manager', dept_code: 'sales', username: 'x' };
  // undefined: truoc day `=== true` => di qua. Nay phai bi chan.
  const r = policy.decide({ agentKey: 'orchestrator', tool: 'approval.request', actor: u, args: {}, context: {} });
  assert.equal(r.allow, false);
  assert.match(r.reason, /provenance/i);
});

test('AI01-006: co flag selfRequested=false gia tu client cung khong bypass (backend tinh lai)', async () => {
  const u = await admin();
  const r = await run(
    "INSERT INTO approvals(ref_type,ref_id,requester,level,status,note) VALUES('expense',?,?,'manager','pending','forged')",
    [Math.floor(Math.random() * 1000000), u.id]
  );
  const apId = r.lastInsertRowid;
  try {
    // Caller khai selfRequested=false (gia), nhung DB chung minh actor la requester.
    const p = await gateway.resolveProvenance(db, { agentKey: 'orchestrator', tool: 'approval.decide', actor: u, args: { ref_id: apId } });
    assert.equal(p.selfRequested, true, 'DB la nguon su that, khong phai tham so caller');
  } finally { await run('DELETE FROM approvals WHERE id=?', [apId]); }
});

test('AI01-007: ai_actions ghi day du provenance', async () => {
  const u = await admin();
  const key = uniq('prov');
  await run(
    `INSERT INTO ai_actions(agent_key,tool,actor_type,delegated_user,autonomy_level,status,idempotency_key,
       initiated_by_user,actor_agent,self_requested)
     VALUES('orchestrator','approval.decide','ai',?,1,'denied',?,?,'orchestrator',true)`,
    [u.id, key, u.id]
  );
  try {
    const row = await get('SELECT * FROM ai_actions WHERE idempotency_key=?', [key]);
    assert.equal(Number(row.initiated_by_user), Number(u.id));
    assert.equal(row.actor_agent, 'orchestrator');
    assert.equal(row.self_requested, true);
  } finally { await run('DELETE FROM ai_actions WHERE idempotency_key=?', [key]); }
});

test('AI01-008: hanh dong khong phai approval/finance khong bi anh huong', () => {
  const u = { id: 1, role: 'admin', dept_code: 'ceo', username: 'x' };
  const r = policy.decide({ agentKey: 'orchestrator', tool: 'task.list', actor: u, args: {}, context: {} });
  assert.notEqual(r.reason && /provenance/i.test(r.reason), true);
});

test('AI01-009: agent khac phong ban van khong duoc thay the chu so huu nghiep vu', () => {
  const u = { id: 1, role: 'admin', dept_code: 'ceo', username: 'x' };
  const r = policy.decide({ agentKey: 'orchestrator', tool: 'finance.record_payment', actor: u, args: { amount: 1 }, context: { selfRequested: false } });
  assert.equal(r.allow, false);
});
