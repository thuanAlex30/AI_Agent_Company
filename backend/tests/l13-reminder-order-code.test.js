// l13-reminder-order-code.test.js — [L13] tin nhac no / cau tra loi agent phai
// dung MA DON (orders.code) va ky hieu "đ" thay "d".
//
// Truoc fix: buildReminderMessage in `debt.order_id` (so noi bo, khach khong biet)
// va "1234567d" (chu d thay vi đ). Agent cung in order_id trong cau tra loi.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');

const S = Date.now();
let seq = 0;

async function mkDebt() {
  const code = `KHL13-${S}-${++seq}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '0900000013']);
  const c = await get('SELECT * FROM customers WHERE code=?', [code]);
  const orderCode = `DH13-${S}-${seq}`;
  await run("INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,'pending','approved','unpaid',date('now'))",
    [orderCode, c.id, 1000000]);
  const o = await get('SELECT * FROM orders WHERE code=?', [orderCode]);
  const d = await financeService.createReceivable(null, { customer_id: c.id, order_id: o.id, amount: 1000000, created_by: null });
  return { debt: await get('SELECT * FROM debts WHERE id=?', [d.id]), order: o, cust: c };
}

test('reminder cursor survives transaction creation and excludes sent rows', async () => {
  const first = await mkDebt();
  const second = await mkDebt();
  const options = { afterId:first.debt.id };
  const result = await financeService.remindAll(null, 'test', null, options);
  assert.equal(result.sent, 1);
  assert.equal((await get('SELECT debt_id FROM reminder_log WHERE id=?', result.log_ids)).debt_id, second.debt.id);
  assert.equal((await financeService.remindAll(null, 'test', null, options)).total, 0);
});

test('l13a: tin nhac no dung MA DON, khong dung id noi bo', async () => {
  const { debt, order } = await mkDebt();
  const out = await financeService.remindDebt(null, debt.id, 'test');
  assert.ok(out.message.includes(order.code), `phai co ma don ${order.code}: ${out.message}`);
  assert.equal(new RegExp(`don\\s*#?${order.id}\\b`).test(out.message), false, 'khong duoc dung order_id noi bo: ' + out.message);
});

test('l13b: tin nhac no dung "đ" thay "d"', async () => {
  const { debt } = await mkDebt();
  const out = await financeService.remindDebt(null, debt.id, 'test');
  assert.ok(/đ/.test(out.message), 'phai dung ky hieu đ: ' + out.message);
  assert.equal(/[\d.,]d\b/.test(out.message), false, 'khong duoc dung "d" sau so tien: ' + out.message);
});

test('l13c: reminder_log luu dung noi dung da gui', async () => {
  const { debt, order } = await mkDebt();
  await financeService.remindDebt(null, debt.id, 'test');
  const log = await get('SELECT * FROM reminder_log WHERE debt_id=? ORDER BY id DESC LIMIT 1', [debt.id]);
  assert.ok(log, 'phai co reminder_log');
  assert.ok(String(log.message || '').includes(order.code), 'noi dung log phai co ma don: ' + log.message);
});

test('l13d: buildReminderMessage nhan ma don tu caller (khong in #id)', async () => {
  const { debt, order } = await mkDebt();
  const msg = financeService.buildReminderMessage(debt, 'Chi Lan', order.code);
  assert.ok(msg.includes(order.code));
  assert.ok(msg.includes('đ'));
});
