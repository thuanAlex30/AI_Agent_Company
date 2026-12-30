// l3-webhook-unallocated.test.js — [L3] tien ve ma khong phan bo duoc.
//
// Truoc fix: webhook nem 400 "Vuot remain" khi amount > remain, va 404 khi don
// khong con cong no / da refunded => ngan hang se gui lai mai mai, tien treo.
// Sau fix: ghi phan du (hoac toan bo) vao unallocated_payments + transactions
// unmatched + processed_at, tra 2xx. Chi 4xx khi sai chu ky / JSON hong / don la.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get, run, todayVN } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');
const { postWebhook } = require('./helpers/webhook');

const S = Date.now();

async function mkCustomer(suffix) {
  const code = `KHL3-${suffix}-${S}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0')]);
  return get('SELECT * FROM customers WHERE code=?', [code]);
}

test('l3a: amount > remain -> 2xx, phan du vao unallocated_payments (khong 400)', async () => {
  const c = await mkCustomer('A');
  await run(
    "INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,'pending','approved','unpaid',?)",
    [`L3A-${S}`, c.id, 1000000, todayVN()]
  );
  const order = await get('SELECT * FROM orders WHERE code=?', [`L3A-${S}`]);
  await financeService.createReceivable(null, { customer_id: c.id, order_id: order.id, amount: 1000000, created_by: null });

  const ref = `L3A-REF-${S}`;
  const r = await postWebhook({ bank_ref: ref, order_code: order.code, amount: 1500000, provider: 'vietqr' });
  assert.ok(r.status >= 200 && r.status < 300, 'phai 2xx, thuc te ' + r.status + ' ' + JSON.stringify(r.body));

  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [order.id]);
  assert.equal(Number(debt.paid), 1000000, 'cong no chi nhan toi remain');
  const un = await get('SELECT * FROM unallocated_payments WHERE bank_ref=?', [ref]);
  assert.ok(un, 'phan du phai duoc luu trong unallocated_payments');
  assert.equal(Number(un.amount), 500000, 'so du = amount - remain');
  assert.equal(un.status, 'held');
  const txRow = await get('SELECT * FROM transactions WHERE bank_ref=?', [ref]);
  assert.ok(txRow, 'phai co giao dich ngan hang');
  const log = await get('SELECT * FROM pay_webhook_logs WHERE bank_ref=?', [ref]);
  assert.ok(log && log.processed_at, 'webhook log phai co processed_at');
  const retry = await postWebhook({ provider: 'vietqr', amount: '1500000', order_code: order.code, bank_ref: ref });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body.data, { ...r.body.data, deduped: true });
  const conflict = await postWebhook({ bank_ref: ref, order_code: order.code, amount: 1500001, provider: 'vietqr' });
  assert.equal(conflict.status, 409);
  assert.equal((await get('SELECT COUNT(*) AS n FROM bank_payment_allocations WHERE bank_ref=?', [ref])).n, 1);
});

test('l3b: webhook cho don refunded -> 2xx + unallocated (khong 400/404)', async () => {
  const c = await mkCustomer('B');
  await run(
    "INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,'refunded','delivered','refunded',?)",
    [`L3B-${S}`, c.id, 500000, todayVN()]
  );
  const order = await get('SELECT * FROM orders WHERE code=?', [`L3B-${S}`]);
  const ref = `L3B-REF-${S}`;
  const r = await postWebhook({ bank_ref: ref, order_code: order.code, amount: 500000, provider: 'vietqr' });
  assert.ok(r.status >= 200 && r.status < 300, 'phai 2xx, thuc te ' + r.status + ' ' + JSON.stringify(r.body));
  const un = await get('SELECT * FROM unallocated_payments WHERE bank_ref=?', [ref]);
  assert.ok(un, 'tien ve don da hoan phai vao hang doi xu ly');
  const txRow = await get('SELECT * FROM transactions WHERE bank_ref=?', [ref]);
  assert.equal(txRow.status, 'unmatched', 'khong gan duoc vao don => unmatched');
});

test('l3c: webhook sai chu ky van 4xx (khong nuot loi that)', async () => {
  const c = await mkCustomer('C');
  await run("INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,'pending','approved','unpaid',?)",
    [`L3C-${S}`, c.id, 100000, todayVN()]);
  const order = await get('SELECT * FROM orders WHERE code=?', [`L3C-${S}`]);
  const r = await request(app).post('/api/public/payments/webhook')
    .set('x-signature', 'deadbeef').set('x-timestamp', String(Math.floor(Date.now() / 1000)))
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ bank_ref: `L3C-${S}`, order_code: order.code, amount: 100000 }));
  assert.equal(r.status, 401, 'sai chu ky phai 401, thuc te ' + r.status);
});

test('l3d: API unallocated_payments co RBAC (finance.read / payments.write)', async () => {
  const login = await request(app).post('/api/auth/login').send({ username: 'ketoan', password: 'User@123' });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const token = login.body.data.token;
  const list = await request(app).get('/api/unallocated-payments').set('Authorization', 'Bearer ' + token);
  assert.equal(list.status, 200, 'list phai 200: ' + JSON.stringify(list.body));
  const wh = await request(app).post('/api/auth/login').send({ username: 'kho', password: 'User@123' });
  const denied = await request(app).get('/api/unallocated-payments').set('Authorization', 'Bearer ' + wh.body.data.token);
  assert.equal(denied.status, 403, 'warehouse khong duoc doc tien chua phan bo');
  const deniedWrite = await request(app).post('/api/unallocated-payments/1/mark-refunded').set('Authorization', 'Bearer ' + wh.body.data.token);
  assert.equal(deniedWrite.status, 403, 'warehouse khong duoc xu ly tien');
});

test('l3e: mark-refunded ghi audit + doi trang thai', async () => {
  const c = await mkCustomer('E');
  await run("INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,'refunded','delivered','refunded',?)",
    [`L3E-${S}`, c.id, 200000, todayVN()]);
  const order = await get('SELECT * FROM orders WHERE code=?', [`L3E-${S}`]);
  const ref = `L3E-REF-${S}`;
  await postWebhook({ bank_ref: ref, order_code: order.code, amount: 200000 });
  const un = await get('SELECT * FROM unallocated_payments WHERE bank_ref=?', [ref]);
  const login = await request(app).post('/api/auth/login').send({ username: 'ketoan', password: 'User@123' });
  const mark = () => request(app).post(`/api/unallocated-payments/${un.id}/mark-refunded`)
    .set('Authorization', 'Bearer ' + login.body.data.token);
  await mark().send({}).expect(400);
  const refund_ref = 'DEBIT-' + ref;
  await mark().send({refund_ref}).expect(409);
  await run("INSERT INTO transactions(trans_date,amount,content,bank_ref,status) VALUES(?,?,?,?,'unmatched')",
    [todayVN(),-200000,ref,refund_ref]);
  await mark().send({refund_ref}).expect(403);
  const debit = await get('SELECT id FROM transactions WHERE bank_ref=?', [refund_ref]);
  await require('../src/common/scope').setBusinessScope(null, 'transactions', debit.id, 'finance');
  const r = await mark().send({refund_ref});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const replay = await mark().send({refund_ref}).expect(200);
  assert.deepEqual(replay.body.data, { ...r.body.data, deduped: true });
  await mark().send({ refund_ref: refund_ref + '-changed' }).expect(409);
  const after = await get('SELECT * FROM unallocated_payments WHERE id=?', [un.id]);
  assert.equal(after.status, 'refunded');
  const audit = await get("SELECT * FROM audit_log WHERE table_name='unallocated_payments' AND record_id=? ORDER BY id DESC LIMIT 1", [un.id]);
  assert.ok(audit, 'phai co audit cho thao tac hoan tien');
});
