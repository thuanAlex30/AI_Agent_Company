const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run } = require('../src/common/db');
const salesService = require('../src/modules/sales/service');
const financeService = require('../src/modules/finance/service');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();
let debtId, orderId;

// BUG (TEST-ISO-01): ton kho bi tieu het giua cac file test (cung DB) =>
// payment/order test fail "Kho khong du ..." tren PostgreSQL.
test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 500);
});

test('V27 statement imports distinguish duplicate from conflicting credits, reject corrupt CSV and scope reconciliation', async () => {
  const request = require('supertest')(require('../src/server'));
  const login = await request.post('/api/auth/login').send({ username:'ketoan', password:'User@123' }).expect(200);
  const auth = 'Bearer ' + login.body.data.token;
  const ref = 'V27' + S;
  const upload = body => request.post('/api/transactions/import-csv').set('Authorization',auth)
    .attach('file', Buffer.from(body), 'statement.csv');
  const csv = 'bank_ref,trans_date,amount,content\n';
  const credit = ref + ',2026-12-01,100,unknown\n';
  const result = await upload(csv + credit + credit + credit.replace(',100,',',101,')).expect(200);
  assert.equal(result.body.data.imported,1);
  assert.equal(result.body.data.duplicate,1);
  assert.equal(result.body.data.invalid,1);
  await upload(csv+'bad\0binary').expect(400);
  const { id } = await get('SELECT id FROM transactions WHERE bank_ref=?',[ref]);
  const page = await request.post('/api/reconcile/run').set('Authorization',auth)
    .send({afterId:id-1, limit:1}).expect(200);
  assert.equal(page.body.data.unresolved,1);
  assert.equal(page.body.data.matched,0);
});

test('pay1: Idempotency-Key chong double-click (bam dup khong dup payment)', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const o = await salesService.createOrder(null, {
    code: `DHP-${S}`, customer_id: cust.id, items: [{ sku: 'CF-SUA-01', qty: 1 }], created_by: 'test',
  });
  orderId = o.id;
  const debt = await get('SELECT * FROM debts WHERE order_id=?', [o.id]);
  debtId = debt.id;
  const k = `pay-${S}`;
  const r1 = await financeService.recordPayment(null, { debt_id: debtId, order_id: orderId, amount: 10000, method: 'cash', actor: 'test', idempotency_key: k });
  assert.ok(r1.id && !r1.deduped);
  const r2 = await financeService.recordPayment(null, { debt_id: debtId, order_id: orderId, amount: 10000, method: 'cash', actor: 'test', idempotency_key: k });
  assert.equal(r2.deduped, true);
  assert.equal(r2.id, r1.id);
  for (const change of [{ actor: 'other' }, { note: 'changed' }]) {
    await assert.rejects(financeService.recordPayment(null, { debt_id: debtId, amount: 10000,
      method: 'cash', actor: 'test', idempotency_key: k, ...change }), { code: 'CONFLICT' });
  }
  const c = await get('SELECT COUNT(*) c FROM payments WHERE debt_id=?', [debtId]);
  assert.equal(Number(c.c), 1);
  const d2 = await get('SELECT * FROM debts WHERE id=?', [debtId]);
  assert.equal(Number(d2.paid), 10000);
  const oo = await get('SELECT * FROM orders WHERE id=?', [orderId]);
  assert.equal(oo.status, 'partial');
});

test('orderBalance checks customer including NULL, billed, paid and remaining on the locked order', async () => {
  await require('../src/common/db').tx(async c => {
    const order = await c.lock('SELECT * FROM orders WHERE id=?', [orderId]);
    assert.deepEqual(await financeService.orderBalance(c, order),
      { billed: order.amount, paid: 10000, remaining: order.amount - 10000 });
    for (const customer_id of [null, order.customer_id + 1]) {
      await assert.rejects(financeService.orderBalance(c, { ...order, customer_id }), { code: 'CONFLICT' });
    }
  });
});

test('pay2: vuot remain bi chan', async () => {
  await assert.rejects(
    () => financeService.recordPayment(null, { debt_id: debtId, order_id: orderId, amount: 99999999, method: 'cash', actor: 'test' }),
    { code: 'VALIDATION', status: 400, message: /còn phải thu|remain/ }
  );
  assert.equal((await get('SELECT paid FROM debts WHERE id=?', [debtId])).paid, 10000);
  assert.equal((await get('SELECT COUNT(*) AS n FROM payments WHERE debt_id=?', [debtId])).n, 1);
});

test('bank matching distinguishes a partial receipt, an ambiguous reference and a replay', async () => {
  const db = require('../src/common/db');
  const customer = await get("SELECT id FROM customers WHERE code='KH001'");
  const { id: orderId } = await salesService.createOrder(null, {
    code: `DH-REC-${S}`, customer_id: customer.id, items: [{ sku:'CF-SUA-01', qty:1 }], created_by:'test',
  });
  const { id: debtId } = await get('SELECT id FROM debts WHERE order_id=?', [orderId]);
  await financeService.recordPayment(null, { debt_id:debtId, order_id:orderId, amount:10000, method:'cash', actor:'test', idempotency_key:`rec-${S}` });
  const rollback = new Error('rollback reconciliation fixture');
  await assert.rejects(db.tx(async c => {
    const { code } = await c.get('SELECT code FROM orders WHERE id=?', [orderId]);
    const refs = ['partial', 'ambiguous', 'prefix'].map(label => label + '-' + S);
    for (const [i, content] of [code, code + ' DH-100', code + '0'].entries()) {
      await c.run("INSERT INTO transactions(trans_date,amount,content,bank_ref,status) VALUES(CURRENT_DATE,100,?,?,'unmatched')", [content, refs[i]]);
    }
    const start = await c.get('SELECT MIN(id)-1 AS cursor FROM transactions WHERE bank_ref=ANY(?::text[])',[refs]);
    const first = await financeService.runReconciliation(c,{afterId:start.cursor,limit:1});
    assert.equal(first.partial,true);
    assert.equal(first.matched,1);
    const tail = await financeService.runReconciliation(c,{afterId:first.next,limit:2});
    assert.equal(tail.complete,true);
    assert.equal(tail.next,null);
    const result = { details:first.details, unmatched:tail.unmatched };
    assert.equal(result.details.find(d => d.bank_ref === refs[0])?.payment_status, 'partial');
    for (const ref of refs.slice(1)) assert.ok(result.unmatched.some(t => t.bank_ref === ref));
    await financeService.runReconciliation(c);
    assert.equal((await c.get('SELECT paid FROM debts WHERE id=?', [debtId])).paid, 10100);
    assert.equal((await c.get('SELECT COUNT(*) AS n FROM bank_payment_allocations WHERE bank_ref=?', [refs[0]])).n, 1);
    throw rollback;
  }), e => e === rollback);
  assert.equal((await db.get('SELECT paid FROM debts WHERE id=?', [debtId])).paid, 10000);
});

test('a payable with no matching ledger balance cannot accept another payment', async () => {
  const db = require('../src/common/db');
  const rollback = new Error('rollback inconsistent fixture');
  await assert.rejects(db.tx(async c => {
    const debt = await c.get("INSERT INTO debts(type,amount,paid,status) VALUES('payable',100,5,'open') RETURNING id");
    await assert.rejects(financeService.recordPayment(c, {
      debt_id: debt.id, amount: 10, method: 'cash', actor: 'test', idempotency_key: 'imbalanced-' + debt.id,
    }), { code: 'CONFLICT' });
    assert.equal((await c.get('SELECT COUNT(*) AS n FROM payments WHERE debt_id=?', [debt.id])).n, 0);
    throw rollback;
  }), err => err === rollback);
});

test('pay3: expense chua duyet -> APPROVAL_REQUIRED; duyet roi ghi payment', async () => {
  const code = `CPK-${S}`;
  // BUG (PG-DB-04): `created_by` la cot BIGINT (ID nguoi). Literal 'test'
  // trong SQL raw => SQLite ghi tam chuoi (du lieu sai, im lang), PG nem loi
  // "invalid input syntax for type bigint". => dung ID nguoi that.
  const admin = await get("SELECT id FROM users WHERE username='admin'");
  await run('INSERT INTO expenses(code,type,amount,paid,status,created_by) VALUES(?,\'fee\',500000,0,\'open\',?)', [code, admin.id]);
  const e = await get('SELECT * FROM expenses WHERE code=?', [code]);
  await assert.rejects(
    () => financeService.recordPayment(null, { expense_id: e.id, amount: 200000, method: 'cash', actor: 'test' }),
    (err) => err.code === 'APPROVAL_REQUIRED'
  );
  await run("INSERT INTO approvals(ref_type,ref_id,requester,level,status) VALUES('expense',?,?,'leader','approved')", [e.id, admin.id]);
  const r = await financeService.recordPayment(null, { expense_id: e.id, amount: 200000, method: 'cash', actor: 'test' });
  assert.ok(r.id);
  const e2 = await get('SELECT * FROM expenses WHERE id=?', [e.id]);
  assert.equal(Number(e2.paid), 200000);
});

test('pay4: debt A + order B bi tu choi (order_id khong khop cong no)', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const oA = await salesService.createOrder(null, { code: `DHA-${S}`, customer_id: cust.id, items: [{ sku: 'BANH-01', qty: 1 }], created_by: 'test' });
  const oB = await salesService.createOrder(null, { code: `DHB-${S}`, customer_id: cust.id, items: [{ sku: 'BANH-01', qty: 1 }], created_by: 'test' });
  const debtA = await get('SELECT * FROM debts WHERE order_id=?', [oA.id]);
  const before = await get('SELECT paid FROM debts WHERE id=?', [debtA.id]);
  await assert.rejects(
    () => financeService.recordPayment(null, { debt_id: debtA.id, order_id: oB.id, amount: 5000, method: 'cash', actor: 'test' }),
    (err) => err.code === 'VALIDATION'
  );
  const after = await get('SELECT paid FROM debts WHERE id=?', [debtA.id]);
  assert.equal(Number(after.paid), Number(before.paid), 'khong duoc thay doi cong no khi bi tu choi');
  const n = await get('SELECT COUNT(*) c FROM payments WHERE debt_id=?', [debtA.id]);
  assert.equal(Number(n.c), 0);
});

test('pay5: debt khong thuoc don nao + order_id => bi tu choi', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const o = await salesService.createOrder(null, { code: `DHC-${S}`, customer_id: cust.id, items: [{ sku: 'BANH-01', qty: 1 }], created_by: 'test' });
  // Cong no PHAI TRA khong gan don (nha cung cap).
  await run("INSERT INTO debts(type,amount,paid,status) VALUES('payable',100000,0,'open')");
  const d = await get("SELECT * FROM debts WHERE type='payable' AND paid=0 AND amount=100000 ORDER BY id DESC LIMIT 1");
  await assert.rejects(
    () => financeService.recordPayment(null, { debt_id: d.id, order_id: o.id, amount: 1000, method: 'cash', actor: 'test' }),
    (err) => err.code === 'VALIDATION'
  );
});

test('pay6: thanh toan payable KHONG lam don ban hang chuyen paid', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const o = await salesService.createOrder(null, { code: `DHD-${S}`, customer_id: cust.id, items: [{ sku: 'BANH-01', qty: 1 }], created_by: 'test' });
  const payOrder = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  const payBefore = String(payOrder.payment_status || 'unpaid');
  // payable gan nham vao order cua khach: khong duoc day payment_status.
  await run("INSERT INTO debts(customer_id,order_id,type,amount,paid,status) VALUES(?,?,'payable',50000,0,'open')", [cust.id, o.id]);
  const d = await get("SELECT * FROM debts WHERE order_id=? AND type='payable' ORDER BY id DESC LIMIT 1", [o.id]);
  const r = await financeService.recordPayment(null, { debt_id: d.id, amount: 20000, method: 'cash', actor: 'test' });
  assert.ok(r.id);
  const after = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(String(after.payment_status || 'unpaid'), payBefore, 'payable khong duoc doi payment_status cua don');
});

test('pay7: cung Idempotency-Key nhung khac payload => CONFLICT', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const o = await salesService.createOrder(null, { code: `DHE-${S}`, customer_id: cust.id, items: [{ sku: 'BANH-01', qty: 1 }], created_by: 'test' });
  const d = await get('SELECT * FROM debts WHERE order_id=?', [o.id]);
  const k = `idem-conflict-${S}`;
  const r1 = await financeService.recordPayment(null, { debt_id: d.id, amount: 1000, method: 'cash', actor: 'test', idempotency_key: k });
  assert.ok(r1.id);
  await assert.rejects(
    () => financeService.recordPayment(null, { debt_id: d.id, amount: 2000, method: 'cash', actor: 'test', idempotency_key: k }),
    (err) => err.code === 'CONFLICT'
  );
  const n = await get('SELECT COUNT(*) c FROM payments WHERE idempotency_key=?', [k]);
  assert.equal(Number(n.c), 1);
  const dd = await get('SELECT paid FROM debts WHERE id=?', [d.id]);
  assert.equal(Number(dd.paid), 1000, 'khong duoc thay doi cong no khi CONFLICT');
});
