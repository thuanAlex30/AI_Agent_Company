// approval-scope-order.test.js — [L2]/[L6]/[L9]
//
// [L2] approval tao tu sales.createOrder / storefront phai co resource_dept, va
//      nguong duyet don phai doc approval-matrix.json (khong hardcode 50tr).
// [L6] huy don pending_approval phai dong approval pending; decide tren chung tu
//      da huy phai loi RO RANG (khong treo).
// [L9] propagateApproval khong duoc UPDATE truc tiep orders.status.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const fs = require('fs');
const request = require('supertest');
const app = require('../src/server');
const { get, run, tx } = require('../src/common/db');
const salesService = require('../src/modules/sales/service');
const gov = require('../src/modules/governance/approvals');
const { ensureStock, stockOf } = require('./helpers/stock');

const S = Date.now();

async function login(username, password) {
  const r = await request(app).post('/api/auth/login').send({ username, password });
  assert.equal(r.status, 200, 'login ' + username + ': ' + JSON.stringify(r.body));
  return r.body.data.token;
}

async function bigOrder(tag, requester = 'ketoan') {
  const c = await get("SELECT * FROM customers WHERE code='KH001'");
  const req = await get('SELECT * FROM users WHERE username=?', [requester]);
  const o = await salesService.createOrder(null, {
    code: `L2-${tag}-${S}`, customer_id: c.id,
    items: [{ sku: 'CF-SUA-01', qty: 2400 }], // 35k x 2400 = 84tr
    created_by: req.id, actor: req.username, requester_username: req.username,
  });
  return get('SELECT * FROM orders WHERE id=?', [o.id]);
}

test.before(async () => {
  await ensureStock('CF-SUA-01', 5000);
  await ensureStock('BANH-01', 500);
});

test('l2a: nguong duyet don doc tu approval-matrix (khong hardcode 50tr)', async () => {
  const matrix = JSON.parse(fs.readFileSync('docs/contract/approval-matrix.json', 'utf8'));
  assert.ok(Array.isArray(matrix.amount_routing.order), 'matrix co amount_routing.order');
  // Duoi nguong thap nhat => khong can duyet; tren nguong => can duyet.
  const first = matrix.amount_routing.order[0];
  assert.equal(gov.levelForAmount(Number(first.lt) - 1, 'order'), first.level);
  const top = matrix.amount_routing.order[matrix.amount_routing.order.length - 1];
  assert.equal(gov.levelForAmount(Number(top.gte), 'order'), top.level);

  const src = fs.readFileSync('src/modules/sales/service.js', 'utf8')
    + fs.readFileSync('src/public/orders.js', 'utf8');
  assert.equal(/50000000/.test(src), false, 'khong con hardcode 50000000 trong sales/public orders');
});

test('l2b: approval cua don co resource_dept (tao tu createOrder)', async () => {
  const o = await bigOrder('SCOPE');
  assert.equal(o.fulfillment_status, 'pending_approval');
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? ORDER BY id DESC LIMIT 1", [o.id]);
  assert.ok(ap, 'phai co approval cho don lon');
  const rd = await get("SELECT * FROM resource_dept WHERE table_name='approvals' AND record_id=?", [ap.id]);
  assert.ok(rd, 'approval phai co resource_dept (neu khong: nguoi duyet hop le bi 403)');
});

test('l2c: HTTP duyet don >= nguong -> approved, released_at, kho bi tru', async () => {
  const before = await stockOf('CF-SUA-01');
  const o = await bigOrder('HTTP');
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' ORDER BY id DESC LIMIT 1", [o.id]);
  assert.ok(ap);
  // admin (owner) khac requester (ketoan) => duoc duyet.
  const token = await login('admin', 'Admin@123');
  const r = await request(app).post(`/api/approvals/${ap.id}/decide`)
    .set('Authorization', 'Bearer ' + token)
    .send({ decision: 'approved', note: 'dong y' });
  assert.equal(r.status, 200, 'decide phai 200: ' + JSON.stringify(r.body));
  const after = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(after.fulfillment_status, 'approved');
  assert.ok(after.released_at, 'released_at phai co gia tri');
  assert.ok((await stockOf('CF-SUA-01')) < before, 'kho phai bi tru');
});

test('l6: huy don pending_approval dong approval pending; decide sau do loi ro rang', async () => {
  const o = await bigOrder('CANCEL');
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' ORDER BY id DESC LIMIT 1", [o.id]);
  assert.ok(ap);
  await salesService.cancelOrder(null, o.id, 'admin', 1);
  const apAfter = await get('SELECT * FROM approvals WHERE id=?', [ap.id]);
  assert.notEqual(apAfter.status, 'pending', 'approval pending phai duoc dong khi huy don');

  const token = await login('admin', 'Admin@123');
  const r = await request(app).post(`/api/approvals/${ap.id}/decide`)
    .set('Authorization', 'Bearer ' + token)
    .send({ decision: 'approved' });
  assert.ok([400, 409].includes(r.status), 'decide tren approval da dong phai 400/409, thuc te ' + r.status);
  assert.equal(r.body.ok, false);
});

test('l9: propagateApproval khong UPDATE truc tiep orders.status', async () => {
  const src = fs.readFileSync('src/modules/governance/approvals.js', 'utf8');
  const contractBranch = src.slice(src.indexOf("ap.ref_type === 'contract'"));
  assert.equal(/UPDATE\s+orders\s+SET\s+status/i.test(contractBranch), false,
    'nhanh contract khong duoc UPDATE orders.status truc tiep');
});

test('l9b: hop dong duoc duyet khi don pending_approval gan contract van theo state machine', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const admin = await get("SELECT * FROM users WHERE username='admin'");
  const code = `HDL9-${S}`;
  await run("INSERT INTO contracts(code,customer_id,amount,status,created_by) VALUES(?,?,?,'pending_approval',?)", [code, cust.id, 60000000, admin.id]);
  const ct = await get('SELECT * FROM contracts WHERE code=?', [code]);
  const o = await tx(async (c) => {
    const r = await c.run(
      "INSERT INTO orders(code,customer_id,contract_id,amount,status,fulfillment_status,payment_status,order_date,created_by) VALUES(?,?,?,?,'pending_approval','pending_approval','unpaid',date('now'),?)",
      [`L9-ORD-${S}`, cust.id, ct.id, 1000000, admin.id]
    );
    const { insertedId } = require('../src/common/db');
    const oid = insertedId(r, 'orders');
    return oid;
  });
  const ap = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: (await get("SELECT * FROM users WHERE username='ketoan'")).id, level: 'ceo' });
  await gov.decideApproval(null, ap.id, { decider: admin.id, decision: 'approved' });
  // >=50tr => can them buoc legal (contract_extra_legal).
  const legalAp = await gov.requestApproval(null, { ref_type: 'contract', ref_id: ct.id, requester: (await get("SELECT * FROM users WHERE username='ketoan'")).id, level: 'legal' });
  // [test-iso] Tu tao user legal cua RIENG file nay (truoc day phu thuoc user do
  // tests/approval.test.js tao => chay song song thi flaky "null.id").
  let legalUser = await get("SELECT * FROM users WHERE username='legal_test'");
  if (!legalUser) {
    const bcrypt = require('bcryptjs');
    const h = await bcrypt.hash('User@123', 10);
    await run("INSERT INTO users(employee_code,username,password_hash,role) VALUES('LGAL01','legal_test',?,'legal') ON CONFLICT(username) DO NOTHING", [h]);
    legalUser = await get("SELECT * FROM users WHERE username='legal_test'");
  }
  await gov.decideApproval(null, legalAp.id, { decider: legalUser.id, decision: 'approved' });
  const ctAfter = await get('SELECT * FROM contracts WHERE id=?', [ct.id]);
  assert.equal(ctAfter.status, 'signed');
  const oAfter = await get('SELECT * FROM orders WHERE id=?', [o]);
  // Khong duoc nhay status lung tung: fulfillment van la pending_approval
  // va status legacy phai la gia tri DAN XUAT nhat quan.
  assert.equal(oAfter.fulfillment_status, 'pending_approval');
  assert.equal(oAfter.status, salesService.deriveLegacyStatus(oAfter.fulfillment_status, oAfter.payment_status));
});
