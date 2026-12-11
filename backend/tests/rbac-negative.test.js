'use strict';
// Negative tests theo ma tran RBAC: moi role bi tu choi dung module ngoai pham vi.
// Kiem qua requirePerm THAT (khong phai doc source bang regex).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { requirePerm } = require('../src/common/auth');

function can(role, perm) {
  return new Promise((resolve) => {
    requirePerm(perm)({ user: { role } }, {}, (err) => resolve(!err));
  });
}

// [role, permission bi cam, ly do]
const DENIED = [
  ['staff', 'users.write', 'STAFF khong duoc quan tri IAM'],
  ['staff', 'finance.read', 'STAFF khong duoc xem tai chinh'],
  ['staff', 'payments.write', 'STAFF khong duoc ghi thanh toan'],
  ['staff', 'hr.read', 'STAFF khong duoc xem HR'],
  ['sales', 'hr.read', 'SALES khong duoc xem HR'],
  ['sales', 'payments.write', 'SALES khong duoc ghi thanh toan'],
  ['sales', 'users.write', 'SALES khong duoc quan tri IAM'],
  ['warehouse', 'finance.read', 'WAREHOUSE khong duoc xem tai chinh'],
  ['warehouse', 'payments.write', 'WAREHOUSE khong duoc ghi thanh toan'],
  ['warehouse', 'hr.read', 'WAREHOUSE khong duoc xem HR'],
  ['accountant', 'users.write', 'ACCOUNTANT khong duoc quan tri IAM'],
  ['accountant', 'stock.write', 'ACCOUNTANT khong duoc ghi kho'],
  ['hr', 'users.write', 'HR khong duoc quan tri IAM'],
  ['hr', 'payments.write', 'HR khong duoc ghi thanh toan'],
  ['cskh', 'finance.read', 'CSKH khong duoc xem tai chinh'],
  ['cskh', 'hr.read', 'CSKH khong duoc xem HR'],
  ['legal', 'payments.write', 'LEGAL khong duoc ghi thanh toan'],
  ['it', 'finance.read', 'IT khong duoc mac dinh xem tai chinh'],
];

test('neg1: moi role bi tu choi module ngoai pham vi', async () => {
  for (const [role, perm, why] of DENIED) {
    assert.equal(await can(role, perm), false, `${why} (${role} -> ${perm})`);
  }
});

test('neg2: role khong ton tai / khong co role -> tu choi (fail-closed)', async () => {
  assert.equal(await can('khong_ton_tai', 'orders.read'), false);
  assert.equal(await can(undefined, 'orders.read'), false);
});

test('neg3: permission khong ton tai trong contract -> tu choi', async () => {
  assert.equal(await can('owner', 'khong.co.quyen.nay'), false);
});

test('neg4: module moi tach khong bi mo boi orders.read', async () => {
  // Sales co orders.read nhung KHONG duoc vao CSKH/Marketing/IT/QA.
  assert.equal(await can('sales', 'orders.read'), true);
  assert.equal(await can('sales', 'cskh.tickets.read'), false);
  assert.equal(await can('sales', 'marketing.campaigns.read'), false);
  assert.equal(await can('sales', 'it.incidents.read'), false);
  assert.equal(await can('sales', 'qa.checks.read'), false);
  // Warehouse co orders.read nhung khong vao CSKH.
  assert.equal(await can('warehouse', 'orders.read'), true);
  assert.equal(await can('warehouse', 'cskh.tickets.read'), false);
});
