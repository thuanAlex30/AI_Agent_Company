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
