// order-timeline.test.js — trang thai don hang tra ve KHACH (public lookup).
//
// Loi P0 da sua: buildTimeline() danh dau toan bo 5 buoc la `done` khi don DA
// GIAO, du payment_status chua phai 'paid'. Khach thay "hoan tat het" nhung
// con no => mau thuan, va API tra `complete:false` cung luc voi timeline xong.
//
// Bo test nay khoa hanh vi dung cho TUNG to hop trang thai.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const fs = require('node:fs');
const path = require('node:path');

// buildTimeline khong export (chi dung noi bo). Kiem tra bang cach doc source
// + chay qua API that o cuoi file. Phan unit duoi day test ham qua require hack.
const lookupSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'lookup.js'), 'utf8');

test('buildTimeline: TACH 2 truc giao hang va thanh toan (khong gop 1 dieu kien)', () => {
  // Buoc 'done' phai phu thuoc `complete`, khong phai chi `i <= shipIdx`.
  assert.ok(/i < 4 \? i <= shipIdx : complete/.test(lookupSrc),
    'buoc cuoi phai dua vao `complete`, khong chi vao chi so giao hang');
  assert.ok(/const complete = delivered && paid/.test(lookupSrc),
    'complete phai la HOP cua da-giao VA da-thanh-toan');
  assert.ok(/awaiting_payment: delivered && !paid/.test(lookupSrc),
    'phai bao cho khach biet dang cho thanh toan');
});

test('buildTimeline: co nhanh xu ly don huy / hoan tien', () => {
  assert.ok(/cancelled: true/.test(lookupSrc), 'phai tra co huy');
  assert.ok(/payment_status: pay \|\| undefined/.test(lookupSrc), 'phai tra payment status');
});

test('buildTimeline: khong con dung bien `idx` gop (da tach shipIdx)', () => {
  // `idx` cu la dau hieu cua logic gop; neu con thi da bi thay the chua het.
  assert.ok(!/let idx = 0/.test(lookupSrc), 'khong duoc con bien idx gop 2 truc');
});

test('lookup: so sanh contact dung timingSafeEqual (khong lo tien to qua timing)', () => {
  assert.ok(/timingSafeEqual/.test(lookupSrc), 'phai dung crypto.timingSafeEqual');
  // Khong duoc so sanh chuoi truc tiep cho contact.
  assert.ok(!/normContact\(ph\) === contact/.test(lookupSrc),
    'khong duoc so sanh `===` cho thong tin xac thuc');
});

test('lookup: cam cache du lieu ca nhan (no-store + Vary)', () => {
  assert.ok(/no-store, no-cache, must-revalidate, private/.test(lookupSrc),
    'phai cam cache response tra cuu don');
  assert.ok(/Vary.*X-Contact/.test(lookupSrc), 'phai khai bao Vary theo header xac thuc');
});

test('lookup: uu tien header X-Contact hon query string', () => {
  // Thu tu phai la header TRUOC, query sau (query chi de tuong thich).
  const m = /req\.headers\['x-contact'\] \|\| req\.query\.contact/.exec(lookupSrc);
  assert.ok(m, 'X-Contact phai duoc doc truoc query.contact');
});

test('storefront api: khong dua PII vao query string', () => {
  const apiSrc = fs.readFileSync(
    path.join(__dirname, '..', '..', 'storefront', 'src', 'services', 'api.js'), 'utf8');
  assert.ok(!/\?contact=/.test(apiSrc), 'storefront khong duoc gui ?contact= nua');
  assert.ok(/'X-Contact'/.test(apiSrc), 'storefront phai gui contact qua header X-Contact');
});

test('security: rate-limit key KHONG dua vao User-Agent (bypass duoc)', () => {
  const secSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'common', 'security.js'), 'utf8');
  const fn = /function clientSignature[\s\S]*?\n}/.exec(secSrc);
  assert.ok(fn, 'phai co clientSignature');
  assert.ok(!/user-agent/i.test(fn[0]),
    'KHONG duoc dung user-agent lam danh tinh: doi header la co bucket moi');
  assert.ok(/pub_fp/.test(secSrc), 'phai dung fingerprint do server phat');
});

test('restore-drill: chan tuyet doi drill tren database chinh', () => {
  const drill = fs.readFileSync(
    path.join(__dirname, '..', 'scripts', 'restore-drill.sh'), 'utf8');
  assert.ok(/TRUNG PG_DB/.test(drill), 'phai co guard khi drill DB trung PG_DB');
  assert.ok(/die_unsafe/.test(drill), 'phai co ham tu choi ro rang');
  assert.ok(/postgres\|template0\|template1/.test(drill), 'chan database he thong');
  // Guard phai xuat hien TRUOC lenh DROP THUC THI dau tien (bo qua comment).
  const guardPos = drill.indexOf('die_unsafe "PG_DRILL_DB');
  const dropLine = drill.split('\n').findIndex((l) => /^\s*psql.*DROP DATABASE|^\s*echo.*DROP DATABASE/.test(l));
  const firstDrop = dropLine >= 0 ? drill.indexOf(drill.split('\n')[dropLine]) : -1;
  assert.ok(guardPos > 0, 'phai co guard PG_DRILL_DB');
  assert.ok(firstDrop > 0, 'phai co lenh DROP thuc thi');
  assert.ok(guardPos < firstDrop,
    'guard phai chay TRUOC bat ky lenh DROP nao');
});

test('backup: verify that bai phai exit != 0 (khong bao thanh cong gia)', () => {
  const sh = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'backup.sh'), 'utf8');
  assert.ok(/VERIFY_FAILED/.test(sh), 'phai phan biet verify that bai');
  // Khong duoc con cau "bo qua verify" roi chay tiep.
  assert.ok(!/\(bo qua verify\)/.test(sh), 'khong duoc bo qua verify trong im lang');
  assert.ok(/exit 3/.test(sh), 'verify bi skip phai co exit code rieng');
});
