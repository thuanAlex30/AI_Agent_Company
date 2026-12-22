// storefront-customer.test.js — KHACH HANG (B2C) IAM + pricing/checkout server-side.
//
// Kiem tra cac rang buoc quan trong nhat:
//   a) dang ky/dang nhap/dang xuat + /me + refresh xoay vong
//   b) CACH LY: token khach hang KHONG mo duoc API noi bo ERP; token nhan vien
//      KHONG dung duoc o /api/public/customer
//   c) IDOR: khach A khong xem duoc don cua khach B
//   d) bang gia: quote tinh o server, ma giam gia + phi ship tu PostgreSQL
//   e) dat hang co ma giam gia: giam gia + phi ship duoc LUU va doi soat
//   f) ma giam gia sai => 400 (khong im lang bo qua)
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const { get, run } = require('../src/common/db');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();
const EMAIL_A = `custA${S}@example.com`;
const EMAIL_B = `custB${S}@example.com`;
const PW = 'MatKhau123';
const PROMO = `TEST${String(S).slice(-6)}`;

let tokenA = null;
let tokenB = null;
let csrfA = null;

function bearer(t) { return { Authorization: `Bearer ${t}` }; }

test.before(async () => {
  await ensureStockAll(['BANH-01', 'CF-SUA-01'], 500);
  // Ma giam gia that trong DB: giam 10% toi da 20.000d, don toi thieu 50.000d.
  await run(
    `INSERT INTO promotions(code,title,is_active,discount_type,discount_value,min_order_amount,max_discount,applies_to)
     VALUES(?,?,TRUE,'percent',10,50000,20000,'all')`,
    [PROMO, 'Test 10%']
  );
});

test('a1: dang ky khach A (khong tra token) roi dang nhap', async () => {
  const r = await request(app).post('/api/public/customer/register')
    .send({ name: 'Khach A', email: EMAIL_A, phone: '0955' + String(S).slice(-6), password: PW })
    .expect(200);
  assert.equal(r.body.data.created, true);
  const acc = await get('SELECT * FROM customer_accounts WHERE lower(email)=?', [EMAIL_A.toLowerCase()]);
  assert.ok(acc, 'tai khoan duoc tao trong DB');
  assert.notEqual(acc.password_hash, PW, 'mat khau KHONG duoc luu plaintext');
  assert.ok(acc.password_hash.startsWith('$2'), 'luu bcrypt hash');
  // Khong co role noi bo tren bang tai khoan khach.
  assert.equal(acc.role, undefined, 'khach khong co cot role noi bo');

  const lg = await request(app).post('/api/public/customer/login')
    .send({ email: EMAIL_A, password: PW }).expect(200);
  assert.ok(lg.body.data.access, 'test mode tra token trong body: ' + JSON.stringify(lg.body.data));
  tokenA = lg.body.data.access;
  csrfA = lg.body.data.csrf_token;
  assert.ok(lg.body.data.refresh);
  assert.equal(lg.body.data.account.email.toLowerCase(), EMAIL_A.toLowerCase());
});

test('a2: mat khau sai => 401 va khong lo email co ton tai hay khong', async () => {
  const r1 = await request(app).post('/api/public/customer/login').send({ email: EMAIL_A, password: 'SaiMatKhau1' }).expect(401);
  const r2 = await request(app).post('/api/public/customer/login').send({ email: `khong-co-${S}@example.com`, password: 'SaiMatKhau1' }).expect(401);
  assert.equal(r1.body.error.message, r2.body.error.message, 'thong bao giong nhau (khong enumeration)');
});

test('a3: /me can token; token sai => 401', async () => {
  await request(app).get('/api/public/customer/me').expect(401);
  await request(app).get('/api/public/customer/me').set('Authorization', 'Bearer khong-hop-le').expect(401);
  const r = await request(app).get('/api/public/customer/me').set(bearer(tokenA)).expect(200);
  assert.equal(r.body.data.account.email.toLowerCase(), EMAIL_A.toLowerCase());
  assert.equal(r.body.data.account.role, undefined);
});

test('a4: refresh xoay vong token; dung lai token cu => thu hoi toan bo phien', async () => {
  const lg = await request(app).post('/api/public/customer/login').send({ email: EMAIL_A, password: PW }).expect(200);
  const oldRefresh = lg.body.data.refresh;
  const r1 = await request(app).post('/api/public/customer/refresh').send({ refresh: oldRefresh }).expect(200);
  const newRefresh = r1.body.data.refresh;
  assert.notEqual(newRefresh, oldRefresh, 'refresh phai xoay vong');
  // Replay token cu (da rotate) => 401 + thu hoi tat ca
  await request(app).post('/api/public/customer/refresh').send({ refresh: oldRefresh }).expect(401);
  await request(app).post('/api/public/customer/refresh').send({ refresh: newRefresh }).expect(401);
  const alive = await get("SELECT COUNT(*) n FROM customer_sessions s JOIN customer_accounts a ON a.id=s.account_id WHERE lower(a.email)=? AND s.revoked IS NOT TRUE", [EMAIL_A.toLowerCase()]);
  assert.equal(Number(alive.n), 0, 'reuse detection phai thu hoi het phien');
});

test('b1: token KHACH HANG khong mo duoc API noi bo ERP', async () => {
  const lg = await request(app).post('/api/public/customer/login').send({ email: EMAIL_A, password: PW }).expect(200);
  const tok = lg.body.data.access;
  // Endpoint noi bo can authenticate + quyen: token khach phai bi tu choi (401/403).
  const r = await request(app).get('/api/orders').set(bearer(tok));
  assert.ok([401, 403].includes(r.status), 'phai bi chan, nhan duoc ' + r.status);
  const r2 = await request(app).get('/api/auth/me').set(bearer(tok));
  assert.ok([401, 403].includes(r2.status), 'auth/me phai chan token khach: ' + r2.status);
});

test('b2: token NHAN VIEN khong dung duoc o /api/public/customer', async () => {
  const lg = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'Admin@123' }).expect(200);
  const empTok = lg.body.data.token || lg.body.data.access_token;
  assert.ok(empTok, 'co token nhan vien');
  const r = await request(app).get('/api/public/customer/me').set(bearer(empTok));
  assert.equal(r.status, 401, 'token nhan vien phai bi tu choi o IAM khach');
});

test('c1: khach B khong xem duoc don cua khach A (IDOR)', async () => {
  const order = await request(app).post('/api/public/orders')
    .set(bearer(tokenA))
    .send({ name: 'Khach A', phone: '0955' + String(S).slice(-6), pay_method: 'cash', delivery_type: 'pickup', items: [{ sku: 'BANH-01', qty: 1 }] })
    .expect(200);
  const code = order.body.data.code;
  const mine = await request(app).get(`/api/public/customer/orders/${code}`).set(bearer(tokenA)).expect(200);
  assert.equal(mine.body.data.code, code);

  const rg = await request(app).post('/api/public/customer/register')
    .send({ name: 'Khach B', email: EMAIL_B, password: PW }).expect(200);
  assert.equal(rg.body.data.created, true);
  const lgB = await request(app).post('/api/public/customer/login').send({ email: EMAIL_B, password: PW }).expect(200);
  tokenB = lgB.body.data.access;
  const other = await request(app).get(`/api/public/customer/orders/${code}`).set(bearer(tokenB));
  assert.equal(other.status, 404, 'khach B phai 404, nhan ' + other.status + ' ' + JSON.stringify(other.body));
  // Danh sach don cua B khong chua don cua A.
  const listB = await request(app).get('/api/public/customer/orders').set(bearer(tokenB)).expect(200);
  assert.ok(!listB.body.data.items.some((o) => o.code === code), 'khong lo don cua A trong danh sach B');
});

test('c2: lien ket don guest can bang chung quyen so huu', async () => {
  const guest = await request(app).post('/api/public/orders')
    .send({ name: 'Guest X', phone: '0977' + String(S).slice(-6), pay_method: 'cash', delivery_type: 'pickup', items: [{ sku: 'BANH-01', qty: 1 }] })
    .expect(200);
  const { code, lookup_token } = guest.body.data;
  // Khong co bang chung => tu choi
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenA)).send({ code }).expect(404);
  // Co lookup_token => lien ket duoc
  const okr = await request(app).post('/api/public/customer/orders/link').set(bearer(tokenA)).send({ code, lookup_token }).expect(200);
  assert.equal(okr.body.data.linked, true);
  // Khach B khong chiem duoc don da lien ket
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenB)).send({ code, lookup_token }).expect(403);
});

test('d1: quote tinh o server (khong tin client), ma giam gia tu DB', async () => {
  const items = [{ sku: 'CF-SUA-01', qty: 2 }]; // 35k x 2 = 70k
  const base = await request(app).post('/api/public/orders/quote').send({ items }).expect(200);
  assert.equal(base.body.data.subtotal, 70000);
  assert.equal(base.body.data.discount, 0);

  // Client gui gia/total sai => server bo qua hoan toan.
  const tampered = await request(app).post('/api/public/orders/quote')
    .send({ items, price: 1, total: 1, discount: 99999 }).expect(200);
  assert.equal(tampered.body.data.subtotal, 70000);
  assert.equal(tampered.body.data.discount, 0);

  const withPromo = await request(app).post('/api/public/orders/quote')
    .send({ items, promo_code: PROMO.toLowerCase(), shipping_method: 'standard' }).expect(200);
  assert.equal(withPromo.body.data.promo.applied, true, JSON.stringify(withPromo.body.data.promo));
  assert.equal(withPromo.body.data.discount, 7000, '10% cua 70k');
  const ship = Number(withPromo.body.data.shipping.fee);
  assert.equal(withPromo.body.data.total, 70000 - 7000 + ship);

  const badPromo = await request(app).post('/api/public/orders/quote')
    .send({ items, promo_code: 'KHONG-CO-MA-NAY' }).expect(200);
  assert.equal(badPromo.body.data.promo.applied, false);
  assert.ok(badPromo.body.data.promo.reason, 'co ly do ro rang');
});

test('d2: phuong thuc giao hang lay tu DB; phuong thuc la => 400', async () => {
  const list = await request(app).get('/api/public/shipping-methods').expect(200);
  assert.ok(list.body.data.items.length >= 2, 'co phuong thuc trong DB');
  assert.ok(list.body.data.items.every((m) => typeof m.code === 'string' && m.fee != null));
  await request(app).post('/api/public/orders/quote')
    .send({ items: [{ sku: 'BANH-01', qty: 1 }], shipping_method: 'khong-ton-tai' }).expect(400);
});

test('e1: dat hang co ma giam gia => luu tach gia tri + ghi luot dung', async () => {
  const r = await request(app).post('/api/public/orders')
    .set(bearer(tokenA))
    .send({
      name: 'Khach A', phone: '0955' + String(S).slice(-6), pay_method: 'cash', delivery_type: 'delivery',
      address: '12 Le Loi, Quan 1, TP.HCM',
      items: [{ sku: 'CF-SUA-01', qty: 2 }],
      promo_code: PROMO, shipping_method: 'standard',
    })
    .expect(200);
  const d = r.body.data;
  assert.equal(d.subtotal, 70000);
  assert.equal(d.discount, 7000);
  assert.equal(d.ship_fee, 30000);
  assert.equal(d.amount, 70000 - 7000 + 30000, 'amount = subtotal - discount + ship');
  assert.equal(d.promo_code, PROMO);
  const row = await get('SELECT * FROM orders WHERE id=?', [d.id]);
  assert.equal(Number(row.discount_amount), 7000);
  assert.equal(Number(row.ship_fee), 30000);
  assert.equal(row.promo_code, PROMO);
  assert.equal(Number(row.subtotal_amount), 70000);
  assert.ok(row.customer_account_id, 'don gan voi tai khoan khach dang nhap');
  const red = await get('SELECT * FROM promotion_redemptions WHERE order_id=?', [d.id]);
  assert.ok(red, 'co dong luot dung');
  assert.equal(Number(red.discount_amount), 7000);
  const promo = await get('SELECT used_count FROM promotions WHERE id=?', [red.promotion_id]);
  assert.ok(Number(promo.used_count) >= 1);
});

test('f1: ma giam gia sai khi dat hang => 400, khong tao don', async () => {
  const before = await get('SELECT COUNT(*) n FROM orders');
  const r = await request(app).post('/api/public/orders')
    .send({
      name: 'KH F', phone: '0988' + String(S).slice(-6), pay_method: 'cash', delivery_type: 'pickup',
      items: [{ sku: 'BANH-01', qty: 1 }], promo_code: 'MA-KHONG-TON-TAI',
    });
  assert.equal(r.status, 400);
  const after = await get('SELECT COUNT(*) n FROM orders');
  assert.equal(Number(after.n), Number(before.n), 'khong tao don khi ma sai');
});

test('g1: dang xuat thu hoi phien', async () => {
  const lg = await request(app).post('/api/public/customer/login').send({ email: EMAIL_B, password: PW }).expect(200);
  const ref = lg.body.data.refresh;
  await request(app).post('/api/public/customer/logout').send({ refresh: ref }).expect(200);
  await request(app).post('/api/public/customer/refresh').send({ refresh: ref }).expect(401);
});
