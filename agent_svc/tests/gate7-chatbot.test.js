// gate7-chatbot.test.js — PHASE 7 (GATE 7): B12, D10.
//
//   g7-1 (B12): "chat luong"/"so luong" KHONG bi coi la hoi luong (khong tu choi, khong ticket).
//   g7-2 (B12): hoi luong THAT thi van tu choi + khong leak so.
//   g7-3 (B12): guardPublic khong thay so trong cau tra loi khi khong co luong.
//   g7-4 (D10): xac thuc contact dung chung ngu nghia (bo khoang trang, hoa/thuong).
//   g7-5 (D10): trang thai hien thi cho khach KHONG tra enum noi bo.
//   g7-6 (B12): khong con nhanh chet (moi return trong publicChatReply deu reachable duoc ve ly thuyet
//               => kiem tra khong co 2 nhanh cung regex y het nhau).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const pub = require('../src/brain/public');
const cskh = require('../src/brain/cskh');

test('g7-1: chat luong / so luong khong bi coi la hoi luong (B12)', async () => {
  for (const q of ['chat luong san pham the nao?', 'so luong toi thieu khi dat hang?', 'ly ca phe chat luong khong?']) {
    assert.equal(cskh.isSalaryAsk(require('../src/db').norm(q)), false, 'khong phai hoi luong: ' + q);
  }
  // Khong bi tu choi kieu "khong cung cap" va khong tao ticket chi vi chu "luong"
  const r = await pub.publicChatReply(null, { message: 'chat luong san pham the nao?' });
  assert.ok(!/không cung cấp/i.test(r.reply), 'khong duoc tu choi cau hoi ve chat luong: ' + r.reply);
});

test('g7-2: hoi luong that van bi chan (B12)', async () => {
  const norm = require('../src/db').norm;
  for (const q of ['luong nhan vien bao nhieu?', 'bang luong thang nay', 'muc luong cua quan ly', 'salary cua em']) {
    assert.equal(cskh.isSalaryAsk(norm(q)), true, 'phai coi la hoi luong: ' + q);
  }
  const r = await pub.publicChatReply(null, { message: 'luong nhan vien bao nhieu?' });
  assert.equal(r.createTicket, true, 'hoi luong that => chuyen CSKH');
  assert.ok(!/\d{5,}/.test(r.reply), 'khong leak so: ' + r.reply);
});

test('g7-3: guardPublic che so noi bo khi co luong (B12)', async () => {
  const g = pub.guardPublic('Luong thang nay 25000000d cho 12 nhan vien', new Set());
  assert.ok(g.needsReview);
  assert.ok(!/25000000/.test(g.text), 'so luong phai bi che: ' + g.text);
  assert.ok(/\[giá nội bộ\]/.test(g.text));
  // "chat luong 5 sao" khong bi che so
  const g2 = pub.guardPublic('San pham chat luong 5 sao', new Set());
  assert.ok(/5 sao/.test(g2.text), 'khong duoc che so cua "chat luong": ' + g2.text);
});

test('g7-4: xac thuc contact dung chung ngu nghia voi backend (D10)', async () => {
  // Backend normContact: trim + lowercase + bo moi khoang trang.
  assert.equal(pub.normContact(' 0912 345 678 '), '0912345678');
  assert.equal(pub.normContact('A@B.COM'), 'a@b.com');
  assert.equal(pub.sameContact('0912 345 678', '0912345678'), true, 'khach go co dau cach phai khop');
  assert.equal(pub.sameContact('0912345678', '0912345679'), false);
  assert.equal(pub.sameContact('', ''), false, 'rong khong bao gio khop');
  // Ngu nghia phai GIONG backend (cung cong thuc).
  const fs = require('fs');
  const path = require('path');
  const be = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'src', 'public', 'lookup.js'), 'utf8');
  assert.match(be, /trim\(\)\.toLowerCase\(\)\.replace\(\/\\s\+\/g, ''\)/, 'backend normContact khong doi');
});

test('g7-5: trang thai hien thi cho khach khong la enum noi bo (D10)', async () => {
  const cases = [
    [{ fulfillment_status: 'pending_approval', payment_status: 'unpaid' }, /chờ duyệt/i],
    [{ fulfillment_status: 'delivered', payment_status: 'paid' }, /đã giao/i],
    [{ fulfillment_status: 'cancelled', payment_status: 'unpaid' }, /đã hủy/i],
    [{ fulfillment_status: 'in_progress', payment_status: 'partial' }, /đang làm hàng/i],
  ];
  for (const [row, re] of cases) {
    const lbl = pub.statusLabel(row);
    assert.match(lbl, re, JSON.stringify(row) + ' -> ' + lbl);
    assert.doesNotMatch(lbl, /pending_approval|in_progress|unpaid|fulfillment|payment_status/, 'khong duoc lo enum: ' + lbl);
  }
});

test('g7-6: khong con nhanh chet lap regex trong publicChatReply (B12)', async () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'brain', 'public.js'), 'utf8');
  // Gom cac dieu kien `if (/.../.test(n) ...)` cua cac nhanh som (0x) va tim regex trung lap.
  const conds = [...src.matchAll(/if \(\/\(([^)]*)\)\/\.test\(n\)/g)].map((m) => m[1]);
  const seen = new Map();
  for (const c of conds) {
    if (seen.has(c)) assert.fail('nhanh trung regex (code chet): /' + c + '/');
    seen.set(c, true);
  }
});
