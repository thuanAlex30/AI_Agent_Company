// A7 (P0) — receivePO gọi lại => nhân đôi tồn kho và công nợ.
// Audit Phụ lục A: PO 2tr, nhận 10 SKU, gọi 2 lần => stock +20, 2 payables tổng 4tr.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { get, run } = require('../../src/common/db');
const supplyService = require('../../src/modules/supply/service');
const { ensureStockAll } = require('../helpers/stock');

const S = Date.now();
async function stockOf(sku) {
  return Number((await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [sku]))?.s || 0);
}

test.before(async () => {
  await ensureStockAll(['CF-SUA-01'], 1000);
});

test('A7: receivePO lần 2 phải 409 + không đổi tồn/công nợ (hiện tại nhân đôi => ĐỎ)', async () => {
  const sup = await get("SELECT * FROM suppliers WHERE code='NCC01'");
  const po = await supplyService.createPO(null, { code: `POA7-${S}`, supplier_id: sup.id, amount: 2000000, created_by: null, actor: 'test-a7' });
  await run("INSERT INTO approvals(ref_type,ref_id,requester,level,status) VALUES('purchase_order',?,1,'manager','approved')", [po.id]);
  const before = await stockOf('CF-SUA-01');
  await supplyService.receivePO(null, po.id, { items: [{ sku: 'CF-SUA-01', qty: 10 }], actor: 'test-a7' });
  const mid = await stockOf('CF-SUA-01');
  assert.equal(mid, before + 10);
  await assert.rejects(
    () => supplyService.receivePO(null, po.id, { items: [{ sku: 'CF-SUA-01', qty: 10 }], actor: 'test-a7' }),
    (e) => e.status === 409 || /received|trạng thái|CONFLICT/i.test(e.message || ''),
    'receivePO lần 2 phải 409'
  );
  const after = await stockOf('CF-SUA-01');
  assert.equal(after, mid, `tồn không đổi sau lần 2 (giữa=${mid}, sau=${after})`);
  const payables = await get("SELECT COUNT(*) c, COALESCE(SUM(amount),0) s FROM debts WHERE type='payable' AND note LIKE ?", [`%POA7-${S}%`]);
  assert.equal(Number(payables.c), 1, `chỉ 1 payable (nhận ${payables.c})`);
  assert.equal(Number(payables.s), 2000000, `tổng payable = 2tr (nhận ${payables.s})`);
});
