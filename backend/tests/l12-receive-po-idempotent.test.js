// l12-receive-po-idempotent.test.js — [L12] nhan PO khong tao 2 cong no.
//
// Truoc fix: createPayable khong nhan idempotency_key => nhan PO 2 lan (vd retry
// sau loi mang, hoac goi lai sau khi rollback mot phan) sinh 2 cong no phai tra.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run, query } = require('../src/common/db');
const supplyService = require('../src/modules/supply/service');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();

test.before(async () => {
  await ensureStockAll(['CF-SUA-01'], 800);
});

test('l12: receivePO voi idempotency_key => 1 cong no duy nhat', async () => {
  const sup = await get("SELECT * FROM suppliers WHERE code='NCC01'");
  const code = `POL12-${S}`;
  const po = await supplyService.createPO(null, { code, supplier_id: sup.id, amount: 2000000, created_by: 'test' });
  await run("UPDATE purchase_orders SET status='approved' WHERE id=?", [po.id]);
  await supplyService.receivePO(null, po.id, { items: [{ sku: 'CF-SUA-01', qty: 2 }], actor: 'test', idempotency_key: `PO-${code}` });
  const pays = await query("SELECT * FROM debts WHERE type='payable' AND note LIKE ?", [`%payable-po-${po.id}%`]);
  assert.equal(pays.length, 1, 'chi 1 cong no phai tra sau khi nhan PO');
  assert.equal(Number(pays[0].amount), 2000000);
});

test('itemized PO serializes competing receipts, replays partial after completion and posts one payable', async () => {
  const code = `PO-PART-${S}`;
  const sku = 'CF-SUA-01';
  const order = { code, amount: 2000000, items: [{ sku, qty: 3 }], idempotency_key: code };
  const po = await supplyService.createPO(null, order);
  await assert.rejects(supplyService.createPO(null, { ...order, items: [{ sku, qty: 4 }] }), { code: 'CONFLICT' });
  await run("UPDATE purchase_orders SET status='approved' WHERE id=?", [po.id]);
  const receive = (key, qty, actor_id = null) => supplyService.receivePO(null, po.id, {
    items: [{ sku, qty }], actor_id, idempotency_key: key,
  });
  await assert.rejects(receive(null, 1), { code:'VALIDATION' });
  const keys = [code + '-a', code + '-b'];
  const results = await Promise.allSettled(keys.map(key => receive(key, 2)));
  const index = results.findIndex(r => r.status === 'fulfilled');
  assert.notEqual(index, -1);
  assert.equal(results[1 - index].reason.code, 'CONFLICT');
  const partial = results[index].value;
  assert.equal(partial.partial, true);
  const payable = () => query('SELECT amount FROM debts WHERE payable_key=?', [`payable-po-${po.id}`]);
  assert.equal((await payable()).length, 0);
  assert.equal((await receive(code + '-end', 1)).status, 'received');
  assert.deepEqual(await receive(keys[index], 2), { ...partial, deduped:true });
  await assert.rejects(receive(keys[index], 1), { code:'CONFLICT' });
  await assert.rejects(receive(keys[index], 2, 7), { code:'CONFLICT' });
  await assert.rejects(receive(code + '-extra', 1), { code:'CONFLICT' });
  assert.deepEqual(await payable(), [{ amount: order.amount }]);
  const moves = await query(`SELECT m.qty FROM purchase_receipts r JOIN purchase_receipt_items x ON x.receipt_id=r.id
    JOIN stock_moves m ON m.id=x.stock_move_id WHERE r.purchase_order_id=? ORDER BY m.id`, [po.id]);
  assert.deepEqual(moves.map(m => m.qty), [2,1]);
});
