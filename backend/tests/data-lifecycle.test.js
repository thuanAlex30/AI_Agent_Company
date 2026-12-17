'use strict';
// data-lifecycle.test.js — V17.957 F-04 (resource department scope) va F-08 (snapshot lifecycle).
//
// F-04: resource_dept chi duoc ghi tu service tao ban ghi. Ban ghi duoc tao boi seed/
//       script/import/job nen KHONG co pham vi => 403 vinh vien (fail-closed, khong ro ri)
//       nhung khong ai biet con bao nhieu. reconcileResourceScope() liet ke, suy ra
//       phong ban theo DEPT_RULES va (chi khi apply) chen pham vi con thieu.
// F-08: ai_context_snapshots chi INSERT, khong TTL/version/checksum/cleanup.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');
const { get, run } = db;
const scope = require('../src/common/scope');
const snap = require('../src/modules/ai/snapshot-lifecycle');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`;

// ---------------------------------------------------------------------------
// F-04
// ---------------------------------------------------------------------------

test('F04-001: resource co pham vi hop le => truy cap duoc', async () => {
  const admin = await get("SELECT * FROM users WHERE username='admin'");
  const r = await run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [uniq('C'), 'scope ok']);
  const id = r.lastInsertRowid;
  try {
    await scope.setBusinessScope(db, 'customers', id, 'sales');
    assert.equal(await scope.assertBusinessScope(db, { ...admin, dept_code: 'sales', role: 'manager' }, 'customers', id), true);
  } finally {
    await run('DELETE FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    await run('DELETE FROM customers WHERE id=?', [id]);
  }
});

test('F04-002: doc cheo phong ban bi chan (403)', async () => {
  const r = await run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [uniq('C'), 'cross read']);
  const id = r.lastInsertRowid;
  try {
    await scope.setBusinessScope(db, 'customers', id, 'sales');
    await assert.rejects(
      () => scope.assertBusinessScope(db, { username: 'x', role: 'staff', dept_code: 'supply' }, 'customers', id),
      (e) => e.code === 'FORBIDDEN' || e.status === 403
    );
  } finally {
    await run('DELETE FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    await run('DELETE FROM customers WHERE id=?', [id]);
  }
});

test('F04-003: ghi cheo phong ban bi chan qua requireDept/enforceDept', () => {
  assert.throws(() => scope.enforceDept({ role: 'staff', dept_code: 'sales' }, 'supply', 'don hang'), /quyen/);
  assert.equal(scope.canAccessDept({ role: 'staff', dept_code: 'sales' }, 'sales'), true);
});

test('F04-004: resource thieu pham vi => reconcile phat hien, KHONG am tham', async () => {
  const r = await run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [uniq('C'), 'no scope']);
  const id = r.lastInsertRowid;
  try {
    const out = await scope.reconcileResourceScope(db, { tables: ['customers'], apply: false });
    assert.equal(out.dry_run, true);
    assert.ok(out.missing >= 1, 'phai dem duoc ban ghi thieu pham vi');
    const stillMissing = await get('SELECT COUNT(*) c FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    assert.equal(Number(stillMissing.c), 0, 'dry-run KHONG duoc ghi gi');
  } finally { await run('DELETE FROM customers WHERE id=?', [id]); }
});

test('F04-005: reconcile apply chen pham vi con thieu theo DEPT_RULES', async () => {
  const r = await run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [uniq('C'), 'backfill']);
  const id = r.lastInsertRowid;
  try {
    await scope.reconcileResourceScope(db, { tables: ['customers'], apply: true });
    const row = await get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    assert.ok(row, 'phai co pham vi sau khi apply');
    assert.equal(row.dept_code, 'sales', 'fallback cua customers la sales');
  } finally {
    await run('DELETE FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    await run('DELETE FROM customers WHERE id=?', [id]);
  }
});

test('F04-006: reconcile idempotent (apply 2 lan khong nhan doi)', async () => {
  const r = await run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [uniq('C'), 'idem']);
  const id = r.lastInsertRowid;
  try {
    await scope.reconcileResourceScope(db, { tables: ['customers'], apply: true });
    const out2 = await scope.reconcileResourceScope(db, { tables: ['customers'], apply: true });
    const n = await get('SELECT COUNT(*) c FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    assert.equal(Number(n.c), 1, 'chi 1 dong pham vi');
    assert.equal(out2.tables.find((t) => t.table === 'customers').filled, 0);
  } finally {
    await run('DELETE FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    await run('DELETE FROM customers WHERE id=?', [id]);
  }
});

test('F04-007: reconcile khong ghi de pham vi da co (khong sua lich su)', async () => {
  const r = await run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [uniq('C'), 'keep']);
  const id = r.lastInsertRowid;
  try {
    await scope.setBusinessScope(db, 'customers', id, 'supply');
    await scope.reconcileResourceScope(db, { tables: ['customers'], apply: true });
    const row = await get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    assert.equal(row.dept_code, 'supply', 'pham vi da co phai duoc giu nguyen');
  } finally {
    await run('DELETE FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', id]);
    await run('DELETE FROM customers WHERE id=?', [id]);
  }
});

test('F04-008: job nen (khong co user) van phai co pham vi ro rang', async () => {
  const out = await scope.reconcileResourceScope(db, { tables: ['customers'], apply: false });
  assert.equal(typeof out.missing, 'number');
  assert.ok(Array.isArray(out.unresolved), 'ban ghi khong suy ra duoc phai duoc liet ke');
});

test('F04-009: pham vi sai phong ban khong ton tai => khong the chen', async () => {
  await assert.rejects(
    () => scope.setBusinessScope(db, 'customers', 999999999, 'khong_ton_tai'),
    (e) => /phong ban|foreign key|violates/i.test(String(e.message))
  );
});

test('F04-010: user khong co phong ban => fail-closed (khong thay gi)', () => {
  const s = scope.resolveScope({ role: 'staff', dept_code: null });
  assert.equal(s.denied, true);
  assert.deepEqual(s.depts, []);
});

// ---------------------------------------------------------------------------
// F-08
// ---------------------------------------------------------------------------

test('F08-001: snapshot duoc tao active voi version + checksum', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { a: 1 }, fingerprint: uniq('fp') });
  const row = await get('SELECT * FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]);
  try {
    assert.equal(row.status, 'active');
    assert.equal(Number(row.schema_version), snap.SCHEMA_VERSION);
    assert.equal(row.checksum, snap.checksumOf(JSON.stringify({ a: 1 })));
    assert.ok(row.expires_at, 'phai co han su dung');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-002: integrity check phat hien payload bi sua trai phep', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { a: 1 }, fingerprint: 'fp-x' });
  try {
    await run("UPDATE ai_context_snapshots SET payload='{\"a\":999}' WHERE scope_key=?", [scopeKey]);
    const hit = await snap.load(db, { scopeKey, fingerprint: 'fp-x' });
    assert.equal(hit, null, 'checksum lech => khong duoc dung snapshot');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-003: snapshot sai schema_version khong duoc dung', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { b: 2 }, fingerprint: 'fp-v' });
  try {
    await run('UPDATE ai_context_snapshots SET schema_version=999 WHERE scope_key=?', [scopeKey]);
    assert.equal(await snap.load(db, { scopeKey, fingerprint: 'fp-v' }), null);
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-004: snapshot moi thay the ban cu (superseded), chi 1 active', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { v: 1 }, fingerprint: 'fp-1' });
  await snap.save(db, { scopeKey, payload: { v: 2 }, fingerprint: 'fp-2' });
  try {
    const rows = await db.query('SELECT fingerprint, status FROM ai_context_snapshots WHERE scope_key=? ORDER BY id', [scopeKey]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'superseded');
    assert.equal(rows[1].status, 'active');
    const active = await get("SELECT COUNT(*) c FROM ai_context_snapshots WHERE scope_key=? AND status='active'", [scopeKey]);
    assert.equal(Number(active.c), 1);
    const hit = await snap.load(db, { scopeKey });
    assert.equal(hit.fingerprint, 'fp-2', 'chi tra ban moi nhat');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-005: snapshot het han => khong load duoc, cleanup chuyen expired', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { c: 3 }, fingerprint: 'fp-exp' });
  try {
    // Mo phong da het han bang cach doi CA created_at va expires_at (giu bat bien
    // expires_at > created_at cua CHECK constraint) thay vi pha bat bien do.
    await run("UPDATE ai_context_snapshots SET created_at=CURRENT_TIMESTAMP - INTERVAL '2 days', expires_at=CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE scope_key=?", [scopeKey]);
    assert.equal(await snap.load(db, { scopeKey }), null);
    const out = await snap.cleanup(db);
    assert.ok(out.expired >= 1);
    const row = await get('SELECT status FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]);
    assert.equal(row.status, 'expired');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-006: snapshot active con han duoc bao ve khoi cleanup', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { d: 4 }, fingerprint: 'fp-live' });
  try {
    await snap.cleanup(db);
    const row = await get('SELECT status FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]);
    assert.equal(row.status, 'active');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-007: cleanup idempotent', async () => {
  const a = await snap.cleanup(db);
  const b = await snap.cleanup(db);
  assert.equal(b.expired, 0);
  assert.equal(typeof a.archived, 'number');
});

test('F08-008: tenant/phong ban isolation khi load', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, deptCode: 'sales', payload: { e: 5 }, fingerprint: 'fp-dept' });
  try {
    assert.equal(await snap.load(db, { scopeKey, deptCodes: ['supply'] }), null, 'sai phong ban => khong tra');
    assert.ok(await snap.load(db, { scopeKey, deptCodes: ['sales'] }), 'dung phong ban => tra');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-009: load tra dung payload va cap nhat last_used_at', async () => {
  const scopeKey = uniq('snap');
  await snap.save(db, { scopeKey, payload: { f: 6 }, fingerprint: 'fp-load' });
  try {
    const hit = await snap.load(db, { scopeKey, fingerprint: 'fp-load' });
    assert.ok(hit);
    assert.deepEqual(typeof hit.payload === 'string' ? JSON.parse(hit.payload) : hit.payload, { f: 6 });
    assert.ok(hit.last_used_at);
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-010: checksum tinh tren dung payload duoc luu (khong truncate sai)', async () => {
  const scopeKey = uniq('snap');
  // Payload lon hon gioi han luu: checksum phai khop du lieu THAT SU nam trong DB.
  const big = { blob: 'x'.repeat(snap.MAX_PAYLOAD + 5000) };
  await snap.save(db, { scopeKey, payload: big, fingerprint: 'fp-big' });
  try {
    const row = await get('SELECT payload, checksum FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]);
    const stored = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
    assert.equal(row.checksum, snap.checksumOf(stored), 'checksum phai mo ta dung du lieu da luu');
    assert.ok(stored.length <= snap.MAX_PAYLOAD);
    // Va ban ghi do phai load duoc (checksum khop), khong bi coi la bi sua trai phep.
    const hit = await snap.load(db, { scopeKey, fingerprint: 'fp-big' });
    assert.ok(hit, 'snapshot hop le phai load duoc');
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-011: ON CONFLICT cap nhat noi dung moi, khong chi doi trang thai', async () => {
  const scopeKey = uniq('snap');
  const fp = 'fp-same';
  await snap.save(db, { scopeKey, payload: { v: 'cu' }, fingerprint: fp });
  await snap.save(db, { scopeKey, payload: { v: 'moi' }, fingerprint: fp });
  try {
    const row = await get('SELECT payload, checksum FROM ai_context_snapshots WHERE scope_key=? AND fingerprint=?', [scopeKey, fp]);
    const stored = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
    assert.match(stored, /moi/, 'payload phai duoc cap nhat');
    assert.equal(row.checksum, snap.checksumOf(stored));
    const hit = await snap.load(db, { scopeKey, fingerprint: fp });
    assert.match(JSON.stringify(hit.payload), /moi/);
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

test('F08-012: hai save dong thoi khong tao 2 snapshot active', async () => {
  const scopeKey = uniq('snap');
  try {
    await Promise.all([
      snap.save(db, { scopeKey, payload: { n: 1 }, fingerprint: 'fp-c1' }),
      snap.save(db, { scopeKey, payload: { n: 2 }, fingerprint: 'fp-c2' }),
    ]);
    const active = await get("SELECT COUNT(*) c FROM ai_context_snapshots WHERE scope_key=? AND status='active'", [scopeKey]);
    assert.equal(Number(active.c), 1, 'unique active snapshot phai duoc giu, khong nem loi');
    assert.ok(await snap.load(db, { scopeKey }));
  } finally { await run('DELETE FROM ai_context_snapshots WHERE scope_key=?', [scopeKey]); }
});

