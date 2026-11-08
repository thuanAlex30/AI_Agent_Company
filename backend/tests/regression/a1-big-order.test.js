// A1 (P0) — Đơn ≥50tr kẹt pending_approval; webhook nuốt lỗi chuyển trạng thái.
// Audit Phụ lục A: đơn 80tr + webhook ký đúng => 200 paid-recorded, debt done,
// nhưng order.status = pending_approval, cancel/refund đều bị từ chối.
// Kỳ vọng ĐÚNG (sau Phase 4): đơn chưa duyệt KHÔNG trừ kho/tạo shipment,
// webhook ghi vào tiền chưa phân bổ (không ghi debt done).
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { get } = require('../../src/common/db');
const salesService = require('../../src/modules/sales/service');
const { ensureStockAll } = require('../helpers/stock');

const S = Date.now();

test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 2000);
});

test('A1: đơn ≥50tr sau createOrder KHÔNG trừ kho khi chưa duyệt (hiện tại trừ => ĐỎ)', async () => {
  const cust = await get("SELECT * FROM customers WHERE code='KH001'");
  const stockOf = async (sku) => Number((await get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [sku]))?.s || 0);
  const before = await stockOf('CF-SUA-01');
  // Dùng SKU giá 35k, qty 1500 => 52.5tr (>= 50tr). Nạp kho đủ trước.
  const out = await salesService.createOrder(null, {
    code: `DHA1-${S}`, customer_id: cust.id,
    items: [{ sku: 'CF-SUA-01', qty: 1500 }],
    created_by: null, actor: 'test-a1',
  });
  assert.equal(out.status, 'pending_approval');
  const after = await stockOf('CF-SUA-01');
  assert.equal(after, before, `đơn chưa duyệt không được trừ kho (trước=${before}, sau=${after})`);
  // Dọn: hủy đơn để không ảnh hưởng test khác (hiện tại cancel được vì chưa payment).
  try { await salesService.cancelOrder(null, out.id, 'test-a1'); } catch {}
});
