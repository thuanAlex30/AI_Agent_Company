// role-approvals-mine.test.js — hang cho phe duyet CUA CHINH TOI.
//
// Van de: `staff` (va moi vai khong co approvals.read) co quyen DE XUAT
// (approvals.request) nhung khong co quyen DOC hang cho phe duyet phong ban
// (approvals.read) => dashboard "De xuat cua toi" goi /api/approvals bi 403 va
// khoi bi an. Route /api/approvals/mine chi tra ban ghi requester = chinh minh,
// KHONG mo rong quyen doc cua phong ban.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/server');
const { get, run } = require('../src/common/db');
const { setBusinessScope } = require('../src/common/scope');

const S = Date.now();

async function mkUser({ username, role, empCode, dept, title }) {
  const hash = await bcrypt.hash('Mine@12345', 10);
  await run('INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)',
    [empCode, 'NV ' + empCode, dept, title || 'Nhan vien', 'active']);
  await run('INSERT INTO users(employee_code,username,password_hash,role) VALUES(?,?,?,?)',
    [empCode, username, hash, role]);
  const u = await get('SELECT * FROM users WHERE username=?', [username]);
  const r = await request(app).post('/api/auth/login').send({ username, password: 'Mine@12345' });
  assert.equal(r.status, 200, 'login fail: ' + JSON.stringify(r.body));
  return { id: u.id, token: r.body.data.token };
}

async function mkExpense(code) {
  await run('INSERT INTO expenses(code,type,amount,status) VALUES(?,?,?,?)',
    [code, 'fee', 1000000, 'open']);
  return (await get('SELECT * FROM expenses WHERE code=?', [code])).id;
}

test('approvals-mine: staff thay de xuat cua minh qua /api/approvals/mine', async () => {
  const staff = await mkUser({ username: `mine_staff_${S}`, role: 'staff', empCode: `EMPS-${S}`, dept: 'qa' });
  const expId = await mkExpense(`EXP-MINE-${S}`);
  await setBusinessScope(null, 'expenses', expId, 'qa');

  const created = await request(app).post('/api/approvals')
    .set('Authorization', 'Bearer ' + staff.token)
    .send({ ref_type: 'expense', ref_id: expId, note: 'de xuat chi phi QA' });
  assert.equal(created.status, 200, 'staff phai de xuat duoc: ' + JSON.stringify(created.body));

  const mine = await request(app).get('/api/approvals/mine')
    .set('Authorization', 'Bearer ' + staff.token);
  assert.equal(mine.status, 200, 'phai doc duoc de xuat cua minh: ' + JSON.stringify(mine.body));
  const rows = mine.body.data || [];
  assert.ok(rows.length >= 1, 'phai co it nhat 1 de xuat');
  assert.ok(rows.every((r) => Number(r.requester) === Number(staff.id)),
    'chi duoc tra de xuat cua chinh minh');
  assert.ok(rows.some((r) => r.ref_type === 'expense' && Number(r.ref_id) === Number(expId)),
    'phai co de xuat vua tao');
  assert.ok(rows.every((r) => r.requester_username === `mine_staff_${S}`),
    'phai enrich username nguoi de xuat');
});

test('approvals-mine: staff KHONG mo rong duoc sang hang cho phe duyet phong ban', async () => {
  const staff = await mkUser({ username: `mine_staff2_${S}`, role: 'staff', empCode: `EMPS2-${S}`, dept: 'qa' });
  // /api/approvals (hang cho cua phong ban) van phai 403: staff khong co approvals.read.
  const all = await request(app).get('/api/approvals').set('Authorization', 'Bearer ' + staff.token);
  assert.equal(all.status, 403, '/api/approvals phai 403 voi staff: ' + JSON.stringify(all.body));

  // /approvals/mine khong duoc tra de xuat cua NGUOI KHAC (cung phong ban).
  const other = await mkUser({ username: `mine_staff3_${S}`, role: 'staff', empCode: `EMPS3-${S}`, dept: 'qa' });
  const expId = await mkExpense(`EXP-MINE-OTHER-${S}`);
  await setBusinessScope(null, 'expenses', expId, 'qa');
  const created = await request(app).post('/api/approvals')
    .set('Authorization', 'Bearer ' + other.token)
    .send({ ref_type: 'expense', ref_id: expId });
  assert.equal(created.status, 200, JSON.stringify(created.body));

  const mine = await request(app).get('/api/approvals/mine')
    .set('Authorization', 'Bearer ' + staff.token);
  assert.equal(mine.status, 200);
  assert.equal((mine.body.data || []).some((r) => Number(r.requester) === Number(other.id)), false,
    'khong duoc thay de xuat cua nguoi khac');
});

test('approvals-mine: chua dang nhap -> 401', async () => {
  const r = await request(app).get('/api/approvals/mine');
  assert.equal(r.status, 401);
});
