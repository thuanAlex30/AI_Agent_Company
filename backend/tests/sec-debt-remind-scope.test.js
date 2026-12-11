// sec-debt-remind-scope.test.js - Phase 2 (SEC-2): /debts/:id/remind phai kiem
// tra phong ban cua cong no (IDOR), khong chi kiem tra quyen `debts.write`.
//
// `debts.write` duoc cap cho accountant/cfo (vai theo PHONG BAN). Truoc fix,
// route chi co requirePerm => ke toan phong ban A co the nhac no cong no cua
// phong ban B chi bang cach doi :id tren URL.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get, run } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');
const { setBusinessScope } = require('../src/common/scope');

const S = Date.now();
let seq = 0;

/** Tao 1 cong no nam trong phong ban cho truoc. */
async function mkDebt(dept) {
  const n = ++seq;
  const ccode = `KHDS-${S}-${n}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [ccode, 'KH ' + ccode, '0900000022']);
  const c = await get('SELECT * FROM customers WHERE code=?', [ccode]);
  const d = await financeService.createReceivable(null, {
    customer_id: c.id, order_id: null, amount: 500000, created_by: null,
  });
  await setBusinessScope(null, 'debts', d.id, dept);
  return d.id;
}

test('sec-debt-remind: ke toan khong nhac no cong no cua phong ban khac (IDOR)', async () => {
  const debtSales = await mkDebt('sales');
  // Tao user ke toan CO phong ban finance ro rang (employee_code -> dept_code)
  // de test dung truong hop IDOR: user co quyen debts.write nhung KHAC phong ban.
  const ucode = `EMPDS-${S}`;
  const uname = `accds_${S}`;
  await run("INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)", [ucode, 'KT Depts', 'finance', 'Accountant', 'active']);
  const uhash = require('bcryptjs').hashSync('User@123', 10);
  await run("INSERT INTO users(employee_code,username,password_hash,role) VALUES(?,?,?,?)", [ucode, uname, uhash, 'accountant']);
  const token = (await request(app).post('/api/auth/login')
    .send({ username: uname, password: 'User@123' })).body.data?.token;
  assert.ok(token, 'phai login duoc ke toan');

  const r = await request(app).post(`/api/debts/${debtSales}/remind`)
    .set('Authorization', 'Bearer ' + token).send({});
  assert.equal(r.status, 403, 'phai 403 khi cong no ngoai phong ban: ' + JSON.stringify(r.body));

  const log = await get('SELECT * FROM reminder_log WHERE debt_id=?', [debtSales]);
  assert.equal(log, null, 'khong duoc ghi nhac no khi bi tu choi');
});

test('sec-debt-remind: owner (toan cuc) nhac no duoc', async () => {
  const debt = await mkDebt('finance');
  const token = (await request(app).post('/api/auth/login')
    .send({ username: 'admin', password: 'Admin@123' })).body.data?.token;
  assert.ok(token);
  const r = await request(app).post(`/api/debts/${debt}/remind`)
    .set('Authorization', 'Bearer ' + token).send({});
  assert.equal(r.status, 200, 'owner phai nhac duoc: ' + JSON.stringify(r.body));
  assert.ok(r.body.data && r.body.data.message, 'phai tra noi dung nhac');
});

test('sec-debt-remind: id khong ton tai -> 403 (fail-closed, khong lo su ton tai)', async () => {
  const token = (await request(app).post('/api/auth/login')
    .send({ username: 'admin', password: 'Admin@123' })).body.data?.token;
  const r = await request(app).post('/api/debts/999999999/remind')
    .set('Authorization', 'Bearer ' + token).send({});
  assert.equal(r.status, 403, 'khong xac dinh duoc phong ban => 403: ' + JSON.stringify(r.body));
});
