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
// Bo test chay NHIEU request lien tiep tu cung 1 IP nen nang nguong limiter
// (limiter VAN hoat dong, chi la nguong rong hon). Hanh vi gioi han that duoc
// kiem tra rieng, khong phu thuoc vao gia tri nay.
process.env.CUSTOMER_AUTH_RATE_MAX = process.env.CUSTOMER_AUTH_RATE_MAX || '1000';
process.env.CUSTOMER_RESET_RATE_MAX = process.env.CUSTOMER_RESET_RATE_MAX || '1000';
process.env.CUSTOMER_OTP_RATE_MAX = process.env.CUSTOMER_OTP_RATE_MAX || '1000';
const request = require('supertest');
const app = require('../src/server');
const { get, run, all } = require('../src/common/db');
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();
const EMAIL_A = `custA${S}@example.com`;
const EMAIL_B = `custB${S}@example.com`;
const PW = 'MatKhau123';
const PROMO = `TEST${String(S).slice(-6)}`;

let tokenA = null;
let tokenB = null;
let csrfA = null;

async function checkoutRequest(name,phone,token = null, extra = {}) {
  const crypto = require('node:crypto');
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const headers = token ? bearer(token) : {};
  const account = token ? (await request(app).get('/api/public/customer/me').set(headers).expect(200)).body.data.account.id : null;
  const payload = { name,phone,pay_method:'cash',delivery_type:'pickup',shipping_method:'pickup',
    items:[{sku:'BANH-01',qty:1}],...extra,expected_account:account };
  const quote = await request(app).post('/api/public/orders/quote').set(headers).send(payload).expect(200);
  payload.quote_id = quote.body.data.quote_id;
  const proof = crypto.randomBytes(32).toString('hex');
  const key = digest(proof + digest(JSON.stringify(payload)));
  return { send: () => request(app).post('/api/public/orders').set(headers).set('Idempotency-Key',key).send({...payload,proof}), key };
}

async function linkAccount(email) {
  await request(app).post('/api/public/customer/register').send({name:'Test account',email,password:PW}).expect(200);
  const login = await request(app).post('/api/public/customer/login').send({email,password:PW}).expect(200);
  return login.body.data.access;
}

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
  assert.deepEqual(Object.keys(r.body.data), ['message']);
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

test('a4: rotated token cannot issue a sibling session and replay revokes access', async () => {
  const lg = await request(app).post('/api/public/customer/login').send({ email: EMAIL_A, password: PW }).expect(200);
  const oldRefresh = lg.body.data.refresh;
  const r1 = await request(app).post('/api/public/customer/refresh').send({ refresh: oldRefresh }).expect(200);
  const newRefresh = r1.body.data.refresh;
  assert.notEqual(newRefresh, oldRefresh, 'refresh phai xoay vong');

  await request(app).post('/api/public/customer/refresh').send({ refresh: oldRefresh }).expect(401);
  await request(app).post('/api/public/customer/refresh').send({ refresh: newRefresh }).expect(401);
  await request(app).get('/api/public/customer/me').set(bearer(r1.body.data.access)).expect(401);
  const alive = await get("SELECT COUNT(*) n FROM customer_sessions s JOIN customer_accounts a ON a.id=s.account_id WHERE lower(a.email)=? AND s.revoked IS NOT TRUE", [EMAIL_A.toLowerCase()]);
  assert.equal(Number(alive.n), 0, 'reuse detection phai thu hoi het phien');
  const fresh = await request(app).post('/api/public/customer/login').send({ email:EMAIL_A,password:PW }).expect(200);
  tokenA = fresh.body.data.access;
  csrfA = fresh.body.data.csrf_token;
});

test('a5: concurrent customer rotation issues at most one token and fences replay', async () => {
  const em = `raceR${S}@example.com`;
  await request(app).post('/api/public/customer/register').send({ name: 'RR', email: em, password: PW }).expect(200);
  const lg = await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(200);
  const tok = lg.body.data.refresh;
  // Gui that su song song (Promise.all), khong phai lan luot.
  const [r1, r2] = await Promise.all([
    request(app).post('/api/public/customer/refresh').send({ refresh: tok }),
    request(app).post('/api/public/customer/refresh').send({ refresh: tok }),
  ]);
  assert.deepEqual([r1.status,r2.status].sort(), [200,401]);
  const winner = r1.status === 200 ? r1 : r2;
  await request(app).get('/api/public/customer/me').set(bearer(winner.body.data.access)).expect(401);
  const accId = lg.body.data.account.id;
  const rows = await all('SELECT id, revoked, revoked_reason FROM customer_sessions WHERE account_id=? ORDER BY id', [accId]);
  const alive = rows.filter((x) => x.revoked !== true && x.revoked !== 1);
  assert.equal(alive.length,0);
});

test('a6: tai khoan bi vo hieu hoa KHONG refresh duoc', async () => {
  const em = `dis${S}@example.com`;
  await request(app).post('/api/public/customer/register').send({ name: 'D', email: em, password: PW }).expect(200);
  const lg = await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(200);
  await run("UPDATE customer_accounts SET status='disabled' WHERE lower(email)=?", [em.toLowerCase()]);
  await request(app).post('/api/public/customer/refresh').send({ refresh: lg.body.data.refresh }).expect(401);
});

test('a7: dung lai token cua phien DA LOGOUT => 401 nhung KHONG thu hoi phien khac', async () => {
  const em = `lo${S}@example.com`;
  await request(app).post('/api/public/customer/register').send({ name: 'LO', email: em, password: PW }).expect(200);
  // 2 thiet bi dang nhap cung luc.
  const d1 = await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(200);
  const d2 = await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(200);
  // Thiet bi 1 dang xuat.
  await request(app).post('/api/public/customer/logout').send({ refresh: d1.body.data.refresh }).expect(200);
  await request(app).get('/api/public/customer/me').set(bearer(d1.body.data.access)).expect(401);
  await request(app).get('/api/public/customer/me').set(bearer(d2.body.data.access)).expect(200);
  // Tab cu con cam token da logout => 401, nhung KHONG duoc coi la "bi danh cap".
  await request(app).post('/api/public/customer/refresh').send({ refresh: d1.body.data.refresh }).expect(401);
  // Thiet bi 2 van dung duoc (truoc day bi revoke oan toan bo).
  await request(app).post('/api/public/customer/refresh').send({ refresh: d2.body.data.refresh }).expect(200);
});

test('a8: khong lo email da dang ky qua thoi gian phan hoi', async () => {
  // Hash gia viet tay tung chi dai 58 ky tu => bcrypt tu choi ngay (~0ms) trong khi
  // email CO that ton ~70ms. Do thoi gian la biet email nao da dang ky.
  const time = async (email) => {
    const t = process.hrtime.bigint();
    await request(app).post('/api/public/customer/login').send({ email, password: 'SaiMatKhau1' }).expect(401);
    return Number(process.hrtime.bigint() - t) / 1e6;
  };
  // Lam nong (JIT, pool) truoc khi do.
  await time(`warm-${S}@example.com`);
  const miss = Math.min(...await Promise.all([time(`khong-co-${S}@example.com`), time(`khong-co2-${S}@example.com`), time(`khong-co3-${S}@example.com`)]));
  const hit = Math.min(...await Promise.all([time(EMAIL_A), time(EMAIL_A), time(EMAIL_A)]));
  // Nguong rong (chi bat chenh lech bac do lon: ~0ms vs ~70ms), tranh test giat.
  assert.ok(miss > hit * 0.4, `email khong ton tai phai ton thoi gian tuong duong: miss=${miss.toFixed(1)}ms hit=${hit.toFixed(1)}ms`);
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
  const attempt = await checkoutRequest('Khach A','0955'+String(S).slice(-6),tokenA);
  const order = await attempt.send().expect(200);
  const code = order.body.data.code;
  const mine = await request(app).get(`/api/public/customer/orders/${code}`).set(bearer(tokenA)).expect(200);
  assert.equal(mine.body.data.code, code);

  const rg = await request(app).post('/api/public/customer/register')
    .send({ name: 'Khach B', email: EMAIL_B, password: PW }).expect(200);
  assert.deepEqual(Object.keys(rg.body.data), ['message']);
  const lgB = await request(app).post('/api/public/customer/login').send({ email: EMAIL_B, password: PW }).expect(200);
  tokenB = lgB.body.data.access;
  const other = await request(app).get(`/api/public/customer/orders/${code}`).set(bearer(tokenB));
  assert.equal(other.status, 404, 'khach B phai 404, nhan ' + other.status + ' ' + JSON.stringify(other.body));
  // Danh sach don cua B khong chua don cua A.
  const listB = await request(app).get('/api/public/customer/orders').set(bearer(tokenB)).expect(200);
  assert.ok(!listB.body.data.items.some((o) => o.code === code), 'khong lo don cua A trong danh sach B');
});

test('c2: lien ket don guest can bang chung quyen so huu', async () => {
  const phone = '0977' + String(S).slice(-6);
  tokenA ||= await linkAccount(EMAIL_A);
  tokenB ||= await linkAccount(EMAIL_B);
  const guest = await (await checkoutRequest('Guest X',phone)).send().expect(200);
  const { code, lookup_token } = guest.body.data;
  // Khong co bang chung => tu choi
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenA)).send({ code }).expect(404);
  // Biet ma don + SDT/email KHONG phai la bang chung quyen so huu => van tu choi.
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenA)).send({ code, contact: phone }).expect(404);
  // Co lookup_token => lien ket duoc
  const okr = await request(app).post('/api/public/customer/orders/link').set(bearer(tokenA)).send({ code, lookup_token }).expect(200);
  assert.equal(okr.body.data.linked, true);
  // Khach B khong chiem duoc don da lien ket
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenB)).send({ code, lookup_token }).expect(404);
  await request(app).get('/api/public/customer/orders/'+code).set(bearer(tokenB)).expect(404);
  await request(app).get('/api/public/customer/orders/'+code).set(bearer(tokenA)).expect(200);
});

test('c3: OTP lien ket don — hash, TTL, dung 1 lan, gioi han so lan thu', async () => {
  const phone = '0978' + String(S).slice(-6);
  tokenB ||= await linkAccount(EMAIL_B);
  const guest = await (await checkoutRequest('Guest Y',phone)).send().expect(200);
  const { code } = guest.body.data;
  const mp = require('../src/common/message-provider');
  const origSmsCfg = mp.smsConfig; const origSendSms = mp.sendSms;
  let sentText = null;
  mp.smsConfig = () => ({ url: 'http://stub', key: 'k', configured: true });
  mp.sendSms = async ({ text }) => { sentText = text; return { sent: true, channel: 'sms', status: 200, reason: null }; };
  let otp;
  try {
    const rq = await request(app).post('/api/public/customer/orders/link/request-otp').set(bearer(tokenB)).send({ code }).expect(200);
    assert.equal(rq.body.data.delivered, true);
    assert.equal(rq.body.data.channel, 'sms');
    // Response KHONG duoc chua OTP.
    assert.ok(!JSON.stringify(rq.body.data).includes('otp_hash'));
    otp = String(sentText || '').match(/(\d{6})/)[1];
  } finally {
    mp.smsConfig = origSmsCfg; mp.sendSms = origSendSms;
  }
  // OTP luu dang HASH, khong luu ma goc.
  const row = await get('SELECT * FROM order_link_otps ORDER BY id DESC LIMIT 1');
  assert.ok(row && row.otp_hash && row.otp_hash !== otp, 'OTP phai duoc hash khi luu');
  // Sai OTP => tu choi chung (khong tiet lo thong tin)
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenB)).send({ code, otp: '000000' === otp ? '111111' : '000000' }).expect(404);
  // Dung OTP => lien ket
  const okr = await request(app).post('/api/public/customer/orders/link').set(bearer(tokenB)).send({ code, otp }).expect(200);
  assert.equal(okr.body.data.linked, true);
  // Dung lai OTP => khong con hieu luc
  await request(app).post('/api/public/customer/orders/link').set(bearer(tokenB)).send({ code, otp }).expect(200); // da lien ket => idempotent
  const used = await get('SELECT used_at FROM order_link_otps WHERE id=?', [row.id]);
  assert.ok(used.used_at, 'OTP da bi tieu thu');
});

test('d1: quote tinh o server (khong tin client), ma giam gia tu DB', async () => {
  // Gia don vi do SERVER quyet dinh: CF-SUA-01 co bang gia theo khung gio
  // (07:00-09:00 = 32k) nen khong duoc hardcode 35k trong test.
  const { resolvePrice } = require('../src/public/price');
  const prod = await get("SELECT price FROM products WHERE sku='CF-SUA-01'");
  const UNIT = Number((await resolvePrice('CF-SUA-01', prod.price, 'web')).price);
  const SUB = UNIT * 2;
  const DISC = Math.min(Math.floor(SUB * 0.1), 20000);
  const items = [{ sku: 'CF-SUA-01', qty: 2 }];
  const base = await request(app).post('/api/public/orders/quote').send({ items }).expect(200);
  assert.equal(base.body.data.subtotal, SUB);
  assert.equal(base.body.data.discount, 0);

  // Client gui gia/total sai => server bo qua hoan toan.
  const tampered = await request(app).post('/api/public/orders/quote')
    .send({ items, price: 1, total: 1, discount: 99999 }).expect(200);
  assert.equal(tampered.body.data.subtotal, SUB);
  assert.equal(tampered.body.data.discount, 0);

  const withPromo = await request(app).post('/api/public/orders/quote')
    .send({ items, promo_code: PROMO.toLowerCase(), shipping_method: 'standard' }).expect(200);
  assert.equal(withPromo.body.data.promo.applied, true, JSON.stringify(withPromo.body.data.promo));
  assert.equal(withPromo.body.data.discount, DISC, '10% cua ' + SUB);
  const ship = Number(withPromo.body.data.shipping.fee);
  assert.equal(withPromo.body.data.total, SUB - DISC + ship);

  const badPromo = await request(app).post('/api/public/orders/quote')
    .send({ items, promo_code: 'KHONG-CO-MA-NAY' }).expect(200);
  assert.equal(badPromo.body.data.promo.applied, false);
  assert.ok(badPromo.body.data.promo.reason, 'co ly do ro rang');
});

test('d2: phuong thuc giao hang lay tu DB; phuong thuc la => 409', async () => {
  const list = await request(app).get('/api/public/shipping-methods').expect(200);
  assert.ok(list.body.data.items.length >= 2, 'co phuong thuc trong DB');
  assert.ok(list.body.data.items.every((m) => typeof m.code === 'string' && m.fee != null));
  await request(app).post('/api/public/orders/quote')
    .send({ items: [{ sku: 'BANH-01', qty: 1 }], shipping_method: 'khong-ton-tai' }).expect(409).expect(res => assert.equal(res.body.error.code,'SHIPPING_UNAVAILABLE'));
});

test('e1: dat hang co ma giam gia => luu tach gia tri + ghi luot dung', async () => {
  // Gia don vi lay tu server (co the doi theo khung gio) => tinh ky vong tu DB.
  const { resolvePrice } = require('../src/public/price');
  const prod = await get("SELECT price FROM products WHERE sku='CF-SUA-01'");
  const UNIT = Number((await resolvePrice('CF-SUA-01', prod.price, 'web')).price);
  const SUB = UNIT * 2;
  const DISC = Math.min(Math.floor(SUB * 0.1), 20000);
  tokenA ||= await linkAccount(EMAIL_A);
  const r = await (await checkoutRequest('Khach A','0955' + String(S).slice(-6),tokenA,{
      delivery_type: 'delivery',
      address: '12 Le Loi, Quan 1, TP.HCM',
      items: [{ sku: 'CF-SUA-01', qty: 2 }],
      promo_code: PROMO, shipping_method: 'standard',
    })).send().expect(200);
  const d = r.body.data;
  assert.equal(d.subtotal, SUB);
  assert.equal(d.discount, DISC);
  assert.equal(d.ship_fee, 30000);
  assert.equal(d.amount, SUB - DISC + 30000, 'amount = subtotal - discount + ship');
  assert.equal(d.promo_code, PROMO);
  const row = await get('SELECT * FROM orders WHERE id=?', [d.id]);
  assert.equal(Number(row.discount_amount), DISC);
  assert.equal(Number(row.ship_fee), 30000);
  assert.equal(row.promo_code, PROMO);
  assert.equal(Number(row.subtotal_amount), SUB);
  assert.ok(row.customer_account_id, 'don gan voi tai khoan khach dang nhap');
  const red = await get('SELECT * FROM promotion_redemptions WHERE order_id=?', [d.id]);
  assert.ok(red, 'co dong luot dung');
  assert.equal(Number(red.discount_amount), DISC);
  const promo = await get('SELECT used_count FROM promotions WHERE id=?', [red.promotion_id]);
  assert.ok(Number(promo.used_count) >= 1);
});

test('f1: ma giam gia sai khi dat hang => 400, khong tao don', async () => {
  // Dem theo DUNG SDT nay: COUNT(*) toan bang se lech khi file test khac chay
  // song song tren cung DB (test isolation, khong phai loi nghiep vu).
  const phone = '0988' + String(S).slice(-6);
  const before = await get('SELECT COUNT(*) n FROM orders o JOIN customers cu ON cu.id=o.customer_id WHERE cu.phone=?', [phone]);
  const r = await request(app).post('/api/public/orders')
    .send({
      name: 'KH F', phone, pay_method: 'cash', delivery_type: 'pickup',
      items: [{ sku: 'BANH-01', qty: 1 }], promo_code: 'MA-KHONG-TON-TAI',
    });
  assert.equal(r.status, 400);
  const after = await get('SELECT COUNT(*) n FROM orders o JOIN customers cu ON cu.id=o.customer_id WHERE cu.phone=?', [phone]);
  assert.equal(Number(after.n), Number(before.n), 'khong tao don khi ma sai');
});

test('g1: dang xuat thu hoi phien', async () => {
  const lg = await request(app).post('/api/public/customer/login').send({ email: EMAIL_B, password: PW }).expect(200);
  const ref = lg.body.data.refresh;
  await request(app).post('/api/public/customer/logout').send({ refresh: ref }).expect(200);
  await request(app).post('/api/public/customer/refresh').send({ refresh: ref }).expect(401);
});

// ---------------------------------------------------------------------------
// h) V20 hardening: pickup fee = 0, CSRF cookie, dang ky dong thoi, quen mat khau
// ---------------------------------------------------------------------------

test('h1: pickup LUON phi giao = 0 du client gui shipping_method standard/express', async () => {
  const items = [{ sku: 'BANH-01', qty: 1 }];
  for (const m of ['standard', 'express', undefined]) {
    const q = await request(app).post('/api/public/orders/quote')
      .send({ items, delivery_type: 'pickup', ...(m ? { shipping_method: m } : {}) }).expect(200);
    assert.equal(Number(q.body.data.shipping.fee), 0, 'pickup phai 0 phi (method=' + m + ')');
  }
  // Delivery van tinh phi tu DB (khong bi no).
  const dl = await request(app).post('/api/public/orders/quote')
    .send({ items, delivery_type: 'delivery', shipping_method: 'express' }).expect(200);
  assert.equal(Number(dl.body.data.shipping.fee), 60000);
  // Delivery voi phuong thuc la => 409.
  await request(app).post('/api/public/orders/quote')
    .send({ items, delivery_type: 'delivery', shipping_method: 'khong-ton-tai' }).expect(409).expect(res => assert.equal(res.body.error.code,'SHIPPING_UNAVAILABLE'));
});

test('h2: pickup dat don that => ship_fee = 0 va amount = subtotal - discount', async () => {
  const phone = '0977' + String(S).slice(-6);
  await (await checkoutRequest('KH Pickup',phone,null,{shipping_method:'express'})).send().expect(400);
  const r = await (await checkoutRequest('KH Pickup',phone)).send().expect(200);
  const d = r.body.data;
  assert.equal(Number(d.ship_fee), 0, 'pickup khong thu phi giao');
  assert.equal(Number(d.amount), Number(d.subtotal) - Number(d.discount));
});

test('h3: mutation bang cookie thieu CSRF => 403; co CSRF => 200', async () => {
  const lg = await request(app).post('/api/public/customer/login').send({ email: EMAIL_B, password: PW }).expect(200);
  const cookies = lg.headers['set-cookie'] || [];
  const csrf = String((cookies.find((c) => c.startsWith('cust_csrf=')) || '').split(';')[0].split('=')[1] || '');
  assert.ok(csrf, 'cookie csrf duoc phat');
  // Cookie phien nhung KHONG co header CSRF => bi tu choi.
  await request(app).patch('/api/public/customer/me').set('Cookie', cookies.join('; ')).send({ name: 'X' }).expect(403);
  // Du header dung => thanh cong.
  await request(app).patch('/api/public/customer/me').set('Cookie', cookies.join('; ')).set('X-CSRF-Token', csrf).send({ name: 'KH B' }).expect(200);
});

test('h4: dang ky DONG THOI cung email => khong 500, khong tao trung, khong tiet lo', async () => {
  const em = `race${S}@example.com`;
  const body = { name: 'Race', email: em, password: PW };
  const rs = await Promise.all([1, 2, 3].map(() => request(app).post('/api/public/customer/register').send(body)));
  for (const r of rs) assert.equal(r.status, 200, 'khong duoc 500: ' + JSON.stringify(r.body));
  const again = await request(app).post('/api/public/customer/register').send(body).expect(200);
  for (const result of rs) assert.deepEqual(result.body.data,again.body.data);
  assert.deepEqual(Object.keys(again.body.data),['message']);
  const n = await get('SELECT COUNT(*) n FROM customer_accounts WHERE lower(email)=?', [em]);
  assert.equal(Number(n.n), 1, 'khong tao tai khoan trung');
});

test('h5: quen mat khau: token dai + chi luu hash + dung 1 lan + thu hoi phien', async () => {
  const em = `reset${S}@example.com`;
  await request(app).post('/api/public/customer/register').send({ name: 'R', email: em, password: PW }).expect(200);
  const lg = await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(200);
  const refresh = lg.headers['set-cookie'].find((c) => c.startsWith('cust_refresh='));
  const csrf = String((lg.headers['set-cookie'].find((c) => c.startsWith('cust_csrf=')) || '').split(';')[0].split('=')[1] || '');

  const prevReveal = process.env.CUSTOMER_RESET_REVEAL;
  process.env.CUSTOMER_RESET_REVEAL = '1';
  // Provider that chua cau hinh trong repo => gia lap ADAPTER (khong gia lap "da gui"):
  // kiem tra dung hop dong {sent:true} ma code yeu cau truoc khi coi la da gui.
  const mp = require('../src/common/message-provider');
  const origEmailCfg = mp.emailConfig; const origSendEmail = mp.sendEmail;
  mp.emailConfig = () => ({ url: 'http://stub', key: 'k', from: 'a@b.c', configured: true });
  mp.sendEmail = async () => ({ sent: true, channel: 'email', status: 200, reason: null });
  let fg;
  try {
    fg = await request(app).post('/api/public/customer/forgot-password')
      .set('Cookie', [refresh, 'cust_csrf=' + csrf].join('; ')).set('X-CSRF-Token', csrf).send({ email: em }).expect(200);
  } finally {
    mp.emailConfig = origEmailCfg; mp.sendEmail = origSendEmail;
    if (prevReveal === undefined) delete process.env.CUSTOMER_RESET_REVEAL; else process.env.CUSTOMER_RESET_REVEAL = prevReveal;
  }
  const tok = fg.body.data.dev_reset_token;
  assert.ok(tok && tok.length >= 48, 'token du dai, khong phai 6 ky tu: ' + tok);
  // Chi luu hash: token goc KHONG xuat hien trong DB.
  const row = await get('SELECT * FROM customer_password_resets WHERE token_hash=?', [require('../src/public/customer-iam').hashToken(tok)]);
  assert.ok(row, 'luu hash cua token');
  assert.notEqual(row.token_hash, tok);

  await request(app).post('/api/public/customer/reset-password').send({ token: tok, password: 'MatKhauMoi1' }).expect(200);
  // Replay token da dung => tu choi.
  await request(app).post('/api/public/customer/reset-password').send({ token: tok, password: 'MatKhauMoi2' }).expect(400);
  // Moi phien cu bi thu hoi (gui kem CSRF hop le de phan biet 401 voi 403).
  await request(app).post('/api/public/customer/refresh')
    .set('Cookie', [refresh, 'cust_csrf=' + csrf].join('; ')).set('X-CSRF-Token', csrf).expect(401);
  // Mat khau cu khong con dung; mat khau moi dung.
  await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(401);
  await request(app).post('/api/public/customer/login').send({ email: em, password: 'MatKhauMoi1' }).expect(200);
});

test('V31 concurrent reset requests retain the shared quota and password change invalidates the last link', async t => {
  const iam = require('../src/public/customer-iam');
  const mp = require('../src/common/message-provider');
  const email = `quota${S}@example.com`;
  const { id } = await iam.register({ email, name:'Quota', password:PW });
  const sent = [];
  t.mock.method(mp, 'emailConfig', () => ({ configured:true }));
  t.mock.method(mp, 'sendEmail', async ({ text }) => {
    sent.push(text.match(/token=([a-f0-9]{64})/)[1]);
    return { sent:true, channel:'email' };
  });
  await Promise.all(Array.from({ length:5 }, () => iam.requestPasswordReset(email)));
  assert.equal(sent.length, 3);
  const live = await all('SELECT token_hash FROM customer_password_resets WHERE account_id=? AND used_at IS NULL', [id]);
  assert.equal(live.length, 1);
  const token = sent.find(value => iam.hashToken(value) === live[0].token_hash);
  assert.ok(token);
  await iam.changePassword(id, PW, 'Changed-Password9');
  await assert.rejects(iam.resetPassword(token, 'Other-Password9'), { code:'AUTH' });
});

test('h6: optional customer auth: token het hieu luc / auth_version cu KHONG gan vao don', async () => {
  const attempt = await checkoutRequest('Guest','0966'+String(S).slice(-6));
  await attempt.send().set('Authorization','Bearer token-khong-hop-le').expect(401);
  assert.equal(await get('SELECT id FROM orders WHERE idempotency_key=?',[attempt.key]),null);
  const r = await attempt.send().expect(200);
  const row = await get('SELECT * FROM orders WHERE id=?', [r.body.data.id]);
  assert.equal(row.customer_account_id, null, 'guest checkout van chay, khong gan tai khoan gia');
});

test('h7: khong co provider => KHONG tuyen bo da gui va token khong duoc song sot', async () => {
  const em = `noprov${S}@example.com`;
  await request(app).post('/api/public/customer/register').send({ name: 'N', email: em, password: PW }).expect(200);
  const lg = await request(app).post('/api/public/customer/login').send({ email: em, password: PW }).expect(200);
  const csrf = String((lg.headers['set-cookie'].find((c) => c.startsWith('cust_csrf=')) || '').split(';')[0].split('=')[1] || '');
  const savedUrl = process.env.EMAIL_PROVIDER_URL; const savedKey = process.env.EMAIL_PROVIDER_KEY;
  const savedSmsUrl = process.env.SMS_PROVIDER_URL; const savedSmsKey = process.env.SMS_PROVIDER_KEY;
  delete process.env.EMAIL_PROVIDER_URL; delete process.env.EMAIL_PROVIDER_KEY;
  delete process.env.SMS_PROVIDER_URL; delete process.env.SMS_PROVIDER_KEY;
  let r;
  try {
    r = await request(app).post('/api/public/customer/forgot-password')
      .set('Cookie', 'cust_csrf=' + csrf).set('X-CSRF-Token', csrf).send({ email: em }).expect(200);
  } finally {
    if (savedUrl !== undefined) process.env.EMAIL_PROVIDER_URL = savedUrl;
    if (savedKey !== undefined) process.env.EMAIL_PROVIDER_KEY = savedKey;
    if (savedSmsUrl !== undefined) process.env.SMS_PROVIDER_URL = savedSmsUrl;
    if (savedSmsKey !== undefined) process.env.SMS_PROVIDER_KEY = savedSmsKey;
  }
  // Khong co provider => khong tra token, va khong con token hop le nao trong DB.
  assert.equal(r.body.data.dev_reset_token, undefined, 'khong duoc tuyen bo da gui khi chua gui duoc');
  const acc = await get('SELECT id FROM customer_accounts WHERE lower(email)=?', [em]);
  const rows = await get('SELECT COUNT(*) n FROM customer_password_resets WHERE account_id=? AND used_at IS NULL', [acc.id]);
  assert.equal(Number(rows.n), 0, 'token khong gui duoc phai bi xoa');
});
