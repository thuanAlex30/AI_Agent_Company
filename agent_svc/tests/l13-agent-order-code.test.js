// l13-agent-order-code.test.js — [L13] phia agent: cau tra loi cong no cho khach
// phai dung MA DON va "đ", khong in id noi bo.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const cskh = require('../src/brain/cskh');

test('l13e: buildDebtContext tra order_code, khong chi order_id', async () => {
  const route = require('fs').readFileSync(require('path').resolve(__dirname,'../../backend/src/routes/helpdesk.js'),'utf8');
  assert.match(route, /LEFT JOIN orders o ON o.id=d.order_id AND o.customer_id=d.customer_id/);
  assert.match(route, /o.code AS order_code/);
  const summary = { customer_id:7, count:1, total:800000,
    debts:[{order_id:42, order_code:'DHW-ABC123', remain:800000, due_date:'2026-12-01'}] };
  assert.equal(cskh.buildDebtContext(8, summary), null);
  assert.equal(cskh.buildDebtContext(7, {...summary,total:900000}), null);
  const ctx = cskh.buildDebtContext(7, summary);
  assert.equal(ctx.debts[0].order_id, undefined);
  assert.equal(ctx.debts[0].order_code, 'DHW-ABC123');
  assert.equal(ctx.debts[0].remain, 800000);
});

test('l13f: cau tra loi cong no dung "đ" va ma don', async () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'brain', 'cskh.js'), 'utf8');
  assert.equal(/remain\.toLocaleString\('vi-VN'\)\}d\./.test(src), false, 'khong duoc dung "d" sau so tien');
  assert.ok(/d\.order_code/.test(src), 'phai in order_code, khong phai order_id');
});
