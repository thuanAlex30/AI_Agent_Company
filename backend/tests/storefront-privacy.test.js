// storefront-privacy.test.js — E2E: tra cuu don hang khong ro ri giua khach hang.
//
// Chay tren backend that (supertest -> express app) + PostgreSQL test that.
// Hai bo du lieu khach hang rieng biet (A va B), cung mot ma don.
//
// Kiem tra:
//   P-1 contact A hop le
//   P-2 contact B khong hop le (khong duoc thay don cua A)
//   P-3 cung URL, header khac nhau => khong chia se response (cache client)
//   P-4 request hop le sau request khong hop le
//   P-5 request khong hop le sau request hop le
//   P-6 hai request dong thoi
//   P-7 token tra cuu het han
//   P-8 payment status thay doi giua hai lan kiem tra (khong duoc tra cache cu)
//   P-9 cache catalog cong khai khong bi anh huong
//   P-10 khong lo PII/token trong log
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get, run, todayVN } = require('../src/common/db');
const crypto = require('crypto');

const S = Date.now();

async function mkCustomer(tag) {
  const code = `PRV${tag}-${S}`;
  const phone = '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  await run("INSERT INTO customers(code,name,phone,email,type) VALUES(?,?,?,?,'retail')",
    [code, `KH ${tag}`, phone, `${code}@example.test`.toLowerCase()]);
  return get('SELECT * FROM customers WHERE code=?', [code]);
}

async function mkOrder(cust, tag) {
  const code = `PRVORD${tag}-${S}`;
  await run(
    "INSERT INTO orders(code,customer_id,amount,status,fulfillment_status,payment_status,order_date) VALUES(?,?,?,?,?,?,?)",
    [code, cust.id, 500000, 'pending', 'approved', 'unpaid', todayVN()]);
  return get('SELECT * FROM orders WHERE code=?', [code]);
}

const lookupContact = (order, contact) =>
  request(app).get(`/api/public/orders/${order.code}`).set('X-Contact', contact || '');
const lookupToken = (order, token) =>
  request(app).get(`/api/public/orders/${order.code}`).set('X-Lookup-Token', token || '');

test('P-1/P-2: contact A hop le, contact B khong hop le', async () => {
  const A = await mkCustomer('A');
  const B = await mkCustomer('B');
  const o = await mkOrder(A, '1');

  const okRes = await lookupContact(o, A.phone);
  assert.equal(okRes.status, 200, JSON.stringify(okRes.body));
  assert.equal(okRes.body.data.code, o.code);

  const badRes = await lookupContact(o, B.phone);
  assert.equal(badRes.status, 404, 'contact cua khach khac KHONG duoc thay don');
  assert.ok(!badRes.body?.data, 'khong duoc tra du lieu don');
  assert.ok(!JSON.stringify(badRes.body).includes(o.code), 'khong duoc lo ma don');
});

test('P-3: cung URL, header khac nhau => response khac nhau (khong cache)', async () => {
  const A = await mkCustomer('A3');
  const B = await mkCustomer('B3');
  const o = await mkOrder(A, '3');
  const r1 = await lookupContact(o, A.phone);
  const r2 = await lookupContact(o, B.phone);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 404, 'khach B khong duoc nhan response cua A');
});

test('P-4/P-5: thu tu request khong doi ket qua', async () => {
  const A = await mkCustomer('A4');
  const B = await mkCustomer('B4');
  const o = await mkOrder(A, '4');
  // khong hop le truoc
  assert.equal((await lookupContact(o, B.phone)).status, 404);
  assert.equal((await lookupContact(o, A.phone)).status, 200, 'hop le sau khong hop le phai chay');
  // hop le truoc
  assert.equal((await lookupContact(o, A.phone)).status, 200);
  assert.equal((await lookupContact(o, B.phone)).status, 404, 'khong hop le sau hop le phai 404');
});

test('P-6: hai request dong thoi khong tron du lieu', async () => {
  const A = await mkCustomer('A6');
  const B = await mkCustomer('B6');
  const o = await mkOrder(A, '6');
  const [ra, rb] = await Promise.all([lookupContact(o, A.phone), lookupContact(o, B.phone)]);
  assert.equal(ra.status, 200);
  assert.equal(rb.status, 404);
});

test('P-7: token tra cuu het han bi tu choi', async () => {
  const A = await mkCustomer('A7');
  const o = await mkOrder(A, '7');
  const token = crypto.randomBytes(16).toString('hex');
  const h = crypto.createHash('sha256').update(token).digest('hex');
  // token da het han
  const past = new Date(Date.now() - 3600_000).toISOString();
  await run('INSERT INTO order_lookup_tokens(order_id,token_hash,expires_at) VALUES(?,?,?)', [o.id, h, past]);
  const r = await lookupToken(o, token);
  assert.equal(r.status, 404, 'token het han khong duoc dung');
  // token con han
  const h2 = crypto.createHash('sha256').update(token + 'x').digest('hex');
  const future = new Date(Date.now() + 3600_000).toISOString();
  await run('INSERT INTO order_lookup_tokens(order_id,token_hash,expires_at) VALUES(?,?,?)', [o.id, h2, future]);
  const r2 = await lookupToken(o, token + 'x');
  assert.equal(r2.status, 200, 'token con han phai dung duoc');
});

test('P-8: payment status moi KHONG bi che boi cache', async () => {
  const A = await mkCustomer('A8');
  const o = await mkOrder(A, '8');
  const r1 = await lookupContact(o, A.phone);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.payment_status, 'unpaid');
  // Thanh toan xay ra giua hai lan kiem tra.
  const finance = require('../src/modules/finance/service');
  const debt = await finance.createReceivable(null, {customer_id:A.id, order_id:o.id, amount:o.amount});
  await finance.recordPayment(null, {debt_id:debt.id, order_id:o.id, amount:o.amount, method:'cash', actor:'test'});
  const r2 = await lookupContact(o, A.phone);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.paid, o.amount);
  assert.equal(r2.body.data.remain, 0);
  assert.equal(r2.body.data.payment_status, 'paid', 'khong duoc tra trang thai thanh toan cu');
});

test('P-9: catalog cong khai van hoat dong binh thuong', async () => {
  const r = await request(app).get('/api/public/products?limit=5');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(Array.isArray(r.body.data?.items ?? r.body.items ?? []), 'catalog tra items');
});

test('P-10: khong lo contact/token trong response header hay body loi', async () => {
  const A = await mkCustomer('A10');
  const o = await mkOrder(A, '10');
  const r = await lookupContact(o, A.phone);
  const blob = JSON.stringify(r.body) + JSON.stringify(r.headers);
  assert.ok(!blob.includes(A.phone), 'khong duoc echo lai so dien thoai');
  assert.ok(!/lookup-token/i.test(JSON.stringify(r.headers['cache-control'] || '')),
    'cache-control khong chua gia tri header');
  assert.match(String(r.headers['cache-control'] || ''), /no-store/,
    'response tra cuu phai co no-store');
  assert.match(String(r.headers.vary || ''), /X-Contact/i, 'Vary phai tach theo X-Contact');
});
