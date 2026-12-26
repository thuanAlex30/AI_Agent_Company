const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run } = require('../src/common/db');
const salesService = require('../src/modules/sales/service');
const financeService = require('../src/modules/finance/service');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();
async function stockOf(sku) {
  const r = await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [sku]);
  return Number(r.s);
}

// BUG (TEST-ISO-01): ton kho seed chi co 25 (BANH-01) / 50 (CF-SUA-01) va
// cac test file khac cung tieu ton tren CUNG DB test => het hang =>
// o2c5 fail "Kho khong du BANH-01 (ton 0)" (chi FAIL tren PostgreSQL).
// FIX: dam bao ton kho TRUOC MOI test trong file.
test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 500);
});

test('o2c1: createOrder tru kho + sinh receivable + shipment', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  assert.ok(cust, 'seed KH001 phai ton tai');
  const before = await stockOf('CF-SUA-01');
  const out = await salesService.createOrder(null, {
    code: `DHT-${S}`, customer_id: cust.id, items: [{ sku: 'CF-SUA-01', qty: 2 }],
    created_by: 'test', idempotency_key: `idem-${S}`,
  });
  assert.equal(out.amount, 70000);
  assert.equal(out.status, 'pending');
  assert.equal(await stockOf('CF-SUA-01'), before - 2);
  const debt = await get('SELECT * FROM debts WHERE order_id=?', [out.id]);
  assert.ok(debt && Number(debt.amount) === 70000 && debt.type === 'receivable');
  const ship = await get('SELECT * FROM shipments WHERE order_id=?', [out.id]);
  assert.equal(ship.status, 'pending');
});

test('o2c2: identical order retries dedupe, changed intent conflicts without creating another order', async () => {
  const n0 = (await get("SELECT COUNT(*) c FROM orders WHERE code LIKE 'DHT-%'")).c;
  const original = await get('SELECT * FROM orders WHERE code=?', [`DHT-${S}`]);
  const input = {
    code: original.code, customer_id: original.customer_id, items: [{ sku: 'CF-SUA-01', qty: 2 }],
    created_by: 'test', idempotency_key: `idem-${S}`,
  };
  const dup = await salesService.createOrder(null, input);
  assert.equal(dup.deduped, true);
  assert.equal(dup.id, original.id);
  // The old test accepted a changed code and quantity as a successful retry.
  // Neither edit may silently return the order from the previous submission.
  await assert.rejects(salesService.createOrder(null, { ...input, code: `DHT-${S}-KHAC` }), { code: 'CONFLICT', status: 409 });
  await assert.rejects(salesService.createOrder(null, { ...input, items: [{ sku: 'CF-SUA-01', qty: 1 }] }), { code: 'CONFLICT', status: 409 });
  const n1 = (await get("SELECT COUNT(*) c FROM orders WHERE code LIKE 'DHT-%'")).c;
  assert.equal(n0, n1);
});

test('o2c3: thanh toan du -> paid; cancel sau paid bi chan', async () => {
  const o = await get('SELECT * FROM orders WHERE code=?', [`DHT-${S}`]);
  const debt = await get('SELECT * FROM debts WHERE order_id=?', [o.id]);
  await financeService.recordPayment(null, { debt_id: debt.id, order_id: o.id, amount: 70000, method: 'cash', actor: 'test' });
  const o2 = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  // PHASE 4: truc thanh toan la nguon su that (status chi la dan xuat).
  assert.equal(o2.payment_status, 'paid');
  await assert.rejects(() => salesService.cancelOrder(null, o.id, 'test'), /refund/);
});

test('o2c4: refund hoan kho + payments am + debt cancelled', async () => {
  const o = await get('SELECT * FROM orders WHERE code=?', [`DHT-${S}`]);
  const before = await stockOf('CF-SUA-01');
  const out = await salesService.refundOrder(null, o.id, 'test');
  assert.equal(out.status, 'refunded');
  assert.equal(await stockOf('CF-SUA-01'), before + 2);
  const neg = await get('SELECT * FROM payments WHERE order_id=? AND amount<0', [o.id]);
  assert.ok(neg, 'phai co payment am hoan tien');
  const debt = await get('SELECT * FROM debts WHERE order_id=?', [o.id]);
  assert.equal(debt.status, 'cancelled');
  assert.equal(Number(debt.paid), 0);
});

test('o2c5: cancel don chua payment -> cancelled + hoan kho + debt cancelled', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const before = await stockOf('BANH-01');
  const out = await salesService.createOrder(null, {
    code: `DHT-C-${S}`, customer_id: cust.id, items: [{ sku: 'BANH-01', qty: 1 }], created_by: 'test',
  });
  const r = await salesService.cancelOrder(null, out.id, 'test');
  assert.equal(r.status, 'cancelled');
  assert.equal(await stockOf('BANH-01'), before);
  const debt = await get('SELECT * FROM debts WHERE order_id=?', [out.id]);
  assert.equal(debt.status, 'cancelled');
});
