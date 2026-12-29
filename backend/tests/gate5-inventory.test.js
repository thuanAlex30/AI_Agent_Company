// gate5-inventory.test.js — PHASE 5 (GATE 5): A3, A4, A5, A6, A7.
//
//   g5-1 (A3): huy don combo hoan dung SKU THANH PHAN (khong hoan SKU cha).
//   g5-2 (A3): hoan don sau khi da giao 1 phan -> khong hoan 2 lan (theo ledger).
//   g5-3 (A5): 2 dong trung SKU + idempotency key => tru dung tong.
//   g5-4 (A6): adjust am khong duoc day ton kho xuong am.
//   g5-5 (A7): receivePO goi lap => khong nhan doi ton kho / cong no.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run } = require('../src/common/db');
const supplyService = require('../src/modules/supply/service');
const salesService = require('../src/modules/sales/service');
const { ensureStock, ensureStockAll, stockOf } = require('./helpers/stock');

const S = Date.now();

test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 500);
});

async function cust() { return get("SELECT * FROM customers WHERE code='KH001'"); }

test('V29 reversal validates the source and concurrent retries credit stock once', async () => {
  const sku = 'CF-SUA-01';
  const code = 'REV29-' + S;
  const { id } = await salesService.createOrder(null, { code, customer_id: (await cust()).id,
    items: [{ sku, qty: 2 }], created_by: 'test' });
  const m = await get("SELECT * FROM stock_moves WHERE order_id=? AND type='out'", [id]);
  const input = { sku, type: 'in', qty: 2, ref_code: 'REV-' + code, order_id: id, reversal_of: m.id };
  await assert.rejects(supplyService.moveStock(null, { ...input, qty: 3 }), { code: 'CONFLICT' });
  const results = await Promise.all([1,2].map(() => supplyService.reverseStockForOrder(null, { order_id: id, code })));
  assert.equal(results[0].reversed + results[1].reversed, 1);
  await assert.rejects(supplyService.moveStock(null, { ...input, sku: 'BANH-01' }), { code: 'CONFLICT' });
  assert.equal(Number((await get('SELECT SUM(qty) AS total FROM stock_moves WHERE order_id=?', [id])).total), 0);
});

test('parallel PO creation and receipts are bound to a single request', async () => {
  const input = {code:'PO26-'+S, amount:123400, idempotency_key:'PO26-create-'+S};
  const [a,b] = await Promise.all([1,2].map(() => supplyService.createPO(null,input)));
  assert.equal(a.id,b.id);
  assert.equal([a,b].filter(r => r.deduped).length,1);
  await assert.rejects(supplyService.createPO(null,{...input,amount:1}),{code:'CONFLICT'});
  await run("UPDATE purchase_orders SET status='approved' WHERE id=?", [a.id]);
  const receive = qty => supplyService.receivePO(null,a.id,{actor:'test',idempotency_key:'PO26-rec-'+S,
    items:qty.map(n => ({sku:'BANH-01',qty:n}))});
  const receipts = await Promise.all([receive([1,2]),receive([3])]);
  assert.equal(receipts.filter(r => r.deduped).length,1);
  await assert.rejects(receive([4]),{code:'CONFLICT'});
  assert.equal((await get('SELECT COUNT(*) AS n FROM debts WHERE payable_key=?',['payable-po-'+a.id])).n,1);
  assert.equal((await get('SELECT SUM(qty) AS n FROM stock_moves WHERE ref_code=?',[input.code])).n,3);
});

test('concurrent adjustments have one movement, a changed payload conflicts', async () => {
  const move = { sku: 'BANH-01', type: 'adjust', qty: 1, ref_code: 'count', idempotency_key: 'adjust-' + S };
  const [a, b] = await Promise.all([supplyService.moveStock(null, move), supplyService.moveStock(null, move)]);
  assert.equal(a.id, b.id);
  assert.equal([a,b].filter(x => x.deduped).length, 1);
  await assert.rejects(supplyService.moveStock(null, { ...move, qty: 2 }), { code: 'CONFLICT' });
  assert.equal((await get('SELECT SUM(qty) AS n FROM stock_moves WHERE idempotency_key=?', [move.idempotency_key])).n, 1);
});
async function adminId() { return (await get("SELECT * FROM users WHERE username='admin'")).id; }

test('g5-1: huy don combo hoan dung SKU thanh phan (A3)', async () => {
  const c = await cust();
  const uid = await adminId();
  // Combo gom nhieu thanh phan (COMBO-SANG).
  const comps = await require('../src/common/db').query('SELECT * FROM product_combos WHERE parent_sku=?', ['COMBO-SANG']);
  assert.ok(comps.length, 'phai co combo COMBO-SANG trong seed');
  for (const p of comps) await ensureStock(p.child_sku, 500);
  const before = {};
  for (const p of comps) before[p.child_sku] = await stockOf(p.child_sku);
  const parentBefore = await stockOf('COMBO-SANG');

  const o = await salesService.createOrder(null, {
    code: `G5-COMBO-${S}`, customer_id: c.id, items: [{ sku: 'COMBO-SANG', qty: 2 }],
    created_by: uid, actor: 'admin',
  });
  // Da xuat kho thanh phan
  for (const p of comps) {
    assert.equal(await stockOf(p.child_sku), before[p.child_sku] - Number(p.qty) * 2,
      'phai tru thanh phan ' + p.child_sku);
  }
  await salesService.cancelOrder(null, o.id, 'admin');
  // Hoan ve dung thanh phan, khong "ton ma" o SKU cha
  for (const p of comps) {
    assert.equal(await stockOf(p.child_sku), before[p.child_sku], 'phai hoan du thanh phan ' + p.child_sku);
  }
  assert.equal(await stockOf('COMBO-SANG'), parentBefore, 'SKU cha khong duoc tang (ton ma)');
});

test('g5-2: hoan kho theo ledger, khong hoan 2 lan (A3)', async () => {
  const c = await cust();
  const uid = await adminId();
  const o = await salesService.createOrder(null, {
    code: `G5-REV-${S}`, customer_id: c.id, items: [{ sku: 'BANH-01', qty: 3 }],
    created_by: uid, actor: 'admin',
  });
  const before = await stockOf('BANH-01');
  await supplyService.reverseStockForOrder(null, { order_id: o.id, code: `G5-REV-${S}`, actor: 'admin', actor_id: uid });
  const after1 = await stockOf('BANH-01');
  assert.equal(after1, before + 3);
  // Goi lan 2 => khong hoan them (move goc da bi dao).
  await supplyService.reverseStockForOrder(null, { order_id: o.id, code: `G5-REV-${S}`, actor: 'admin', actor_id: uid });
  assert.equal(await stockOf('BANH-01'), after1, 'khong duoc hoan 2 lan');
});

test('g5-3: dong trung SKU + idempotency key tru dung tong (A5)', async () => {
  const c = await cust();
  const uid = await adminId();
  await ensureStock('TRA-DAO-01', 500);
  const before = await stockOf('TRA-DAO-01');
  const o = await salesService.createOrder(null, {
    code: `G5-DUP-${S}`, customer_id: c.id,
    items: [{ sku: 'TRA-DAO-01', qty: 3 }, { sku: 'TRA-DAO-01', qty: 4 }],
    created_by: uid, actor: 'admin', idempotency_key: `g5dup-${S}`,
  });
  assert.equal(before - await stockOf('TRA-DAO-01'), 7, 'phai tru du 7 (3+4), khong phai 3');
});

test('g5-4: adjust am khong day ton kho xuong am (A6)', async () => {
  await ensureStock('BANH-01', 10);
  const on = await stockOf('BANH-01');
  await assert.rejects(
    () => supplyService.moveStock(null, { sku: 'BANH-01', type: 'adjust', qty: -(on + 1000), actor: 'test' }),
    (e) => e.status === 409 || /Kho khong du/.test(e.message)
  );
  assert.equal(await stockOf('BANH-01'), on, 'ton kho khong duoc am');
});

test('g5-5: receivePO goi lap khong nhan doi ton kho/cong no (A7)', async () => {
  const uid = await adminId();
  const code = `PO-G5-${S}`;
  const po = await supplyService.createPO(null, {
    code, supplier_id: null, amount: 2000000, created_by: uid, actor: 'admin',
  });
  await run("UPDATE purchase_orders SET status='approved' WHERE id=?", [po.id]);
  await ensureStock('CF-SUA-01', 500);
  const before = await stockOf('CF-SUA-01');
  const items = [{ sku: 'CF-SUA-01', qty: 10 }];
  // Lan dau: gui kem idempotency_key (nhu route POST /purchase-orders/:id/receive).
  const KEY = `g5-recv-${po.id}-${S}`;
  await supplyService.receivePO(null, po.id, { items, actor: 'admin', actor_id: uid, idempotency_key: KEY });
  const after1 = await stockOf('CF-SUA-01');
  assert.equal(after1, before + 10);

  // (a) Retry THAT (mang dut giua chung: client gui lai CUNG key) => dedupe.
  const retry = await supplyService.receivePO(null, po.id, {
    items, actor: 'admin', actor_id: uid, idempotency_key: KEY,
  });
  assert.equal(retry.deduped, true, 'retry cung key phai duoc dedupe');
  assert.equal(await stockOf('CF-SUA-01'), after1, 'ton kho khong duoc nhan doi khi retry cung key');

  // (b) Goi lan 2 KHONG co key => phai 409 (khong im lang "thanh cong").
  await assert.rejects(
    () => supplyService.receivePO(null, po.id, { items, actor: 'admin', actor_id: uid }),
    (e) => e.status === 409 || e.code === 'CONFLICT',
    'nhan lai PO da nhan (khong co key) phai 409'
  );
  assert.equal(await stockOf('CF-SUA-01'), after1, 'ton kho khong doi sau lan goi bi tu choi');
  const payables = await require('../src/common/db').query(
    "SELECT * FROM debts WHERE type='payable' AND note LIKE ?", [`%payable-po-${po.id}%`]
  );
  assert.equal(payables.length, 1, 'chi duoc 1 cong no phai tra cho PO');
  assert.equal(Number(payables[0].amount), 2000000);
});
