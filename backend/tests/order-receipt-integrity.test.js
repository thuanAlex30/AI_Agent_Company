const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { tx, todayVN } = require('../src/common/db');
const finance = require('../src/modules/finance/service');
const sales = require('../src/modules/sales/service');
const { orderBalance } = require('../src/public/order-balance');

async function withOrder(check) {
  const rollback = new Error('rollback fixture');
  await assert.rejects(tx(async c => {
    const customer = await c.get("SELECT id FROM customers WHERE code='KH001'");
    const order = await c.get(`INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date)
      VALUES(?,?,100,'pending','approved','unpaid',?) RETURNING *`, ['AR-'+Date.now(), customer.id, todayVN()]);
    const ar = await finance.createReceivable(c, { customer_id: customer.id, order_id: order.id, amount: 100 });
    await check(c, order, ar);
    throw rollback;
  }), err => err === rollback);
}

test('supplier payments do not hide the customer balance or prevent an unpaid cancellation', () =>
  withOrder(async (c, order, ar) => {
    const ap = await finance.createPayable(c, { order_id: order.id, amount: 150 });
    await finance.recordPayment(c, { debt_id: ap.id, amount: 150, method: 'cash', actor: 'test' });
    const balance = await orderBalance(order);
    assert.equal(balance.paid, 0);
    assert.equal(balance.remain, 100);
    const cancelled = await sales.cancelOrder(c, order.id, 'test');
    assert.equal(cancelled.status, 'cancelled');
    assert.deepEqual(await c.get('SELECT paid,status FROM debts WHERE id=?', [ap.id]), { paid: 150, status: 'done' });
    assert.equal((await c.get('SELECT status FROM debts WHERE id=?', [ar.id])).status, 'cancelled');
    assert.equal((await orderBalance(await c.get('SELECT * FROM orders WHERE id=?', [order.id]))).remain, 0);
  }));

test('a payment with a mismatched supplier order cannot be silently ignored as a disbursement', () =>
  withOrder(async (c, order, ar) => {
    const ap = await finance.createPayable(c, { amount: 150 });
    await c.run("INSERT INTO payments(order_id,debt_id,amount,method) VALUES(?,?,10,'cash')", [order.id, ap.id]);
    await assert.rejects(orderBalance(order), { code: 'BALANCE_INVALID' });
    await assert.rejects(finance.recordPayment(c, { debt_id: ar.id, amount: 20, method: 'cash' }), { code: 'CONFLICT' });
    assert.equal((await c.get('SELECT paid FROM debts WHERE id=?', [ar.id])).paid, 0);
  }));

test('a pending approval with a posted customer receipt cannot close through rejection', () =>
  withOrder(async (c, order, ar) => {
    await finance.recordPayment(c, { debt_id: ar.id, amount: 25, method: 'cash', actor: 'test' });
    await c.run("UPDATE orders SET fulfillment_status='pending_approval',status='pending_approval' WHERE id=?", [order.id]);
    await assert.rejects(sales.rejectOrder(c, order.id, 'test'), { code: 'VALIDATION', message: /refund/ });
    assert.equal((await c.get('SELECT fulfillment_status FROM orders WHERE id=?', [order.id])).fulfillment_status, 'pending_approval');
    assert.deepEqual(await c.get('SELECT paid,status FROM debts WHERE id=?', [ar.id]), { paid: 25, status: 'open' });
  }));

test('a prior reversal leg cannot count as a new refund while the order still has a balance', () =>
  withOrder(async (c, order, ar) => {
    await finance.recordPayment(c, { debt_id: ar.id, amount: 100, method: 'cash', actor: 'test' });
    await c.run(`INSERT INTO payments(order_id,debt_id,amount,method,actor,note,idempotency_key)
      VALUES(?,?,-50,'cash','test',?,?)`, [order.id, ar.id, 'REFUND_LEDGER_ONLY '+order.code, 'refund-ledger-'+order.id+'-'+ar.id]);
    await c.run("UPDATE debts SET paid=50,status='open' WHERE id=?", [ar.id]);
    await c.run("UPDATE orders SET payment_status='partial' WHERE id=?", [order.id]);
    await assert.rejects(c.savepoint(sp => sales.refundOrder(sp, order.id, 'test')), { code: 'CONFLICT', message: /Bút toán/ });
    assert.equal((await c.get('SELECT payment_status FROM orders WHERE id=?', [order.id])).payment_status, 'partial');
    assert.equal((await c.get('SELECT COUNT(*) AS n FROM refund_settlement_evidence WHERE order_id=?', [order.id])).n, 0);
  }));
