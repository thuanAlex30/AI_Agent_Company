// l14-payment-overdue.test.js — [L14] tra mot phan khong duoc ha trang thai overdue.
//
// Truoc fix: recordPayment luon set status='open' khi con no => cong no qua han
// bi "tre hon" sau moi lan khach tra mot phan, mat canh bao thu hoi.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run, businessDayVN } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');

const S = Date.now();

async function mkCustomer() {
  const code = `KHL14-${S}-${Math.random().toString(36).slice(2, 7)}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '0900000014']);
  return get('SELECT * FROM customers WHERE code=?', [code]);
}

test('l14a: tra mot phan cong no qua han => giu overdue', async () => {
  const c = await mkCustomer();
  const d = await financeService.createReceivable(null, { customer_id: c.id, amount: 1000000, due_date: businessDayVN(-10), created_by: null });
  await run("UPDATE debts SET status='overdue' WHERE id=?", [d.id]);
  await financeService.recordPayment(null, { debt_id: d.id, amount: 300000, method: 'cash', actor: 'test' });
  const cur = await get('SELECT * FROM debts WHERE id=?', [d.id]);
  assert.equal(cur.status, 'overdue', 'tra mot phan qua han phai giu overdue, thuc te ' + cur.status);
});

test('l14b: tra du => done (khong giu overdue)', async () => {
  const c = await mkCustomer();
  const d = await financeService.createReceivable(null, { customer_id: c.id, amount: 500000, due_date: businessDayVN(-10), created_by: null });
  await run("UPDATE debts SET status='overdue' WHERE id=?", [d.id]);
  await financeService.recordPayment(null, { debt_id: d.id, amount: 500000, method: 'cash', actor: 'test' });
  const cur = await get('SELECT * FROM debts WHERE id=?', [d.id]);
  assert.equal(cur.status, 'done');
});

test('l14c: cong no chua qua han van ve open khi tra mot phan', async () => {
  const c = await mkCustomer();
  const d = await financeService.createReceivable(null, { customer_id: c.id, amount: 500000, due_date: businessDayVN(10), created_by: null });
  await financeService.recordPayment(null, { debt_id: d.id, amount: 100000, method: 'cash', actor: 'test' });
  const cur = await get('SELECT * FROM debts WHERE id=?', [d.id]);
  assert.equal(cur.status, 'open');
});

test('l14d: hoan tien mot phan cua no da done => mo lai (khong done gia)', async () => {
  const c = await mkCustomer();
  const d = await financeService.createReceivable(null, { customer_id: c.id, amount: 400000, created_by: null });
  await financeService.recordPayment(null, { debt_id: d.id, amount: 400000, method: 'cash', actor: 'test' });
  assert.equal((await get('SELECT * FROM debts WHERE id=?', [d.id])).status, 'done');
  await financeService.recordPayment(null, { debt_id: d.id, amount: -100000, method: 'cash', actor: 'test' });
  const cur = await get('SELECT * FROM debts WHERE id=?', [d.id]);
  assert.notEqual(cur.status, 'done', 'hoan tien phai mo lai trang thai');
  assert.equal(Number(cur.paid), 300000);
});
