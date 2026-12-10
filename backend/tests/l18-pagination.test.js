// l18-pagination.test.js — [L18] Phan trang limit/offset cho orders, customers,
// leads, debts, transactions, approvals, audit. Mac dinh giu cap cu (200/500),
// khong co param => hanh vi cu; co param => LIMIT/OFFSET dung, meta qua header.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');

async function token(u = 'admin', p = 'Admin@123') {
  const r = await request(app).post('/api/auth/login').send({ username: u, password: p });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data.token;
}

const ROUTES = [
  ['/api/orders', 'orders.read'],
  ['/api/customers', 'orders.read'],
  ['/api/leads', 'orders.read'],
  ['/api/debts', 'finance.read'],
  ['/api/transactions', 'finance.read'],
  ['/api/approvals', 'approvals.read'],
  ['/api/audit', 'audit.read'],
];

test('l18a: moi route list nhan limit/offset va tra header phan trang', async () => {
  const t = await token();
  for (const [route] of ROUTES) {
    const r = await request(app).get(`${route}?limit=2&offset=0`).set('Authorization', 'Bearer ' + t);
    assert.equal(r.status, 200, `${route}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.ok(Array.isArray(r.body.data), route + ' data phai la array');
    assert.ok(r.body.data.length <= 2, `${route} phai ton trong limit=2, duoc ${r.body.data.length}`);
    assert.equal(String(r.headers['x-limit']), '2', route + ' thieu X-Limit');
    assert.equal(String(r.headers['x-offset']), '0', route + ' thieu X-Offset');
  }
});

test('l18b: offset dich trang (2 trang dau khong trung id)', async () => {
  const t = await token();
  const p1 = await request(app).get('/api/orders?limit=3&offset=0').set('Authorization', 'Bearer ' + t);
  const p2 = await request(app).get('/api/orders?limit=3&offset=3').set('Authorization', 'Bearer ' + t);
  assert.equal(p1.status, 200); assert.equal(p2.status, 200);
  if (p1.body.data.length >= 3 && p2.body.data.length > 0) {
    const ids1 = new Set(p1.body.data.map((o) => o.id));
    assert.equal(p2.body.data.some((o) => ids1.has(o.id)), false, 'trang 2 khong duoc trung trang 1');
  }
});

test('l18c: limit vuot tran bi kep (<=500), gia tri hong bi clamp ve mac dinh', async () => {
  const t = await token();
  const big = await request(app).get('/api/orders?limit=999999').set('Authorization', 'Bearer ' + t);
  assert.equal(big.status, 200);
  assert.ok(Number(big.headers['x-limit']) <= 500, 'limit phai <=500: ' + big.headers['x-limit']);
  const bad = await request(app).get('/api/orders?limit=abc&offset=-5').set('Authorization', 'Bearer ' + t);
  assert.equal(bad.status, 200);
  assert.ok(Number(bad.headers['x-limit']) > 0);
  assert.equal(String(bad.headers['x-offset']), '0');
});

test('l18d: khong param van tra du lieu (tuong thich nguoc)', async () => {
  const t = await token();
  const r = await request(app).get('/api/customers').set('Authorization', 'Bearer ' + t);
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data));
});
