'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
require('./setup');
const db = require('../src/common/db');
const finance = require('../src/modules/finance/service');
const sales = require('../src/modules/sales/service');
const supply = require('../src/modules/supply/service');

async function fixture() {
  const sku = 'OM' + randomUUID().slice(0, 12);
  await db.run('INSERT INTO products(sku,name,price,cost,is_published) VALUES(?,?,10000,5000,true)', [sku, sku]);
  await supply.moveStock(null, { sku, type:'in', qty:1, ref_code:sku, actor:'test' });
  const customer = await db.run("INSERT INTO customers(code,name,type) VALUES(?,?,'retail')", [sku,sku]);
  return { sku, customer_id:customer.lastInsertRowid };
}

async function orderFixture() {
  const {sku,customer_id} = await fixture();
  const {id} = await sales.createOrder(null,{code:sku,customer_id,items:[{sku,qty:1}],actor:'test'});
  const debt = await db.get("SELECT id FROM debts WHERE order_id=? AND type='receivable'",[id]);
  const pay = amount => finance.recordPayment(null,{debt_id:debt.id,order_id:id,amount,method:'cash',actor:'test',idempotency_key:randomUUID()});
  return { sku, id, pay };
}

test('payment and cancellation serialize on the order without losing the payment or the stock', async () => {
  const { sku,id,pay } = await orderFixture();
  const results = await Promise.allSettled([sales.cancelOrder(null,id,'test'),pay(10000)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'VALIDATION');
  const cancelled = results[0].status === 'fulfilled';
  const order = await db.get('SELECT fulfillment_status,payment_status FROM orders WHERE id=?',[id]);
  assert.equal(order.fulfillment_status === 'cancelled',cancelled);
  assert.equal(order.payment_status === 'paid',!cancelled);
  assert.equal((await db.get('SELECT count(*)::int AS n FROM payments WHERE order_id=?',[id])).n,cancelled ? 0 : 1);
  assert.equal((await db.get('SELECT sum(qty)::int AS n FROM stock_moves WHERE product_sku=?',[sku])).n,cancelled ? 1 : 0);
});

test('an expense payment blocked by an approval change observes the committed rejection', async () => {
  const {id:user} = await db.get("SELECT id FROM users WHERE username='admin'");
  const {lastInsertRowid:id} = await db.run("INSERT INTO expenses(code,type,amount,paid,status,created_by) VALUES(?,'fee',300,0,'open',?)",[randomUUID(),user]);
  await db.run("INSERT INTO approvals(ref_type,ref_id,requester,level,status) VALUES('expense',?,?,'leader','approved')",[id,user]);
  const blocker = await db.getPool().connect();
  let payment;
  try {
    await blocker.query('BEGIN');
    await blocker.query("UPDATE approvals SET status='rejected' WHERE ref_type='expense' AND ref_id=$1",[id]);
    payment = Promise.allSettled([finance.recordPayment(null,{expense_id:id,amount:300,method:'cash',actor:'test',idempotency_key:randomUUID()})]);
    const until = Date.now()+3000;
    let blocked = false;
    while (!blocked && Date.now() < until) {
      const row = await blocker.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting');
      blocked = row.rows[0].waiting;
      if (!blocked) await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.ok(blocked,'payment must wait for the approval transaction');
    await blocker.query('COMMIT');
  } catch (error) {
    await blocker.query('ROLLBACK');
    throw error;
  } finally { blocker.release(); }
  const [outcome] = await payment;
  assert.equal(outcome.reason?.code,'APPROVAL_REQUIRED');
  assert.equal((await db.get('SELECT paid FROM expenses WHERE id=?',[id])).paid,0);
  assert.equal((await db.get('SELECT count(*)::int AS n FROM payments WHERE expense_id=?',[id])).n,0);
});

test('payment race preserves balance and recovers the committed result after a lost reply', async () => {
  const { customer_id } = await fixture();
  const debt = await finance.createReceivable(null, { customer_id, amount:10000, actor:'test' });
  const pay = (key,amount) => finance.recordPayment(null, {
    debt_id:debt.id, amount, method:'cash', actor:'test', idempotency_key:key,
  });
  const results = await Promise.allSettled([pay(randomUUID(),6000), pay(randomUUID(),6000)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'VALIDATION');
  const key = randomUUID();
  // Drop only the reply to a real successful COMMIT on this checked-out connection.
  const pool = db.getPool();
  pool.once('acquire', client => {
    const query = client.query;
    client.query = function (...args) {
      if (args[0] !== 'COMMIT') return query.apply(this,args);
      client.query = query;
      return query.apply(this,args).then(result => {
        if (result.command === 'COMMIT') throw new Error('reply lost');
        return result;
      });
    };
    pool.once('release', () => { client.query = query; });
  });
  await assert.rejects(pay(key,4000), {code:'COMMIT_UNKNOWN'});
  const saved = await db.get('SELECT id FROM payments WHERE idempotency_key=?',[key]);
  const retry = await pay(key,4000);
  assert.equal(retry.id, saved.id);
  assert.equal(retry.deduped, true);
  await assert.rejects(pay(key,3999), {code:'CONFLICT'});
  const total = await db.get('SELECT count(*)::int AS n, sum(amount)::int AS paid FROM payments WHERE debt_id=?',[debt.id]);
  assert.deepEqual(total, { n:2, paid:10000 });
  assert.equal((await db.get('SELECT paid FROM debts WHERE id=?',[debt.id])).paid,10000);
});

test('parallel refund requests reverse stock and ledger exactly once', async () => {
  const {sku,customer_id} = await fixture();
  const {id} = await sales.createOrder(null,{code:sku,customer_id,items:[{sku,qty:1}],actor:'test'});
  const debt = await db.get("SELECT id FROM debts WHERE order_id=? AND type='receivable'",[id]);
  await finance.recordPayment(null,{debt_id:debt.id,order_id:id,amount:10000,method:'cash',actor:'test',idempotency_key:randomUUID()});
  const refund = key => sales.refundOrder(null,id,'test',null,key);
  const key = randomUUID();
  const replies = await Promise.all([refund(key),refund(key)]);
  assert.equal(replies.filter(r=>r.deduped).length,1);
  await assert.rejects(refund(randomUUID()), {code:'VALIDATION'});
  const ledger = await db.get('SELECT count(*)::int AS n,sum(amount)::int AS net FROM payments WHERE order_id=?',[id]);
  assert.deepEqual(ledger,{n:2,net:0});
  assert.equal((await db.get('SELECT sum(qty)::int AS qty FROM stock_moves WHERE product_sku=?',[sku])).qty,1);
  assert.equal((await db.get('SELECT count(*)::int AS n FROM refund_settlement_evidence WHERE order_id=?',[id])).n,1);
});

test('two independent storefront attempts compete for the last unit over HTTP', async t => {
  const {sku} = await fixture();
  const items = [{sku,qty:1}];
  const quote = await require('../src/public/pricing-engine').quoteCart(null,{lines:items,deliveryType:'pickup'});
  const server = require('../src/server').listen(0,'127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await require('node:events').once(server,'listening');
  const hash = s => createHash('sha256').update(s).digest('hex');
  async function checkout(name) {
    const body = {name,email:name+'@example.invalid',items,pay_method:'cash',delivery_type:'pickup',
      expected_account:null,quote_id:quote.quote_id};
    const proof = randomBytes(32).toString('hex');
    const key = hash(proof + hash(JSON.stringify(body)));
    const r = await fetch('http://127.0.0.1:'+server.address().port+'/api/public/orders',{
      method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key},
      body:JSON.stringify({...body,proof}),
    });
    const result = await r.json();
    return {status:r.status,ok:result.ok,code:result.error?.code};
  }
  const responses = await Promise.all([checkout('Alpha'),checkout('Beta')]);
  assert.equal(responses.filter(r=>r.ok).length,1,JSON.stringify(responses));
  assert.ok(responses.some(r=>!r.ok && ['QUOTE_CHANGED','STOCK_SHORTAGE'].includes(r.code)),JSON.stringify(responses));
  assert.equal((await db.get('SELECT sum(qty)::int AS qty FROM stock_moves WHERE product_sku=?',[sku])).qty,0);
  assert.equal((await db.get('SELECT count(*)::int AS n FROM order_items WHERE product_sku=?',[sku])).n,1);
  assert.equal(Number((await db.get('SELECT cost FROM order_items WHERE product_sku=?',[sku])).cost),5000);
});
