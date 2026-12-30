// l5-lookup-remain.test.js — [L5] remain phai theo 2 truc trang thai.
//
// Truoc fix: remain = amount - paid chi dua vao cong no => don da huy / da tu choi
// van bao khach "con no", don da refunded van con so du => storefront bao khach
// tra tien lan nua. Khong co held_amount nen tien da nhan (dang cho duyet) khong
// duoc hien thi.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get, run, todayVN } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');

const S = Date.now();

async function mkOrder(suffix, fields = {}) {
  const code = `KHL5${suffix}-${S}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [`${code}-KH`, 'KH ' + code, '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0')]);
  const cust = await get('SELECT * FROM customers WHERE code=?', [`${code}-KH`]);
  await run(
    "INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,?,?,?,?)",
    [code, cust.id, 1000000, fields.status || 'pending', fields.fulfillment_status || 'approved', fields.payment_status || 'unpaid', todayVN()]
  );
  const order = await get('SELECT * FROM orders WHERE code=?', [code]);
  return { order, cust };
}

async function lookup(order, phone) {
  const r = await request(app).get(`/api/public/orders/${order.code}`).set('X-Contact',phone);
  return r;
}

test('l5a: don da huy => remain 0 va co ly do ro rang', async () => {
  const { order, cust } = await mkOrder('A', { status: 'cancelled', fulfillment_status: 'cancelled', payment_status: 'unpaid' });
  await run("INSERT INTO debts(customer_id,order_id,type,amount,paid,status) VALUES(?,?,'receivable',1000000,0,'cancelled')",[cust.id,order.id]);
  const r = await lookup(order, cust.phone);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(Number(r.body.data.remain), 0, 'don da huy khong con phai thu');
  assert.ok(r.body.data.remain_reason, 'phai hien thi ro ly do');
});

test('l5b: don bi tu choi (rejected) => remain 0', async () => {
  const { order, cust } = await mkOrder('B', { status: 'cancelled', fulfillment_status: 'rejected', payment_status: 'unpaid' });
  await run("INSERT INTO debts(customer_id,order_id,type,amount,paid,status) VALUES(?,?,'receivable',1000000,0,'cancelled')",[cust.id,order.id]);
  const r = await lookup(order, cust.phone);
  assert.equal(Number(r.body.data.remain), 0);
});

test('l5c: don da refunded => remain 0', async () => {
  const { order, cust } = await mkOrder('C', { status: 'refunded', fulfillment_status: 'delivered', payment_status: 'refunded' });
  await run("INSERT INTO debts(customer_id,order_id,type,amount,paid,status) VALUES(?,?,'receivable',1000000,0,'cancelled')",[cust.id,order.id]);
  const r = await lookup(order, cust.phone);
  assert.equal(Number(r.body.data.remain), 0);
});

test('l5d: don dang xu ly binh thuong => remain = amount - paid', async () => {
  const { order, cust } = await mkOrder('D', { status: 'approved', fulfillment_status: 'approved', payment_status: 'unpaid' });
  const d = await financeService.createReceivable(null, { customer_id: cust.id, order_id: order.id, amount: 1000000, created_by: null });
  await financeService.recordPayment(null, { debt_id: d.id, order_id: order.id, amount: 300000, method: 'cash', actor: 'test' });
  const r = await lookup(order, cust.phone);
  assert.equal(Number(r.body.data.remain), 700000);
});

test('l5e: co held_amount (tien da nhan nhung cho duyet)', async () => {
  const { order, cust } = await mkOrder('E', { status: 'pending_approval', fulfillment_status: 'pending_approval', payment_status: 'unpaid' });
  // Pending approval holds funds before the receivable is posted.
  await run(
    "INSERT INTO unallocated_payments(bank_ref,order_id,amount,method,status,note) VALUES(?,?,?,?,'held',?)",
    [`L5E-${S}`, order.id, 400000, 'bank', 'tien cho duyet']
  );
  const r = await lookup(order, cust.phone);
  assert.equal(Number(r.body.data.held_amount), 400000, 'phai bao tien da nhan dang giu');
  assert.equal(Number(r.body.data.remain), 600000, 'remain tru tien dang giu (khong bao khach tra lai phan da chuyen)');
});

test('public balance never quotes another payment when the receipt and cached debt diverge', async () => {
  const { order, cust } = await mkOrder('Mismatch', { status: 'approved' });
  const debt = await financeService.createReceivable(null, {customer_id:cust.id,order_id:order.id,amount:order.amount});
  const db = require('../src/common/db');
  const rollback = Error('rollback fixture');
  await assert.rejects(db.tx(async c => {
    await c.run("INSERT INTO payments(order_id,debt_id,amount,method) VALUES(?,?,10000,'cash')",[order.id,debt.id]);
    await assert.rejects(require('../src/public/order-balance').orderBalance(order), {code:'BALANCE_INVALID'});
    throw rollback;
  }), e => e === rollback);
});
