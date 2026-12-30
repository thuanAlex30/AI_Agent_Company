// l4-refund-shipment.test.js — [L4] hoan tien chi khi hang con o cua hang.
//
// Truoc fix: refundOrder luon reverseStockForOrder => hang dang giao/da giao van
// bi "nhap lai kho" a dua vao so lieu, va van don van o trang thai cu.
// Sau fix: van don shipping/done => VALIDATION (di luong tra hang); van don
// pending/failed => huy van don truoc khi hoan tien + hoan kho.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run, query } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');
const salesService = require('../src/modules/sales/service');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();

async function mkCustomer(suffix) {
  const code = `KHL4-${suffix}-${S}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0')]);
  return get('SELECT * FROM customers WHERE code=?', [code]);
}

async function paidOrder(suffix, sku) {
  const c = await mkCustomer(suffix);
  const o = await salesService.createOrder(null, { code: `L4${suffix}-${S}`, customer_id: c.id, items: [{ sku, qty: 1 }], actor: 'test' });
  const order = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [order.id]);
  await financeService.recordPayment(null, { debt_id: debt.id, order_id: order.id, amount: Number(order.amount), method: 'cash', actor: 'test' });
  return order;
}

test.before(async () => {
  await ensureStockAll(['BANH-01', 'TRA-DAO-01', 'CF-SUA-01'], 800);
});

test('l4a: van don shipping => VALIDATION ro rang, KHONG nhap lai kho tu dong', async () => {
  const order = await paidOrder('A', 'BANH-01');
  const ship = await get('SELECT * FROM shipments WHERE order_id=?', [order.id]);
  assert.ok(ship, 'don da release phai co van don');
  await run("UPDATE shipments SET status='shipping' WHERE id=?", [ship.id]);

  const stockBefore = Number((await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', ['BANH-01'])).s);
  await assert.rejects(
    () => salesService.refundOrder(null, order.id, 'test', null),
    (e) => e.status === 400 && /tra hang|van don|giao/i.test(e.message)
  );
  const stockAfter = Number((await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', ['BANH-01'])).s);
  assert.equal(stockAfter, stockBefore, 'khong duoc nhap lai kho khi hang dang giao');
  const same = await get('SELECT * FROM orders WHERE id=?', [order.id]);
  assert.notEqual(same.payment_status, 'refunded', 'don khong duoc doi trang thai khi refund bi tu choi');
});

test('l4b: van don done => cung bi tu choi (hang da den khach)', async () => {
  const order = await paidOrder('B', 'CF-SUA-01');
  const ship = await get('SELECT * FROM shipments WHERE order_id=?', [order.id]);
  await run("UPDATE shipments SET status='done' WHERE id=?", [ship.id]);
  await assert.rejects(
    () => salesService.refundOrder(null, order.id, 'test', null),
    (e) => e.status === 400 && /tra hang/i.test(e.message)
  );
});

test('l4c: van don pending => huy van don va hoan kho binh thuong', async () => {
  const order = await paidOrder('C', 'TRA-DAO-01');
  const results = await Promise.all([1, 2].map(() => salesService.refundOrder(null, order.id, 'test', null)));
  assert.equal(results.filter(r => r.deduped).length, 1);
  assert.equal(results[0].payment_status, 'refunded');
  assert.equal(results[1].payment_status, 'refunded');
  await assert.rejects(salesService.refundOrder(null, order.id, 'other', null), { code: 'CONFLICT' });
  assert.equal((await get('SELECT COUNT(*) AS n FROM refund_settlement_evidence WHERE order_id=?', [order.id])).n, 1);
  assert.equal((await get('SELECT COUNT(*) AS n FROM payments WHERE order_id=? AND amount<0', [order.id])).n, 1);
  const after = await get('SELECT * FROM orders WHERE id=?', [order.id]);
  assert.equal(after.payment_status, 'refunded');
  const ships = await query('SELECT * FROM shipments WHERE order_id=?', [order.id]);
  assert.ok(ships.every((s) => s.status === 'cancelled'), 'van don pending phai bi huy');
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [order.id]);
  assert.equal(Number(debt.paid), 0, 'da hoan tien => cong no ve 0');
});
