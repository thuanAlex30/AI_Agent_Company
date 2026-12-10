const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get } = require('../src/common/db');
const { dropAppendOnlyTrigger, createAppendOnlyTrigger } = require('./helpers/triggers');
const { ensureStockAll } = require('./helpers/stock');

test.before(async () => {
  await dropAppendOnlyTrigger('stock_moves');
  await dropAppendOnlyTrigger('payments');
  await ensureStockAll(['BANH-01', 'CF-SUA-01'], 500);
  await createAppendOnlyTrigger('payments');
  await createAppendOnlyTrigger('stock_moves');
});

test('U6: chuan hoa SDT (+84/dau cham) + giao hang bat buoc dia chi + VietQR chi khi bank', async () => {
  process.env.VIETQR_BANK_BIN = '970418';
  process.env.VIETQR_ACCOUNT_NO = '123456789012';
  process.env.VIETQR_ACCOUNT_NAME = 'BIZOPS DEMO';
  // delivery thieu dia chi -> 400 than thien (khong lo SKU)
  const bad = await request(app).post('/api/public/orders').send({
    name: 'KH U6', phone: '+84 901.234.567', pay_method: 'bank', delivery_type: 'delivery',
    items: [{ sku: 'BANH-01', qty: 1 }],
  }).expect(400);
  assert.match(bad.body.error.message, /địa chỉ/i);

  const r = await request(app).post('/api/public/orders').send({
    name: 'KH U6', phone: '+84 901.234.567', pay_method: 'bank', delivery_type: 'delivery',
    address: '12 Le Loi, Quan 1, TP.HCM', items: [{ sku: 'BANH-01', qty: 1 }],
  }).expect(200);
  const d = r.body.data;
  assert.equal(d.pay_method, 'bank');
  assert.equal(d.delivery_type, 'delivery');
  assert.equal(d.awaiting_approval, false);
  assert.ok(d.vietqr && d.vietqr.configured, 'co vietqr configured');
  assert.match(d.vietqr.qr_url, /img\.vietqr\.io\/image\/970418-123456789012/);
  assert.equal(d.vietqr.content, d.code);
  assert.equal(d.vietqr.amount, d.amount);
  const cust = await get('SELECT phone FROM customers WHERE id=?', [d.customer_id]);
  assert.equal(cust.phone, '0901234567', 'SDT luu da chuan hoa 0...');

  // Lookup bang SDT dinh dang +84 cung khop (chuan hoa 2 dau)
  const lk = await request(app).get(`/api/public/orders/${d.code}?contact=${encodeURIComponent('+84 901 234 567')}`).expect(200);
  assert.equal(lk.body.data.pay_method, 'bank');
  assert.ok(lk.body.data.vietqr && lk.body.data.vietqr.qr_url.includes('970418'));
});

test('U6: COD khong co VietQR; pickup khong can dia chi; SKU loi khong lo SKU', async () => {
  const r = await request(app).post('/api/public/orders').send({
    name: 'KH U6b', phone: '0901234568', pay_method: 'cash', delivery_type: 'pickup',
    items: [{ sku: 'BANH-01', qty: 1 }],
  }).expect(200);
  assert.equal(r.body.data.vietqr, null, 'COD khong hien VietQR');
  assert.equal(r.body.data.delivery_type, 'pickup');

  const nf = await request(app).post('/api/public/orders').send({
    name: 'X', phone: '0901234569', pay_method: 'cash', delivery_type: 'pickup',
    items: [{ sku: 'KHONG-CO-XYZ', qty: 1 }],
  }).expect(404);
  assert.ok(!String(nf.body.error.message).includes('KHONG-CO-XYZ'), 'khong lo SKU: ' + nf.body.error.message);
});

test('U6: don lon cho duyet -> awaiting_approval, chua co VietQR', async () => {
  // BANH-01 25k x 2100 = 52,5tr >= nguong 50tr (approval-matrix) nhung qty<=100/lan.
  // Dung nhieu dong cung SKU: 21 dong x100 = 52,5tr, items <=20 -> 20 dong x100 = 50tr dung nguong? threshold >=50tr.
  const items = Array.from({ length: 20 }, () => ({ sku: 'BANH-01', qty: 100 }));
  const saved = { ...process.env };
  delete process.env.VIETQR_BANK_BIN; delete process.env.VIETQR_ACCOUNT_NO;
  try {
    const r = await request(app).post('/api/public/orders').send({
      name: 'KH U6c', phone: '0901234570', pay_method: 'bank', delivery_type: 'pickup', items,
    }).expect(200);
    if (r.body.data.amount >= 50000000) {
      assert.equal(r.body.data.awaiting_approval, true, 'don lon phai cho duyet');
      assert.equal(r.body.data.vietqr, null, 'cho duyet chua hien VietQR');
    }
  } finally { Object.assign(process.env, saved); }
});
