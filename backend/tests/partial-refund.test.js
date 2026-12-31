'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
require('./setup');
const db = require('../src/common/db');
const finance = require('../src/modules/finance/service');
const sales = require('../src/modules/sales/service');
const supply = require('../src/modules/supply/service');

async function fixture() {
  const sku = 'PR' + randomUUID().slice(0,12);
  await db.run('INSERT INTO products(sku,name,price,cost) VALUES(?,?,10000,5000)', [sku,sku]);
  await supply.moveStock(null, { sku, type:'in', qty:1, ref_code:sku, actor:'test' });
  const customer = await db.run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [sku,sku]);
  const { id } = await sales.createOrder(null, { code:sku, customer_id:customer.lastInsertRowid, items:[{sku,qty:1}], actor:'test' });
  const debt = await db.get("SELECT id FROM debts WHERE order_id=? AND type='receivable'", [id]);
  await finance.recordPayment(null, { debt_id:debt.id, amount:10000, method:'cash', actor:'test' });
  const refund = (amount, key = randomUUID(), actor = 'test') => sales.refundOrder(null, id, actor, null, key, amount);
  const stock = async () => (await db.get('SELECT sum(qty)::int AS qty FROM stock_moves WHERE product_sku=?', [sku])).qty;
  const shipment = async () => (await db.get('SELECT status FROM shipments WHERE order_id=?', [id])).status;
  const balance = () => db.get('SELECT paid,status FROM debts WHERE id=?', [debt.id]);
  return { id, refund, stock, shipment, balance };
}

test('public lookup suppresses payment instructions while a partial reversal is ledger-only', async () => {
  const {id,refund} = await fixture();
  await refund(2500);
  const order = await db.get('SELECT * FROM orders WHERE id=?',[id]);
  const result = await require('../src/public/order-balance').orderBalance(order);
  assert.equal(result.paid,7500);
  assert.equal(result.refund_queued,2500);
  assert.equal(result.remain,0);
  assert.match(result.remain_reason,/không chuyển thêm/);
});

test('partial refund replays once, preserves fulfillment and only closes on the last refund', async () => {
  const { id, refund, stock, shipment, balance } = await fixture();
  const key = randomUUID();
  const replies = await Promise.all([refund(2500,key), refund('2500',key)]);
  assert.equal(replies.filter(r => r.deduped).length,1);
  for (const r of replies) {
    assert.equal(r.payment_status,'partial');
    assert.equal(r.refund_amount,2500);
    assert.equal(r.paid_remaining,7500);
    assert.equal(r.settlement_evidence,'ledger_only');
  }
  await assert.rejects(refund(2600,key), { code:'CONFLICT' });
  await assert.rejects(refund(undefined,key), { code:'CONFLICT' });
  await assert.rejects(refund(2500,key,'other'), { code:'CONFLICT' });
  assert.deepEqual(await balance(), { paid:7500, status:'open' });
  assert.equal(await shipment(),'pending');
  assert.equal(await stock(),0);
  const audit = await db.get("SELECT new_json FROM audit_log WHERE table_name='orders' AND record_id=? ORDER BY id DESC LIMIT 1", [id]);
  assert.equal(JSON.parse(audit.new_json).refund_amount,2500);
  const competing = await Promise.allSettled([refund(5000),refund(5000)]);
  assert.equal(competing.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(competing.find(r => r.status === 'rejected').reason.code,'VALIDATION');
  assert.deepEqual(await balance(), { paid:2500, status:'open' });
  assert.equal((await refund(2500)).payment_status,'refunded');
  assert.equal((await refund(2500,key)).paid_remaining,7500);
  assert.deepEqual(await balance(), { paid:0, status:'cancelled' });
  assert.equal(await shipment(),'cancelled');
  assert.equal(await stock(),1);
  const ledger = await db.get('SELECT sum(amount)::int AS net, count(*)::int AS n FROM payments WHERE order_id=?', [id]);
  assert.deepEqual(ledger, { net:0, n:4 });
  const evidence = await db.query('SELECT amount,evidence_type,verified FROM refund_settlement_evidence WHERE order_id=? ORDER BY id', [id]);
  assert.deepEqual(evidence, [2500,5000,2500].map(amount => ({ amount, evidence_type:'ledger_only', verified:false })));
});

test('partial refund rejects invalid requests and shipments requiring a return without posting any reversal', async () => {
  const { id, refund, balance, stock } = await fixture();
  for (const amount of [0,-1,1.5,'1e2',true,null,[],10001,Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(refund(amount), { code:'VALIDATION' });
  for (const key of [null,' ','a'.repeat(129),15])
    await assert.rejects(refund(100,key), { code:'VALIDATION' });
  for (const status of ['shipping','done']) {
    await db.run('UPDATE shipments SET status=? WHERE order_id=?', [status,id]);
    await assert.rejects(refund(100), { code:'VALIDATION', message:/tra hang/ });
  }
  assert.deepEqual(await balance(), { paid:10000, status:'done' });
  assert.equal(await stock(),0);
  assert.equal((await db.get('SELECT count(*) AS n FROM refund_settlement_evidence WHERE order_id=?', [id])).n,0);
});
