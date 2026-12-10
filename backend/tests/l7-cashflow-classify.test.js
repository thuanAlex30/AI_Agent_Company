// l7-cashflow-classify.test.js — [L7] thu/chi phan loai theo loai cong no.
//
// Truoc fix: moi payment co debt_id bi tinh la "thu" (ke ca tra nha cung cap),
// va payment cho expense khong co debt_id bi bo qua khoi "thu" nhung "chi" chi
// dem expense_id => tra cong no phai tra KHONG vao chi.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');

const S = Date.now();

test('l7a: financeKpis thu = receivable, chi = payable', async () => {
  const before = await financeService.financeKpis(null);
  const code = `KHL7-${S}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '0900000001']);
  const c = await get('SELECT * FROM customers WHERE code=?', [code]);
  const dAr = await financeService.createReceivable(null, { customer_id: c.id, amount: 1000000, created_by: null });
  await financeService.recordPayment(null, { debt_id: dAr.id, amount: 400000, method: 'cash', actor: 'test' });
  const dAp = await financeService.createPayable(null, { amount: 700000, created_by: null, note: `L7 payable ${S}` });
  await financeService.recordPayment(null, { debt_id: dAp.id, amount: 300000, method: 'cash', actor: 'test' });
  const after = await financeService.financeKpis(null);
  assert.equal(Number(after.thu) - Number(before.thu), 400000, 'thu chi tinh payments gan debt receivable');
  assert.equal(Number(after.chi) - Number(before.chi), 300000, 'chi tinh payments gan debt payable');
});

test('l7b: cashflow cung phan loai do (thu/chi theo loai cong no)', async () => {
  const rows = await financeService.cashflow(null);
  assert.ok(Array.isArray(rows) && rows.length > 0, 'cashflow phai co du lieu');
  const sumThu = rows.reduce((s, r) => s + Number(r.thu || 0), 0);
  const sumChi = rows.reduce((s, r) => s + Number(r.chi || 0), 0);
  const pay = await get(`SELECT
    COALESCE(SUM(CASE WHEN p.debt_id IS NOT NULL AND d.type='receivable' THEN p.amount ELSE 0 END),0) thu,
    COALESCE(SUM(CASE WHEN p.expense_id IS NOT NULL OR d.type='payable' THEN p.amount ELSE 0 END),0) chi
    FROM payments p LEFT JOIN debts d ON d.id = p.debt_id`);
  assert.equal(Math.round(sumThu), Math.round(Number(pay.thu)), 'cashflow thu khop dinh nghia');
  assert.equal(Math.round(sumChi), Math.round(Number(pay.chi)), 'cashflow chi khop dinh nghia');
});
