'use strict';
// Kiem tra field-level: nhan vien khong co quyen luong co con thay so tien khong?
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterEmployeeRow } = require('../src/common/auth');

// Row giong het ket qua payroll-preview (co ca salary_base LAN payroll_preview).
const row = { employee_code: 'NV101', name: 'A', dept_code: 'sales', salary_base: 20000000, present_days: 22, payroll_preview: 16923077 };

test('field-level: role khong duoc xem luong thi khong con salary_base', () => {
  const out = filterEmployeeRow({ ...row }, 'sales');
  assert.equal(out.salary_base, undefined, 'salary_base phai bi xoa');
});

test('field-level: role khong duoc xem luong thi KHONG duoc thay payroll_preview', () => {
  const out = filterEmployeeRow({ ...row }, 'sales');
  assert.equal(out.payroll_preview, undefined, 'payroll_preview cung la luong -> phai bi xoa');
});

test('field-level: cfo/ceo/hr/owner duoc xem luong', () => {
  for (const r of ['cfo', 'ceo', 'hr', 'owner']) {
    const out = filterEmployeeRow({ ...row }, r);
    assert.equal(out.salary_base, 20000000, r + ' phai thay salary_base');
  }
});
