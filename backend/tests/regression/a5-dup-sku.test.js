// A5 (P0) — Dòng trùng SKU + idempotency key => trừ kho thiếu.
// Audit Phụ lục A: đặt 3+4=7 cùng SKU với idempotency_key => stock deducted = 3.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { get } = require('../../src/common/db');
const salesService = require('../../src/modules/sales/service');
const { ensureStockAll } = require('../helpers/stock');

const S = Date.now();
async function stockOf(sku) {
  return Number((await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [sku]))?.s || 0);
}

test.before(async () => {
  await ensureStockAll(['CF-SUA-01'], 1000);
});

test('A5: 2 dòng cùng SKU (3+4) phải trừ đúng 7 (hiện tại 3 => ĐỎ)', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const before = await stockOf('CF-SUA-01');
  const out = await salesService.createOrder(null, {
    code: `DHA5-${S}`, customer_id: cust.id,
    items: [{ sku: 'CF-SUA-01', qty: 3 }, { sku: 'CF-SUA-01', qty: 4 }],
    created_by: null, actor: 'test-a5', idempotency_key: `a5-${S}`,
  });
  const after = await stockOf('CF-SUA-01');
  assert.equal(before - after, 7, `phải trừ 7 (trước=${before}, sau=${after})`);
  try { await salesService.cancelOrder(null, out.id, 'test-a5'); } catch {}
});
