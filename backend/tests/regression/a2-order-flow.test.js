// A2 (P0) — Enum trạng thái đơn trộn giao hàng + thanh toán.
// Audit Phụ lục A:
//   in_progress -> paid : [ 'partial', 'paid' ]
//   paid -> done        : null   (đơn trả đủ trước khi giao KHÔNG BAO GIỜ tới done)
//   pending_approval -> partial : null
// Kỳ vọng ĐÚNG (sau Phase 4 tách fulfillment/payment): paid -> done phải hợp lệ,
// hoặc có máy trạng thái 2 chiều. Trên code hiện tại: paid->done = null => ĐỎ.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { orderTransitionPath, ORDER_FLOW } = require('../../src/modules/sales/service');

test('A2: paid -> done phải có đường đi (hiện tại null => ĐỎ)', async () => {
  const path = orderTransitionPath('paid', 'done');
  assert.ok(Array.isArray(path) && path.length > 0, `paid->done phải đi được (nhận ${JSON.stringify(path)})`);
});

test('A2b: pending_approval -> partial phải có đường đi cho webhook (hiện tại null => ĐỎ)', async () => {
  const path = orderTransitionPath('pending_approval', 'partial');
  assert.ok(Array.isArray(path) && path.length > 0, `pending_approval->partial phải đi được (nhận ${JSON.stringify(path)})`);
});

test('A2c: ORDER_FLOW không trộn 2 chiều trong 1 enum', async () => {
  // Sau Phase 4: fulfillment và payment là 2 máy riêng. Tạm thời khóa:
  // 'paid' không được là trạng thái kẹt (chỉ đi được tới refunded).
  const fromPaid = ORDER_FLOW.paid || [];
  assert.ok(fromPaid.includes('done') || fromPaid.includes('delivered'), `paid phải đi tiếp tới done/delivered (nhận ${JSON.stringify(fromPaid)})`);
});
