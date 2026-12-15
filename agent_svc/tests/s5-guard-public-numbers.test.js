// s5-guard-public-numbers.test.js — [S5] guardPublic chi che DUNG con so vi pham.
//
// Truoc fix: khi cau tra loi co 1 dau hieu nhay cam (vd "ton 118"), regex thay
// MOI cum so trong cau => che ca so tien don hang, so ngay bao hanh, so dien
// thoai... khach khong doc duoc gi. Sau fix: chi che con so thuoc ngu canh
// nhay cam (dung vi tri match), giu nguyen cac so con lai.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const pub = require('../src/brain/public');

test('s5a: chi che so ton kho, giu so tien cua don', () => {
  // Whitelist = nhung so DA XAC MINH tu ngu canh (o day: so tien cua don).
  const g = pub.guardPublic('Don DHW-ABC kg 1234567d, ton 118 ly, bao hanh 12 thang.', new Set([1234567]));
  assert.ok(!/118/.test(g.text), 'so ton kho phai bi che: ' + g.text);
  assert.ok(/1\.?234\.?567/.test(g.text), 'so tien cua don phai giu: ' + g.text);
  assert.ok(/12 thang/.test(g.text), 'so bao hanh phai giu: ' + g.text);
});

test('s5b: khong co ngu canh nhay cam => khong che so nao', () => {
  const src = 'Don DHW-ABC da giao, tong 600000d, da tra 600000d.';
  const g = pub.guardPublic(src, new Set([600000]));
  assert.equal(/\[số liệu nội bộ\]|\[giá nội bộ\]/.test(g.text), false, 'khong duoc che so: ' + g.text);
  assert.ok(/600000/.test(g.text));
});

// Bat bien MOI (P0): so tien KHONG co trong ngu canh khong duoc den tay khach.
// Truoc day chi gan co [CAN-DUYET] va van tra ve con so model bia ra.
test('s5d: so tien ngoai ngu canh bi CHE, khong chi bi gan co', () => {
  const g = pub.guardPublic('Dạ combo hôm nay chỉ 999.000đ ạ.', new Set([100000]));
  assert.ok(!/999/.test(g.text), 'so bia khong duoc lot ra: ' + g.text);
  assert.ok(/\[số chưa xác minh\]/.test(g.text));
  assert.equal(g.needsReview, true);
});

test('s5e: ma don / ngay / SDT / phan tram khong bi coi la so tien', () => {
  const g = pub.guardPublic('Đơn DHW-12345678 giao 2026-12-20, SĐT 0912345678, đã hoàn tất 50%, còn 500.000đ.', new Set([500000]));
  assert.equal(g.needsReview, false, 'khong duoc bao dong gia: ' + JSON.stringify(g));
});

test('s5c: cau hoi ve luong van bi che toan bo so tien', () => {
  const g = pub.guardPublic('Luong thang nay 25000000d cho 12 nhan vien', new Set());
  assert.ok(!/25000000/.test(g.text), 'so luong phai bi che: ' + g.text);
});
