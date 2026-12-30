'use strict';
// approvals-sod.test.js — V17.957 F-03: Separation of Duties o CAP CHUNG TU.
//
// Lo hong truoc fix: decideApproval chi so `ap.requester` voi nguoi duyet cua CHINH
// dong approval dang duyet. Vi vay:
//   A de xuat buoc 1, B de xuat buoc 2, roi A duyet buoc 2 va B duyet buoc 1 => lot.
// Sau fix: nguoi da de xuat BAT KY buoc nao cua chung tu khong duoc duyet BAT KY
// buoc nao khac cua cung chung tu (policy document_level trong approval-matrix.json),
// kiem tra trong transaction co khoa chung tu + toan bo approval cua no.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const bcrypt = require('bcryptjs');
const db = require('../src/common/db');
const { get, run } = db;
const gov = require('../src/modules/governance/approvals');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();

async function ensureUser(username, role, approvalLevel = null) {
  let u = await get('SELECT * FROM users WHERE username=?', [username]);
  if (!u) {
    const h = await bcrypt.hash('User@123', 10);
    await run('INSERT INTO users(username,password_hash,role,approval_level) VALUES(?,?,?,?)', [username, h, role, approvalLevel]);
    u = await get('SELECT * FROM users WHERE username=?', [username]);
  }
  return u;
}

/** Hop dong 60tr => cap chinh 'ceo' (+ legal neu note rui ro). */
async function newContract(amount = 60000000) {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const admin = await get("SELECT * FROM users WHERE username='admin'");
  const code = uniq('HD-SOD');
  await run("INSERT INTO contracts(code,customer_id,amount,status,created_by) VALUES(?,?,?,'pending_approval',?)",
    [code, cust.id, amount, admin.id]);
  return get('SELECT * FROM contracts WHERE code=?', [code]);
}

async function cleanup(ctId, approvalIds = []) {
  for (const id of approvalIds) await run('DELETE FROM approvals WHERE id=?', [id]);
  await run('DELETE FROM approvals WHERE ref_type=? AND ref_id=?', ['contract', ctId]);
  await run('DELETE FROM resource_dept WHERE table_name=? AND record_id IN (SELECT id FROM approvals WHERE ref_id=?)', ['approvals', ctId]);
  await run('DELETE FROM contracts WHERE id=?', [ctId]);
}

test('a superseded contract or a stale dialog cannot approve the current revision', async () => {
  const ct = await newContract();
  try {
    const mgr = await ensureUser('sod_mgr', 'manager');
    const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
    const submit = note => gov.requestApproval(null, {
      ref_type: 'contract', ref_id: ct.id, requester: mgr.id, level: 'ceo', note,
    });
    const first = await submit('Initial');
    const second = await submit('Revised terms');
    assert.ok(second.contract_revision > first.contract_revision);
    for (const id of [first.id, second.id]) {
      await assert.rejects(gov.decideApproval(null, id, {
        decider: ceo.id, decision: 'approved', contract_revision: first.contract_revision,
      }), { code: 'CONFLICT', status: 409 });
    }
    assert.equal((await get('SELECT status FROM approvals WHERE id=?', [second.id])).status, 'pending');
    assert.equal((await get('SELECT status FROM contracts WHERE id=?', [ct.id])).status, 'pending_approval');
  } finally { await cleanup(ct.id); }
});

test('F03-001/002: nguoi de xuat khong duoc duyet bat ky buoc nao cua chung tu', async () => {
  const ct = await newContract();
  const mgr = await ensureUser('sod_mgr', 'manager');
  const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
  try {
    const a1 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: mgr.id, level: 'ceo' });
    // Tu duyet chinh dong cua minh: chan.
    await assert.rejects(() => gov.decideApproval(null, a1.id, { decider: mgr.id, decision: 'approved' }),
      (e) => e.status === 403, 'requester khong duoc tu duyet');

    const a2 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: ceo.id, level: 'legal' });
    // mgr da de xuat buoc ceo => khong duoc duyet buoc legal (du khong phai dong cua minh).
    await assert.rejects(() => gov.decideApproval(null, a2.id, { decider: mgr.id, decision: 'approved' }),
      (e) => e.status === 403 && /SoD/i.test(e.message), 'phai chan duyet cheo trong cung chung tu');
  } finally { await cleanup(ct.id); }
});

test('F03-003: nhieu nguoi de xuat cung chung tu -> moi nguoi deu bi chan duyet cheo', async () => {
  const ct = await newContract();
  const u1 = await ensureUser('sod_u1', 'manager');
  const u2 = await ensureUser('sod_u2', 'manager');
  const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
  try {
    const a1 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: u1.id, level: 'ceo' });
    const a2 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: u2.id, level: 'legal' });
    await assert.rejects(() => gov.decideApproval(null, a2.id, { decider: u1.id, decision: 'approved' }), (e) => e.status === 403);
    await assert.rejects(() => gov.decideApproval(null, a1.id, { decider: u2.id, decision: 'approved' }), (e) => e.status === 403);
    // Nguoi khong de xuat gi thi duyet duoc (workflow hop le khong bi pha).
    const ok = await gov.decideApproval(null, a1.id, { decider: ceo.id, decision: 'approved' });
    assert.equal(ok.status, 'approved');
  } finally { await cleanup(ct.id); }
});

test('F03-004: duyet cheo dong thoi (race) -> khong ca hai cung thanh cong', async () => {
  const ct = await newContract();
  const u1 = await ensureUser('sod_r1', 'manager');
  const u2 = await ensureUser('sod_r2', 'manager');
  try {
    const a1 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: u1.id, level: 'ceo' });
    const a2 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: u2.id, level: 'legal' });
    // Duyet cheo: u1 duyet buoc cua u2, u2 duyet buoc cua u1, dong thoi.
    const res = await Promise.allSettled([
      gov.decideApproval(null, a2.id, { decider: u1.id, decision: 'approved' }),
      gov.decideApproval(null, a1.id, { decider: u2.id, decision: 'approved' }),
    ]);
    const okCount = res.filter((r) => r.status === 'fulfilled').length;
    const rows = await db.query('SELECT status FROM approvals WHERE id IN (?,?)', [a1.id, a2.id]);
    const approved = rows.filter((r) => r.status === 'approved').length;
    assert.equal(okCount, 0, 'khong ca hai cung thanh cong');
    assert.equal(approved, 0, 'khong approval nao duoc duyet cheo');
  } finally { await cleanup(ct.id); }
});

test('F03-005: nguoi duyet co cap cao hon nhung khong duoc bo qua SoD', async () => {
  const ct = await newContract();
  const owner = await ensureUser('sod_owner', 'owner', 'board');
  try {
    const a = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: owner.id, level: 'ceo' });
    await assert.rejects(() => gov.decideApproval(null, a.id, { decider: owner.id, decision: 'approved' }),
      (e) => e.status === 403, 'owner/board cung khong duoc tu duyet');
  } finally { await cleanup(ct.id); }
});

test('F03-006: CEO khong the bypass SoD bat buoc', async () => {
  const ct = await newContract();
  const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
  try {
    const a = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: ceo.id, level: 'ceo' });
    await assert.rejects(() => gov.decideApproval(null, a.id, { decider: ceo.id, decision: 'approved' }),
      (e) => e.status === 403);
  } finally { await cleanup(ct.id); }
});

test('F03-007: quyet dinh trung (duplicate decision) -> chi 1 lan, lan sau bi tu choi', async () => {
  const ct = await newContract();
  const mgr = await ensureUser('sod_mgr', 'manager');
  const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
  try {
    const a = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: mgr.id, level: 'ceo' });
    assert.equal((await gov.decideApproval(null, a.id, { decider: ceo.id, decision: 'approved' })).status, 'approved');
    await assert.rejects(() => gov.decideApproval(null, a.id, { decider: ceo.id, decision: 'rejected' }),
      (e) => e.status === 400, 'approval da quyet khong duoc chuyen tiep');
    const row = await get('SELECT status FROM approvals WHERE id=?', [a.id]);
    assert.equal(row.status, 'approved');
  } finally { await cleanup(ct.id); }
});

test('F03-008: hai chung tu khac nhau khong dung chung trang thai SoD', async () => {
  const ctA = await newContract(60000000);
  const ctB = await newContract(10000000); // cap 'manager'
  const mgr = await ensureUser('sod_mgr', 'manager');
  const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
  try {
    await gov.requestApproval(null, { ref_type: 'contract', ref_id: ctA.id, requester: mgr.id, level: 'ceo' });
    const b = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ctB.id, requester: ceo.id, level: 'manager' });
    // mgr de xuat o A, khong lien quan B => duyet B duoc.
    const ok = await gov.decideApproval(null, b.id, { decider: mgr.id, decision: 'approved' });
    assert.equal(ok.status, 'approved');
    // Nhung o A thi van bi chan.
    const aRow = await get("SELECT id FROM approvals WHERE ref_type='contract' AND ref_id=? AND status='pending'", [ctA.id]);
    await assert.rejects(() => gov.decideApproval(null, aRow.id, { decider: mgr.id, decision: 'approved' }),
      (e) => e.status === 403);
  } finally { await cleanup(ctA.id); await cleanup(ctB.id); }
});

test('F03-010: nguoi de xuat trong qua khu van bi bao ve (approval da quyet)', async () => {
  const ct = await newContract();
  const u1 = await ensureUser('sod_h1', 'manager');
  const ceo = await ensureUser('sod_ceo', 'ceo', 'ceo');
  try {
    const a1 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: u1.id, level: 'ceo' });
    await gov.decideApproval(null, a1.id, { decider: ceo.id, decision: 'approved' });
    // Buoc moi cua cung chung tu: u1 van bi chan du approval truoc da dong.
    const a2 = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: ceo.id, level: 'legal' });
    await assert.rejects(() => gov.decideApproval(null, a2.id, { decider: u1.id, decision: 'approved' }),
      (e) => e.status === 403);
  } finally { await cleanup(ct.id); }
});

test('F03-011: policy theo loai chung tu (khong hardcode 1 rule cho tat ca)', async () => {
  assert.equal(gov.sodPolicyFor('contract').document_level, true);
  assert.equal(gov.sodPolicyFor('order').document_level, true);
  assert.equal(gov.sodPolicyFor('leave').document_level, false);
});

test('F03-012: quyet dinh bi tu choi vi SoD co audit trail', async () => {
  const ct = await newContract();
  const mgr = await ensureUser('sod_mgr', 'manager');
  try {
    const a = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: mgr.id, level: 'ceo' });
    await assert.rejects(() => gov.decideApproval(null, a.id, { decider: mgr.id, decision: 'approved' }));
    const au = await get("SELECT * FROM audit_log WHERE table_name='approvals' AND record_id=? AND action='deny' ORDER BY id DESC LIMIT 1", [a.id]);
    assert.ok(au, 'phai ghi audit khi tu choi vi SoD');
    assert.match(String(au.new_json), /self_approval/);
  } finally { await cleanup(ct.id); }
});

test('nested approval denial survives outer rollback and uses the database actor', async () => {
  const ct = await newContract();
  const mgr = await ensureUser('sod_mgr', 'manager');
  try {
    const a = await gov.requestApproval(null, {ref_type:'contract', ref_id:ct.id, requester:mgr.id, level:'ceo'});
    await assert.rejects(db.tx(async c => {
      await c.run("UPDATE approvals SET note='rollback-only' WHERE id=?", [a.id]);
      await gov.decideApproval(c,a.id,{decider:mgr.id,decider_username:'forged',decision:'approved'});
    }), e => e.status === 403);
    const row = await get('SELECT status,note FROM approvals WHERE id=?',[a.id]);
    assert.equal(row.status,'pending');
    assert.notEqual(row.note,'rollback-only');
    const audits = await db.all("SELECT actor,new_json FROM audit_log WHERE table_name='approvals' AND record_id=? AND action='deny'",[a.id]);
    assert.equal(audits.length,1);
    assert.equal(audits[0].actor,'sod_mgr');
    assert.match(String(audits[0].new_json),/self_approval/);
  } finally { await cleanup(ct.id); }
});
