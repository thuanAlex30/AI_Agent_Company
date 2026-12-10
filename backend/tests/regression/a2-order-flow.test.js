// A2 (P0) — Enum trạng thái đơn trộn giao hàng + thanh toán.
// Audit Phụ lục A:
//   in_progress -> paid : [ 'partial', 'paid' ]   (bắt buộc đi vòng)
//   paid -> done        : null   (đơn trả đủ trước khi giao KHÔNG BAO GIỜ tới done)
//   pending_approval -> partial : null
//
// PHASE 4 FIX: tách 2 máy trạng thái độc lập
//   fulfillment_status (FULFILLMENT_FLOW) và payment_status (PAYMENT_FLOW).
// Test này khoá hành vi MỚI: trả đủ trước khi giao vẫn giao được.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const {
  FULFILLMENT_FLOW, PAYMENT_FLOW,
  assertFulfillmentTransition, assertPaymentTransition, deriveLegacyStatus,
} = require('../../src/modules/sales/service');

test('A2: thanh toan va giao hang doc lap (paid khong chan delivered)', async () => {
  // Don da tra du tien van phai giao duoc.
  assert.doesNotThrow(() => assertFulfillmentTransition('approved', 'in_progress'));
  assert.doesNotThrow(() => assertFulfillmentTransition('in_progress', 'delivered'));
  // Thanh toan day du tu unpaid (tra truoc khi giao).
  assert.doesNotThrow(() => assertPaymentTransition('unpaid', 'paid'));
});

test('A2b: pending_approval -> accepted payment (webhook khi chua duyet)', async () => {
  // Tien den khi don chua duyet: payment van ghi duoc (unallocated),
  // fulfillment van la pending_approval cho toi khi duyet.
  assert.doesNotThrow(() => assertPaymentTransition('unpaid', 'partial'));
  assert.doesNotThrow(() => assertFulfillmentTransition('pending_approval', 'approved'));
});

test('A2c: 2 may trang thai tach biet, khong tron enum', async () => {
  // Gia tri cua may nay KHONG duoc nam trong may kia.
  const ful = Object.keys(FULFILLMENT_FLOW);
  const pay = Object.keys(PAYMENT_FLOW);
  assert.ok(ful.includes('delivered') && ful.includes('rejected'), 'fulfillment co delivered/rejected');
  assert.ok(pay.includes('paid') && pay.includes('refunded'), 'payment co paid/refunded');
  const overlap = ful.filter((k) => pay.includes(k));
  assert.deepEqual(overlap, [], 'khong duoc co trang thai chung giua 2 may: ' + overlap.join(','));

  // Chuyen sai bi chan.
  assert.throws(() => assertFulfillmentTransition('delivered', 'approved'), /khong hop le/);
  assert.throws(() => assertPaymentTransition('refunded', 'paid'), /khong hop le/);

  // Cot `status` cu chi la dan xuat.
  assert.equal(deriveLegacyStatus('delivered', 'paid'), 'paid');
  assert.equal(deriveLegacyStatus('delivered', 'unpaid'), 'done');
  assert.equal(deriveLegacyStatus('pending_approval', 'unpaid'), 'pending_approval');
  assert.equal(deriveLegacyStatus('rejected', 'unpaid'), 'cancelled');
});
