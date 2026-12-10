// l17-idempotency-payload.test.js — [L17] idempotency key gan voi payload.
//
// Truoc fix: cung Idempotency-Key nhung payload KHAC (doi mon, doi so tien) van
// tra ve don cu => khach tuong da dat mon moi. Va khi dedupe, lookup_token tra
// null (token cu chi luu hash nen khong doc lai duoc) => khach mat link tra cuu.
// Sau fix: key + hash(payload); cung key khac payload => 409; dedupe => cap
// lookup_token MOI.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get } = require('../src/common/db');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();
const PHONE = '0966000' + String(S).slice(-3);

test.before(async () => {
  await ensureStockAll(['BANH-01', 'TRA-DAO-01'], 800);
});

test('l17a: cung key + cung payload => dedupe, tra ve cung don', async () => {
  const key = `L17A-${S}`;
  const body = { name: 'Chi A', phone: PHONE, items: [{ sku: 'BANH-01', qty: 1 }], pay_method: 'cash' };
  const r1 = await request(app).post('/api/public/orders').set('Idempotency-Key', key).send(body);
  assert.ok([200, 201].includes(r1.status), JSON.stringify(r1.body));
  const r2 = await request(app).post('/api/public/orders').set('Idempotency-Key', key).send(body);
  assert.ok([200, 201].includes(r2.status), JSON.stringify(r2.body));
  assert.equal(r2.body.data.code, r1.body.data.code, 'cung key cung payload => cung don');
  assert.equal(r2.body.data.deduped, true);
});

test('l17b: cung key KHAC payload => 409 (khong tra ve don cu)', async () => {
  const key = `L17B-${S}`;
  const base = { name: 'Chi B', phone: PHONE + '2', items: [{ sku: 'BANH-01', qty: 1 }], pay_method: 'cash' };
  const r1 = await request(app).post('/api/public/orders').set('Idempotency-Key', key).send(base);
  assert.ok([200, 201].includes(r1.status), JSON.stringify(r1.body));
  const changed = { ...base, items: [{ sku: 'TRA-DAO-01', qty: 2 }] };
  const r2 = await request(app).post('/api/public/orders').set('Idempotency-Key', key).send(changed);
  assert.equal(r2.status, 409, 'phai 409 khi payload khac: ' + JSON.stringify(r2.body));
});

test('l17c: dedupe van cap lookup_token MOI (token cu chi luu hash)', async () => {
  const key = `L17C-${S}`;
  const body = { name: 'Chi C', phone: PHONE + '3', items: [{ sku: 'BANH-01', qty: 1 }], pay_method: 'cash' };
  const r1 = await request(app).post('/api/public/orders').set('Idempotency-Key', key).send(body);
  assert.ok(r1.body.data.lookup_token, 'lan dau phai co token');
  const r2 = await request(app).post('/api/public/orders').set('Idempotency-Key', key).send(body);
  assert.ok(r2.body.data.lookup_token, 'dedupe phai cap token MOI (khong tra null)');
  assert.notEqual(r2.body.data.lookup_token, r1.body.data.lookup_token, 'moi lan cap token rieng');
  // Token moi phai dung duoc that.
  const ok = await request(app).get(`/api/public/orders/${r2.body.data.code}`).set('X-Lookup-Token', r2.body.data.lookup_token);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // Don cu khong bi nhan doi.
  const rows = await get('SELECT COUNT(*) c FROM orders WHERE idempotency_key=?', [key]);
  assert.equal(Number(rows.c), 1);
});
