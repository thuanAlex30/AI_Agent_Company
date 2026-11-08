// A3+A4 (P0) — Combo hủy/hoàn trả sai SKU + shipment không hủy.
// Audit Phụ lục A: đặt combo x2 => thành phần -2; cancel => thành phần KHÔNG hoàn,
// SKU cha +2 (tồn ma); shipments.status vẫn pending.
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
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 1000);
});

test('A3/A4: hủy đơn combo phải hoàn đúng SKU thành phần + hủy shipment (hiện tại sai => ĐỎ)', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const cf0 = await stockOf('CF-SUA-01');
  const banh0 = await stockOf('BANH-01');
  const out = await salesService.createOrder(null, {
    code: `DHA34-${S}`, customer_id: cust.id,
    items: [{ sku: 'COMBO-SANG', qty: 2 }],
    created_by: null, actor: 'test-a34',
  });
  // Storefront explode combo nhưng ERP createOrder KHÔNG explode (audit A3):
  // khóa hồi quy: sau createOrder, tồn thành phần phải giảm 2.
  // (Nếu ERP không explode thì đây đã đỏ — đúng ý audit: lệch kênh.)
  const cfMid = await stockOf('CF-SUA-01');
  assert.equal(cfMid, cf0 - 2, `combo x2 phải trừ 2 CF thành phần (trước=${cf0}, giữa=${cfMid})`);

  await salesService.cancelOrder(null, out.id, 'test-a34');
  const cfAfter = await stockOf('CF-SUA-01');
  const banhAfter = await stockOf('BANH-01');
  assert.equal(cfAfter, cf0, `hủy phải hoàn CF về ban đầu (nhận ${cfAfter}, kỳ vọng ${cf0})`);
  assert.equal(banhAfter, banh0, `hủy phải hoàn BANH về ban đầu (nhận ${banhAfter}, kỳ vọng ${banh0})`);
  const parentAfter = await stockOf('COMBO-SANG');
  assert.equal(Number(parentAfter), 0, `SKU cha không được có tồn ma (nhận ${parentAfter})`);
  const ship = await get('SELECT * FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 1', [out.id]);
  assert.ok(!ship || ship.status === 'cancelled', `shipment phải cancelled sau hủy (nhận ${ship && ship.status})`);
});
