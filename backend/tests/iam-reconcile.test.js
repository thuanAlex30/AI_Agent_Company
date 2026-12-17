'use strict';
// iam-reconcile.test.js — doi soat IAM: dry-run KHONG ghi, quyen nhay cam can
// xac nhan rieng, apply co audit trong transaction va rollback khi loi.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const bcrypt = require('bcryptjs');
const db = require('../src/common/db');
const { get, run } = db;
const iam = require('../src/modules/iam/iam-reconcile');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();

/** Tao employee + user voi role CO CHU DICH sai (staff trong phong finance). */
async function mismatchedUser({ role = 'staff', dept = 'finance' } = {}) {
  const code = uniq('EMP');
  const deptRow = await get('SELECT code FROM departments WHERE code=?', [dept])
    || await get('SELECT code FROM departments ORDER BY id LIMIT 1');
  await run('INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)',
    [code, `P Test ${code}`, deptRow.code, 'Nhan vien', 'active']);
  const hash = await bcrypt.hash('Passw0rd!23', 10);
  const uname = `iam_${S}_${Math.random().toString(36).slice(2, 6)}`;
  const r = await run('INSERT INTO users(username,password_hash,role,employee_code,account_status) VALUES(?,?,?,?,?)',
    [uname, hash, role, code, 'active']);
  const u = await get('SELECT * FROM users WHERE username=?', [uname]);
  const e = await get('SELECT * FROM employees WHERE code=?', [code]);
  return { user: u, employee: e, code };
}

async function cleanup({ user, employee }) {
  await run('DELETE FROM resource_dept WHERE table_name=? AND record_id=?', ['users', user.id]);
  await run('DELETE FROM users WHERE id=?', [user.id]);
  await run('DELETE FROM employees WHERE id=?', [employee.id]);
}

test('iam1: dry-run KHONG thay doi role (khong nang/ha quyen hang loat)', async () => {
  const fx = await mismatchedUser();
  try {
    const before = await get('SELECT role FROM users WHERE id=?', [fx.user.id]);
    const res = await iam.reconcile({ apply: false });
    assert.equal(res.applied, false);
    assert.ok(res.changes.some((c) => Number(c.user_id) === Number(fx.user.id)),
      'phai de xuat thay doi cho user nay');
    const after = await get('SELECT role FROM users WHERE id=?', [fx.user.id]);
    assert.equal(after.role, before.role, 'dry-run khong duoc ghi');
    assert.equal(res.rollback, undefined, 'dry-run khong co gi de rollback');
  } finally { await cleanup(fx); }
});

test('iam2: apply co pham vi => doi role + ghi audit trong cung transaction', async () => {
  const fx = await mismatchedUser({ role: 'staff', dept: 'finance' });
  try {
    const auditBefore = await get('SELECT COUNT(*)::int n FROM audit_log WHERE table_name=? AND record_id=?', ['users', fx.user.id]);
    const res = await iam.reconcile({ apply: true, only: [fx.user.id], actorId: null, actor: 'iam-test' });
    assert.equal(res.applied, true);
    const ch = res.changes.find((c) => Number(c.user_id) === Number(fx.user.id));
    assert.ok(ch, 'phai co thay doi cho user nay');
    const after = await get('SELECT role FROM users WHERE id=?', [fx.user.id]);
    assert.equal(after.role, ch.after, 'role da duoc cap nhat');
    assert.notEqual(after.role, ch.before);
    const auditAfter = await get('SELECT COUNT(*)::int n FROM audit_log WHERE table_name=? AND record_id=?', ['users', fx.user.id]);
    assert.equal(auditAfter.n, auditBefore.n + 1, 'moi thay doi role phai co dung 1 dong audit');
    // Rollback info tra ve de co the khoi phuc.
    assert.ok(res.rollback.previous.some((p) => Number(p.user_id) === Number(fx.user.id)));
  } finally { await cleanup(fx); }
});

test('iam3: quyen nhay cam bi bo qua neu chua xac nhan rieng', async () => {
  // dept ceo => roleForEmployee co the tra ve ceo (privileged).
  const fx = await mismatchedUser({ role: 'staff', dept: 'ceo' });
  try {
    const res = await iam.reconcile({ apply: false, only: [fx.user.id] });
    const ch = res.changes.find((c) => Number(c.user_id) === Number(fx.user.id));
    const sk = res.skipped.find((c) => Number(c.user_id) === Number(fx.user.id));
    assert.ok(ch || sk, 'phai xuat hien trong changes hoac skipped');
    if (sk) {
      assert.match(sk.skip_reason, /nhay cam/);
      const applied = await iam.reconcile({ apply: true, only: [fx.user.id] });
      assert.ok(!applied.changes.some((c) => Number(c.user_id) === Number(fx.user.id)),
        'khong duoc ap dung quyen nhay cam khi chua xac nhan');
      const after = await get('SELECT role FROM users WHERE id=?', [fx.user.id]);
      assert.equal(after.role, 'staff', 'role khong doi');
    }
  } finally { await cleanup(fx); }
});

test('iam4: apply rollback toan bo khi mot thay doi that bai', async () => {
  const a = await mismatchedUser({ role: 'staff', dept: 'finance' });
  const b = await mismatchedUser({ role: 'staff', dept: 'finance' });
  try {
    // Chen trigger chan update cho user b => transaction phai rollback ca a.
    await run(`CREATE OR REPLACE FUNCTION _iam_block() RETURNS trigger AS $$
             BEGIN IF NEW.id = ${Number(b.user.id)} THEN RAISE EXCEPTION 'iam block'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await run('DROP TRIGGER IF EXISTS _iam_block_trg ON users');
    await run('CREATE TRIGGER _iam_block_trg BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION _iam_block()');
    try {
      await assert.rejects(
        () => iam.reconcile({ apply: true, only: [a.user.id, b.user.id] }),
        /iam block/
      );
      const aAfter = await get('SELECT role FROM users WHERE id=?', [a.user.id]);
      assert.equal(aAfter.role, 'staff', 'user a phai duoc rollback (khong nua voi)');
    } finally {
      await run('DROP TRIGGER IF EXISTS _iam_block_trg ON users');
      await run('DROP FUNCTION IF EXISTS _iam_block()');
    }
  } finally { await cleanup(a); await cleanup(b); }
});
