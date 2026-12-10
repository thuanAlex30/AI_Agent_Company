// l11-receive-po-items.test.js — [L11] receivePO phai kiem tra items.
//
// Truoc fix: receivePO voi items rong => PO thanh 'received' ma khong nhap kho,
// van tao payable => ton kho va cong no lech nhau. qty = 0 / am cung lot qua
// Math.abs.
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

test('l11a: items rong => VALIDATION, PO giu nguyen trang thai', async () => {
  const sup = await get("SELECT * FROM suppliers WHERE code='NCC01'");
  const po = await supplyService.createPO(null, { code: `POL11A-${S}`, supplier_id: sup.id, amount: 1000000, created_by: 'test' });
  await run("UPDATE purchase_orders SET status='approved' WHERE id=?", [po.id]);
  await assert.rejects(
    () => supplyService.receivePO(null, po.id, { items: [], actor: 'test' }),
    (e) => e.status === 400 && /items/i.test(e.message)
  );
  const still = await get('SELECT * FROM purchase_orders WHERE id=?', [po.id]);
  assert.equal(still.status, 'approved', 'PO khong duoc doi trang thai khi items rong');
  const pay = await query("SELECT * FROM debts WHERE type='payable' AND note LIKE ?", [`%payable-po-${po.id}%`]);
  assert.equal(pay.length, 0, 'khong duoc tao cong no khi khong nhap kho');
});

test('l11b: qty <= 0 => VALIDATION', async () => {
  const sup = await get("SELECT * FROM suppliers WHERE code='NCC01'");
  const po = await supplyService.createPO(null, { code: `POL11B-${S}`, supplier_id: sup.id, amount: 1000000, created_by: 'test' });
  await run("UPDATE purchase_orders SET status='approved' WHERE id=?", [po.id]);
  await assert.rejects(
    () => supplyService.receivePO(null, po.id, { items: [{ sku: 'CF-SUA-01', qty: 0 }], actor: 'test' }),
    (e) => e.status === 400 && /qty/i.test(e.message)
  );
  await assert.rejects(
    () => supplyService.receivePO(null, po.id, { items: [{ sku: 'CF-SUA-01', qty: -5 }], actor: 'test' }),
    (e) => e.status === 400 && /qty/i.test(e.message)
  );
});
