// s3s4-chat-auth.test.js — [S3][S4] Kiem chung chat noi bo + x-client-ip.
//
// S4 (xac thuc SDT): truoc day chi can customer_id (so tu tang, doan duoc) la
// chatReply tra so tien cong no, va OTP hard-code '000000'.
// Sau fix: phai khop SDT da luu cua KH (phone field hoac trong message).
// S3 (x-client-ip): agent chi tin header nay khi request kem agent-key hop le;
// khong co key dung thi limiter dung req.ip (chong gia IP de vuot quota).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const svc = require('../src/brain/cskh');
const fs = require('fs');
const path = require('path');
const { get } = require('../src/db');

test('s3s4a: chi biet customer_id (khong SDT) => KHONG tra so tien cong no', async () => {
  const cust = await get("SELECT * FROM customers ORDER BY id LIMIT 1");
  assert.ok(cust, 'can co it nhat 1 KH trong DB test');
  const attempts = [
    { message: 'cong no cua toi bao nhieu?', customer_id: cust.id },
    { message: 'cong no cua toi bao nhieu?', customer_id: cust.id, otp: '000000' },
    { message: 'kiem tra cong no giup toi', customer_id: cust.id, otp: '000000' },
  ];
  for (const a of attempts) {
    const r = await svc.chatReply(null, { ...a, actor: 's3s4-test' });
    assert.ok(!/\d[\d.,]{3,}\s*(đ|d\b)/i.test(String(r.reply || '')),
      `khong duoc lo so tien khi chi co customer_id/otp: ${JSON.stringify(a)} -> ${r.reply}`);
    assert.notEqual(r.intent, 'debt', 'khong duoc vao nhanh debt khi chua xac thuc SDT');
  }
});

test('s3s4b: SDT khong khop KH => khong tra so tien', async () => {
  const r = await svc.chatReply(null, { message: 'cong no cua toi?', phone: '0999999999', actor: 's3s4-test' });
  assert.ok(!/\d[\d.,]{3,}\s*đ/i.test(String(r.reply || '')), r.reply);
});

test('s3s4c: limiter agent chi tin x-client-ip khi kem agent-key hop le', () => {
  const chat = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'chat.js'), 'utf8');
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  // Diem dat keyGenerator cho limiter phai quyet dinh qua ham tin cay co kem
  // agent-key, khong phai dung thang header x-client-ip lam khoa.
  for (const [name, src] of [['routes/chat.js', chat], ['server.js', srv]]) {
    assert.match(src, /trustedClientIp\(req\)/,
      `${name} phai qua trustedClientIp(req) (kiem tra agent-key) truoc khi tin x-client-ip`);
    assert.equal(/keyGenerator:[\s\S]{0,120}headers\[['"]x-client-ip['"]\]/.test(src), false,
      `${name} khong duoc key ngay bang header x-client-ip tho`);
  }
});

test('s3s4d: backend chi gui x-client-ip = clientIp(req) da qua proxy-trust', () => {
  const proxy = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'src', 'public', 'chat.js'), 'utf8');
  assert.match(proxy, /clientIp\(req\)/, 'backend phai lay IP qua clientIp() (proxy-trust), khong doc XFF raw');
  assert.equal(/headers\[.x-forwarded-for.\]/i.test(proxy), false);
});
