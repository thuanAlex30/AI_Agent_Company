// l13-agent-order-code.test.js — [L13] phia agent: cau tra loi cong no cho khach
// phai dung MA DON va "đ", khong in id noi bo.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const cskh = require('../src/brain/cskh');

test('l13e: buildDebtContext tra order_code, khong chi order_id', async () => {
  // gia lap conn: chi can query tra ve dong co order_code.
  const fakeConn = {
    query: async (sql, params) => {
      assert.ok(/LEFT JOIN orders/i.test(sql), 'phai join orders de lay ma don: ' + sql);
      assert.ok(/order_code/i.test(sql), 'phai select order_code');
      return [{ id: 1, order_id: 42, order_code: 'DHW-ABC123', amount: 1000000, paid: 200000, due_date: '2026-12-01', status: 'overdue' }];
    },
  };
  const ctx = await cskh.buildDebtContext(fakeConn, { id: 7 });
  assert.equal(ctx.debts[0].order_code, 'DHW-ABC123');
  assert.equal(ctx.debts[0].remain, 800000);
});

test('l13f: cau tra loi cong no dung "đ" va ma don', async () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'brain', 'cskh.js'), 'utf8');
  assert.equal(/remain\.toLocaleString\('vi-VN'\)\}d\./.test(src), false, 'khong duoc dung "d" sau so tien');
  assert.ok(/d\.order_code/.test(src), 'phai in order_code, khong phai order_id');
});
