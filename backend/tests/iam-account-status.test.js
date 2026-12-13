// Kiem chung IAM-01/IAM-02: vong doi tai khoan.
//   IAM-01: tai khoan khong o trang thai 'active' KHONG duoc dang nhap.
//   IAM-02: mat khau tam (must_change_password) chan moi module nghiep vu,
//           chi cho doi mat khau / dang xuat / xem phien cua chinh minh.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-32-ky-tu-cho-ci-du-dai';
const test = require('node:test');
const assert = require('node:assert');
const auth = require('../src/common/auth');

test('IAM-01: account_status quyet dinh dang nhap duoc hay khong', () => {
  const cases = [
    ['active', true], [null, true],
    ['pending', false], ['locked', false], ['disabled', false], ['something-else', false],
  ];
  for (const [status, usable] of cases) {
    let threw = false;
    try { auth.assertAccountUsable({ account_status: status }); } catch (e) { threw = true; assert.strictEqual(e.code, 'AUTH', status); }
    assert.strictEqual(!threw, usable, `account_status=${status} => usable=${usable}`);
  }
});

test('IAM-02: mat khau tam chi cho doi mat khau / dang xuat / xem phien', () => {
  const temp = { must_change_password: true };
  const rotated = { must_change_password: false };

  // Duong dan duoc phep.
  for (const p of ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout',
    '/api/auth/logout-all', '/api/auth/sessions', '/api/auth/sessions/12', '/api/notifications']) {
    assert.strictEqual(auth.assertPasswordRotated(temp, p), true, 'phai cho phep ' + p);
  }
  // Duong dan nghiep vu bi chan, co ma rieng de frontend dieu huong.
  for (const p of ['/api/orders', '/api/payments?limit=5', '/api/employees', '/api/approvals/9/decide']) {
    let err = null;
    try { auth.assertPasswordRotated(temp, p); } catch (e) { err = e; }
    assert.ok(err, 'phai chan ' + p);
    assert.strictEqual(err.status, 403);
    assert.strictEqual(err.details && err.details.code, 'PASSWORD_CHANGE_REQUIRED');
  }
  // Da doi mat khau thi khong con chan gi.
  assert.strictEqual(auth.assertPasswordRotated(rotated, '/api/orders'), true);
});
