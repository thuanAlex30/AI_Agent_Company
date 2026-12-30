// l16-storefront-keep-text.test.js — [L16] khong xoa ky tu khi luu; escape khi render.
//
// Truoc fix: sanitize() xoa han <>"' khoi ten/dia chi/ghi chu => du lieu khach
// nhap bi bien dang (ten "O'Neil" thanh "ONeil", "A & B <chi nhanh 2>" mat ky tu).
// Sau fix: luu NGUYEN van (chi trim + gioi han do dai). An toan dua vao escape
// luc render: React tu escape text node, va repo KHONG dung
// dangerouslySetInnerHTML (kiem tra ben duoi).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const app = require('../src/server');
const { get } = require('../src/common/db');
const { ensureStockAll } = require('./helpers/stock');

const crypto = require('node:crypto');
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
async function checkout(name, phone, note = '') {
  const payload = {name, phone, note, items:[{sku:'BANH-01',qty:1}], pay_method:'cash',
    delivery_type:'pickup', shipping_method:'pickup', expected_account:null};
  const quote = await request(app).post('/api/public/orders/quote').send(payload).expect(200);
  payload.quote_id = quote.body.data.quote_id;
  const proof = crypto.randomBytes(32).toString('hex');
  return request(app).post('/api/public/orders').set('Idempotency-Key',digest(proof + digest(JSON.stringify(payload)))).send({...payload,proof});
}
const S = Date.now();
const PHONE = '0977000' + String(S).slice(-3);

test.before(async () => {
  await ensureStockAll(['BANH-01'], 800);
});

test('l16a: ten/ghi chu co ky dac biet duoc luu NGUYEN van', async () => {
  const name = `O'Neil & A <chi nhanh 2> "Q1"`;
  const note = `Giao lúc 5h, hỏi "trong" <cửa sau> & gọi trước`.padEnd(499, 'đ') + '–';
  const r = await checkout(name, PHONE, note);
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const order = await get('SELECT * FROM orders WHERE code=?', [r.body.data.code]);
  const cust = await get('SELECT * FROM customers WHERE id=?', [order.customer_id]);
  assert.equal(cust.name, name, 'ten phai duoc luu nguyen van');
  const ticket = await get('SELECT * FROM tickets WHERE order_id=?', [order.id]);
  assert.equal(order.customer_note,note);
  assert.ok(ticket.content.endsWith(note));
  assert.equal((await checkout(name, PHONE, note + '!')).status, 400);
  assert.ok(String(ticket.content).includes('O\'Neil'), 'ghi chu phai con nguyen ky tu: ' + ticket.content);
});

test('l16b: ten dai dung gioi han van duoc luu day du (khong bi cat ky tu)', async () => {
  // 120 ky tu gom ca ky dac biet = dung gioi han validator.
  const longName = (`O'Neil & <"A"> `.repeat(20)).slice(0, 120);
  const r = await checkout(longName, PHONE + '1');
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const order = await get('SELECT * FROM orders WHERE code=?', [r.body.data.code]);
  const cust = await get('SELECT * FROM customers WHERE id=?', [order.customer_id]);
  assert.equal(cust.name, longName.trim(), 'phai luu day du 120 ky tu, khong bi xoa ky tu');
});

test('l16c: khong co cho nao render bang innerHTML (React escape la du)', async () => {
  // Chi quet tang UI (backend khong render HTML).
  const roots = ['../../storefront/src', '../../frontend/src'];
  const hits = [];
  const strip = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(jsx?|tsx?)$/.test(e.name)) {
        const src = strip(fs.readFileSync(p, 'utf8'));
        if (/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML/.test(src)) hits.push(p);
      }
    }
  };
  roots.forEach((r) => walk(path.join(__dirname, r)));
  assert.deepEqual(hits, [], 'khong duoc dung innerHTML (phai render text node)');
});
