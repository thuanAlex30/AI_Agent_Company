// pii-log.test.js — khong ro ri PII qua log + khong ro ri qua cache.
//
// Lop bao ve cuoi cung: du nguoi viet code co lo truyen `contact`/`phone` vao
// logger, tang log VAN phai che. File nay khoa hop dong do lai.
const test = require('node:test');
const assert = require('node:assert/strict');
const logger = require('../src/common/logger');
const { redactMeta } = logger;

test('logger: che khoa PII theo ten truong', () => {
  const out = redactMeta({
    contact: '0901234567', phone: '0901234567', email: 'khach@example.com',
    password: 'SuperSecret123', token: 'abc123def456', authorization: 'Bearer xyz',
  });
  for (const k of ['contact', 'phone', 'email', 'password', 'token', 'authorization']) {
    assert.ok(String(out[k]).includes('***'), `${k} phai bi che`);
    assert.ok(!String(out[k]).includes('0901234567'), `${k} khong duoc lo gia tri goc`);
    assert.ok(!String(out[k]).includes('SuperSecret123'));
  }
});

test('logger: che PII long trong chuoi (thong bao loi)', () => {
  assert.equal(redactMeta({ msg: 'khach 0912345678 goi' }).msg, 'khach ***PHONE*** goi');
  assert.equal(redactMeta({ msg: 'gui toi a.b@x.com' }).msg, 'gui toi ***EMAIL***');
  // So dien thoai co dau phan cach van bi che.
  assert.equal(redactMeta({ msg: 'goi 035.123.4567 nhe' }).msg, 'goi ***PHONE*** nhe');
  // Dau +84.
  assert.equal(redactMeta({ msg: 'SDT +84912345678' }).msg, 'SDT ***PHONE***');
});

test('logger: KHONG che nham ma nghiep vu', () => {
  // Ma don/PO/ticket la chuoi so-va-chu; che nham se lam log vo dung.
  const codes = [
    'DH0123456789', 'POA7-1797074075292', 'TCK-0001234567',
    'DHW-ABCDEF-G', 'LK-23456789-X',
  ];
  for (const c of codes) {
    assert.equal(redactMeta({ msg: `ma ${c}` }).msg, `ma ${c}`, `khong duoc che ${c}`);
  }
  // So binh thuong (khong phai SĐT) giu nguyen.
  assert.equal(redactMeta({ msg: 'order 12345678 ok' }).msg, 'order 12345678 ok');
  assert.equal(redactMeta({ amount: 1234567890 }).amount, 1234567890);
});

test('logger: giu nguyen du lieu debug hop le', () => {
  const input = {
    order_code: 'DHW-ABCDEF-G', amount: 150000, status: 'paid',
    customer_id: 42, created_at: '2026-12-12T10:00:00Z', ok: true, count: 7,
  };
  const out = redactMeta(input);
  assert.deepEqual(out, input, 'khong duoc thay doi du lieu khong phai PII');
});

test('logger: che PII long sau (object nested)', () => {
  const nested = { phone: '0901234567', note: 'ok' };
  const out = redactMeta({ payload: nested, context: nested });
  assert.equal(out.payload, '***', 'raw payload must not be logged');
  assert.ok(String(out.context.phone).includes('***'), 'phai che PII trong object nested');
  assert.equal(out.context.note, 'ok');
});

test('logger: dong log thuc su khong chua PII', () => {
  // Bat console.warn de kiem tra output that (khong chi ham redact).
  const orig = console.warn;
  let captured = '';
  console.warn = (s) => { captured += s; };
  try {
    logger.warn('tra cuu that bai', { contact: '0901234567', email: 'a@b.com', code: 'DHW-ABCDEF-G' });
  } finally { console.warn = orig; }
  assert.ok(!captured.includes('0901234567'), 'log khong duoc chua SĐT goc');
  assert.ok(!captured.includes('a@b.com'), 'log khong duoc chua email goc');
  assert.ok(captured.includes('DHW-ABCDEF-G'), 'van phai giu ma don de debug');
  assert.ok(captured.includes('tra cuu that bai'), 'van phai giu message');
});

test('lookup: response rieng tu phai cam cache o MOI truong hop', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'lookup.js'), 'utf8');
  // Ca nhanh 404 lan nhanh 200 deu phai dat header no-store.
  const count = (src.match(/no-store, no-cache, must-revalidate, private/g) || []).length;
  assert.ok(count >= 2, `ca 200 va 404 deu phai cam cache (thay ${count} lan)`);
});

test('security: CORS phai cho phep header tra cuu (neu khong trinh duyet chan)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'common', 'security.js'), 'utf8');
  assert.ok(/allowedHeaders[\s\S]{0,200}X-Contact/.test(src), 'CORS phai khai bao X-Contact');
  assert.ok(/allowedHeaders[\s\S]{0,200}X-Lookup-Token/.test(src), 'CORS phai khai bao X-Lookup-Token');
});

test('shutdown: dong SSE TRUOC khi dong server (neu khong se treo toi het han)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
  const closeAllPos = src.indexOf("require('./common/notify-hub').closeAll()");
  const serverClosePos = src.indexOf('server.close(async () => {');
  assert.ok(closeAllPos > 0, 'phai goi closeAll khi shutdown');
  assert.ok(serverClosePos > 0, 'phai goi server.close');
  assert.ok(closeAllPos < serverClosePos,
    'closeAll phai chay TRUOC server.close (neu nam trong callback se treo vi SSE khong tu dong)');
  assert.ok(/closeAllConnections/.test(src), 'phai co buoc dong cuong buc ket noi con lai');
});
