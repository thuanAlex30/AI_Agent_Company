// rbac-escalation.test.js — phan quyen qua API THAT: chong nang quyen va IDOR.
//
// Bo test rbac-negative.test.js da kiem tra `requirePerm` o muc don vi. File
// nay kiem tra dieu ma don vi KHONG the chung minh: request HTTP that di qua
// toan bo middleware (auth -> scope -> handler) co chan duoc khong.
//
// Kich ban:
//   1. Khong the tu nang role qua body/query.
//   2. Staff khong goi duoc API quan tri (that bai 403/401, khong phai 200).
//   3. Sales khong sua duoc du lieu tai chinh.
//   4. Warehouse khong sua duoc nhan su.
//   5. HR khong tu cap quyen CEO cho minh.
//   6. Manager khong doc duoc luong phong ban khac (field filter + scope).
//   7. Warehouse khong doc duoc chung tu ke toan.
//   8. Staff khong doc duoc tai chinh toan doanh nghiep.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/server');
const { get, run, all } = require('../src/common/db');

const S = Date.now();

async function mkUser({ username, role, empCode, dept }) {
  const hash = await bcrypt.hash('Rbac@12345', 8);
  await run('INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)',
    [empCode, 'NV ' + empCode, dept, 'Nhan vien', 'active']);
  await run('INSERT INTO users(employee_code,username,password_hash,role) VALUES(?,?,?,?)',
    [empCode, username, hash, role]);
  const u = await get('SELECT * FROM users WHERE username=?', [username]);
  const r = await request(app).post('/api/auth/login').send({ username, password: 'Rbac@12345' });
  assert.equal(r.status, 200, 'login fail: ' + JSON.stringify(r.body));
  return { id: Number(u.id), token: r.body.data.token, role };
}

const as = (u) => ({ Authorization: 'Bearer ' + u.token });

test('escalation: khong the tu nang role qua body hay query', async () => {
  const staff = await mkUser({ username: `esc_staff_${S}`, role: 'staff', empCode: `ESC1-${S}`, dept: 'sales' });

  // Gui kem role=ceo trong body => PHP/JS kieu "mass assignment" khong duoc xay ra.
  const paths = ['/api/orders', '/api/products', '/api/employees'];
  for (const p of paths) {
    const r = await request(app).post(p).set(as(staff)).send({ role: 'ceo', is_admin: true, dept_code: 'ceo' });
    assert.notEqual(r.status, 200, `${p}: khong duoc thanh cong khi staff gui role=ceo`);
    assert.ok([400, 401, 403, 404, 422].includes(r.status), `${p}: ma loi phai la tu choi (nhan ${r.status})`);
  }

  // Sau khi gui, role that trong DB KHONG duoc doi.
  const u = await get('SELECT role FROM users WHERE id=?', [staff.id]);
  assert.equal(u.role, 'staff', 'role trong DB phai giu nguyen staff');

  // /api/auth/me cung phai bao staff, khong phai ceo.
  const me = await request(app).get('/api/auth/me').set(as(staff));
  if (me.status === 200) {
    assert.equal(me.body.data.user.role, 'staff');
    assert.ok(!String(me.body.data.user.role).includes('ceo'));
  }
});

test('escalation: staff khong goi duoc API quan tri IAM', async () => {
  const staff = await mkUser({ username: `iam_staff_${S}`, role: 'staff', empCode: `IAS-${S}`, dept: 'sales' });
  const victim = await mkUser({ username: `iam_vic_${S}`, role: 'sales', empCode: `IAV-${S}`, dept: 'sales' });

  const r1 = await request(app).post(`/api/auth/users/${victim.id}/role`)
    .set(as(staff)).send({ role: 'ceo' });
  assert.equal(r1.status, 403, 'staff doi role nguoi khac phai 403');

  const r2 = await request(app).post(`/api/auth/users/${victim.id}/lock`)
    .set(as(staff)).send({ minutes: 60 });
  assert.equal(r2.status, 403, 'staff khoa tai khoan phai 403');

  // Va role cua victim khong doi.
  const v = await get('SELECT role FROM users WHERE id=?', [victim.id]);
  assert.equal(v.role, 'sales');
});

test('escalation: HR khong tu cap quyen CEO cho chinh minh', async () => {
  const hr = await mkUser({ username: `hr_self_${S}`, role: 'hr', empCode: `HRS-${S}`, dept: 'hr' });
  const r = await request(app).post(`/api/auth/users/${hr.id}/role`)
    .set(as(hr)).send({ role: 'ceo' });
  assert.equal(r.status, 403, 'HR khong co users.write => khong tu cap CEO duoc');
  const u = await get('SELECT role FROM users WHERE id=?', [hr.id]);
  assert.equal(u.role, 'hr');
});

test('cross-module: sales khong ghi du lieu tai chinh', async () => {
  const sales = await mkUser({ username: `fin_sales_${S}`, role: 'sales', empCode: `FNS-${S}`, dept: 'sales' });
  // Thu tao thanh toan + chay doi soat (2 API tai chinh).
  const pay = await request(app).post('/api/payments').set(as(sales))
    .send({ debt_id: 1, amount: 1000, method: 'cash' });
  assert.ok([401, 403, 404, 422].includes(pay.status), `sales khong duoc ghi payment (nhan ${pay.status})`);
  assert.notEqual(pay.status, 200);

  const rec = await request(app).post('/api/reconcile/run').set(as(sales)).send({});
  assert.ok([401, 403, 404].includes(rec.status), `sales khong duoc chay reconcile (nhan ${rec.status})`);
});

test('cross-module: warehouse khong sua nhan su', async () => {
  const wh = await mkUser({ username: `hr_wh_${S}`, role: 'warehouse', empCode: `HRW-${S}`, dept: 'supply' });
  const r = await request(app).post('/api/employees').set(as(wh))
    .send({ code: `HACK-${S}`, name: 'Hacker', dept_code: 'supply', title: 'x' });
  assert.ok([401, 403, 404, 422].includes(r.status), `warehouse khong duoc tao nhan su (nhan ${r.status})`);
  const row = await get('SELECT id FROM employees WHERE code=?', [`HACK-${S}`]);
  // pg tra `null` (khong phai `undefined`) khi khong co dong nao.
  assert.ok(row == null, 'khong duoc tao nhan su');
});

test('cross-module: warehouse khong doc chung tu ke toan', async () => {
  const wh = await mkUser({ username: `fin_wh_${S}`, role: 'warehouse', empCode: `FNW-${S}`, dept: 'supply' });
  const r = await request(app).get('/api/transactions').set(as(wh));
  assert.ok([401, 403, 404].includes(r.status), `warehouse khong duoc doc transactions (nhan ${r.status})`);
});

test('cross-module: staff khong doc tai chinh toan doanh nghiep', async () => {
  const staff = await mkUser({ username: `fin_staff_${S}`, role: 'staff', empCode: `FNS2-${S}`, dept: 'sales' });
  for (const p of ['/api/finance/kpis', '/api/finance/cashflow', '/api/debts/aging']) {
    const r = await request(app).get(p).set(as(staff));
    assert.ok([401, 403, 404].includes(r.status), `staff khong duoc doc ${p} (nhan ${r.status})`);
  }
});

test('scope: manager phong ban khac khong doc duoc luong (field filter)', async () => {
  const mgr = await mkUser({ username: `sal_mgr_${S}`, role: 'manager', empCode: `SLM-${S}`, dept: 'sales' });
  // Tao 1 nhan vien phong HR co luong cao.
  await run('INSERT INTO employees(code,name,dept_code,title,salary_base,status) VALUES(?,?,?,?,?,?)',
    [`HRPAY-${S}`, 'NV HR luong', 'hr', 'Chuyen vien', 99999999, 'active']);
  const r = await request(app).get('/api/employees?limit=100').set(as(mgr));
  if (r.status === 200) {
    const rows = r.body.data || [];
    for (const row of rows) {
      // Manager KHONG thuoc nhom duoc xem luong => field phai bi xoa.
      assert.equal(row.salary_base, undefined, 'manager khong duoc thay salary_base');
      assert.equal(row.payroll_preview, undefined, 'khong duoc thay payroll_preview dan xuat');
    }
  }
});

test('auth: khong co token => 401 tren moi API bao mat', async () => {
  const paths = ['/api/notifications', '/api/auth/me', '/api/employees', '/api/finance/kpis'];
  for (const p of paths) {
    const r = await request(app).get(p);
    assert.equal(r.status, 401, `${p} phai 401 khi khong co token (nhan ${r.status})`);
  }
});

test('auth: token gia mao bi tu choi', async () => {
  const r = await request(app).get('/api/auth/me')
    .set('Authorization', 'Bearer eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOjEsInJvbGUiOiJjZW8ifQ.');
  assert.ok([401, 403].includes(r.status), `token alg:none phai bi tu choi (nhan ${r.status})`);
});

test('scope: user A khong doc thong bao cua user B (IDOR)', async () => {
  const a = await mkUser({ username: `idor_a_${S}`, role: 'sales', empCode: `IDA-${S}`, dept: 'sales' });
  const b = await mkUser({ username: `idor_b_${S}`, role: 'sales', empCode: `IDB-${S}`, dept: 'sales' });
  // B co 1 thong bao.
  const notify = require('../src/common/notify');
  const out = await notify.notify(null, [b.id], {
    eventType: 'system.test', category: 'system', priority: 'low',
    title: 'cua B', body: 'x', idempotencyKey: `idor:${S}:${b.id}`,
  });
  await notify.flushOutbox();
  const nid = Number(out.ids[0]);
  assert.ok(nid > 0);

  // A thu doc/danh dau/xoa thong bao cua B.
  const read = await request(app).post(`/api/notifications/${nid}/read`).set(as(a)).send({});
  assert.equal(read.status, 404, 'A khong duoc danh dau thong bao cua B');
  const del = await request(app).delete(`/api/notifications/${nid}`).set(as(a));
  assert.equal(del.status, 404, 'A khong duoc xoa thong bao cua B');

  const row = await get('SELECT read_at FROM notifications WHERE id=?', [nid]);
  assert.equal(row.read_at, null, 'thong bao cua B phai con nguyen trang thai');
  const still = await get('SELECT id FROM notifications WHERE id=?', [nid]);
  assert.ok(still, 'thong bao cua B khong duoc bi xoa');
});
