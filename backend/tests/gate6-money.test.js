// gate6-money.test.js — PHASE 6 (GATE 6): A8, A9, A10, A11.
//
//   g6-1 (A8): khong thu tien tren cong no da huy / da tra du.
//   g6-2 (A8): hoan tien mo lai trang thai (done -> open qua quy trinh hoan don).
//   g6-3 (A8): huy don KHONG ghi de cong no da tra du, KHONG dung toi payable.
//   g6-4 (A9): reconcile khong sup ca lan chay khi 1 giao dich loi.
//   g6-5 (A10): classifyDebts khong coi cancelled la overdue; co aging 30/60/90.
//   g6-6 (A11): ma don/khach/ticket khong dua vao dong ho, co checksum.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { get, run, query } = require('../src/common/db');
const financeService = require('../src/modules/finance/service');
const codes = require('../src/common/codes');

const S = Date.now();

async function mkCustomer(suffix) {
  const code = `KHG6-${suffix}-${S}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0')]);
  return get('SELECT * FROM customers WHERE code=?', [code]);
}

test('g6-1: khong thu tien tren cong no da huy / da tra du (A8)', async () => {
  const c = await mkCustomer('A');
  const d = await financeService.createReceivable(null, { customer_id: c.id, amount: 1000000, created_by: null });
  await run("UPDATE debts SET status='cancelled' WHERE id=?", [d.id]);
  await assert.rejects(
    () => financeService.recordPayment(null, { debt_id: d.id, amount: 100000, method: 'cash', actor: 'test' }),
    (e) => e.status === 400 && /da huy/i.test(e.message)
  );
  // Tra du bang payment that (khong UPDATE truc tiep => giu bat bien I1 paid = SUM(payments)).
  // Cong no da tra du: dung cong no KHAC (cong no tren da bi huy).
  const c2 = await mkCustomer('A2');
  const d2 = await financeService.createReceivable(null, { customer_id: c2.id, amount: 1000000, created_by: null });
  await financeService.recordPayment(null, { debt_id: d2.id, amount: 1000000, method: 'cash', actor: 'test' });
  const cur = await get('SELECT * FROM debts WHERE id=?', [d2.id]);
  assert.equal(cur.status, 'done');
  await assert.rejects(
    () => financeService.recordPayment(null, { debt_id: d2.id, amount: 100000, method: 'cash', actor: 'test' }),
    (e) => e.status === 400 && /tra du/i.test(e.message)
  );
});

test('g6-2: hoan tien mo lai trang thai cong no (A8)', async () => {
  const c = await mkCustomer('B');
  await run("INSERT INTO orders(code,customer_id,amount,status,order_date) VALUES(?,?,?,'pending',date('now'))", [`G6-B-${S}`, c.id, 500000]);
  const o = await get('SELECT * FROM orders WHERE code=?', [`G6-B-${S}`]);
  const d = await financeService.createReceivable(null, { order_id: o.id, customer_id: c.id, amount: 500000, created_by: null });
  await financeService.recordPayment(null, { debt_id: d.id, amount: 500000, method: 'cash', actor: 'test' });
  let cur = await get('SELECT * FROM debts WHERE id=?', [d.id]);
  assert.equal(cur.status, 'done');
  assert.throws(() => financeService.recordPayment(null, { debt_id: d.id, amount: -200000, method: 'cash', actor: 'test' }), {code:'VALIDATION'});
  assert.equal(Number((await get('SELECT paid FROM debts WHERE id=?', [d.id])).paid), 500000);
  await require('../src/modules/sales/service').refundOrder(null, o.id, 'test');
  cur = await get('SELECT * FROM debts WHERE id=?', [d.id]);
  assert.equal(Number(cur.paid), 0);
  assert.equal(Number((await get('SELECT SUM(amount) total FROM payments WHERE debt_id=?',[d.id])).total), 0);
  assert.notEqual(cur.status, 'done', 'hoan tien phai mo lai trang thai');
});

test('g6-3: huy don khong ghi de cong no da tra du, khong dung payable (A8)', async () => {
  const c = await mkCustomer('C');
  // 1 don voi 2 cong no: 1 phai thu da tra du + 1 phai tra
  await run("INSERT INTO orders(code,customer_id,amount,status,order_date) VALUES(?,?,?,'pending',date('now'))", [`G6-ORD-${S}`, c.id, 1000000]);
  const o = await get('SELECT * FROM orders WHERE code=?', [`G6-ORD-${S}`]);
  const paidDebt = await financeService.createReceivable(null, { customer_id: c.id, order_id: o.id, amount: 300000, created_by: null });
  await financeService.recordPayment(null, { debt_id: paidDebt.id, order_id: o.id, amount: 300000, method: 'cash', actor: 'test' });
  const payable = await financeService.createPayable(null, { order_id: o.id, amount: 200000, created_by: null });
  await financeService.markDebtCancelled(null, o.id, 'test');
  const afterPaid = await get('SELECT * FROM debts WHERE id=?', [paidDebt.id]);
  assert.equal(afterPaid.status, 'done', 'cong no da tra du khong duoc bi ghi de thanh cancelled');
  const afterPayable = await get('SELECT * FROM debts WHERE id=?', [payable.id]);
  assert.equal(afterPayable.status, 'open', 'khong duoc huy cong no phai tra cua don');
});

test('g6-4: reconcile khong sup ca lan chay khi 1 giao dich loi (A9)', async () => {
  const fn = financeService.runReconciliation;
  assert.equal(typeof fn, 'function');
  // Chay that voi 1 giao dich unmatched khong khop gi => khong throw.
  await run("INSERT INTO transactions(trans_date,amount,content,bank_ref,status) VALUES(date('now'),123457,'Khong khop ai',?,'unmatched')", [`G6-NOMATCH-${S}`]);
  const r = await fn(null);
  assert.equal(typeof r.matched, 'number');
  assert.ok(Array.isArray(r.unmatched), 'unmatched phai la mang chi tiet');
});

test('unsafe debt balances never round into a paid bucket or reminder', () => {
  const debt = { amount:'9007199254740993', paid:'9007199254740992' };
  assert.throws(() => financeService.classifyDebts([debt]), { code:'CONFLICT' });
  assert.throws(() => financeService.buildReminderMessage(debt), { code:'CONFLICT' });
  for (const paid of [null, -1, 101]) {
    assert.throws(() => financeService.classifyDebts([{ amount: 100, paid }]), { code: 'CONFLICT' });
  }
});

test('g6-5: classifyDebts khong coi cancelled la overdue, co aging 30/60/90 (A10)', async () => {
  const today = '2026-12-10';
  const rows = [
    { id: 1, amount: 100, paid: 0, due_date: '2026-01-01', status: 'cancelled' },
    { id: 2, amount: 100, paid: 0, due_date: '2026-12-01', status: 'open' },  // 9 ngay
    { id: 3, amount: 100, paid: 0, due_date: '2026-10-01', status: 'open' },  // 70 ngay
    { id: 4, amount: 100, paid: 0, due_date: '2026-06-01', status: 'open' },  // >90
    { id: 5, amount: 100, paid: 100, due_date: '2026-01-01', status: 'done' },
    { id: 6, amount: 100, paid: 0, due_date: '2027-01-01', status: 'open' },
  ];
  const out = financeService.classifyDebts(rows, today);
  const by = Object.fromEntries(out.map((r) => [r.id, r.bucket]));
  assert.equal(by[1], 'cancelled', 'cancelled khong duoc la overdue');
  assert.equal(by[2], 'overdue');
  assert.equal(by[3], 'overdue_60');
  assert.equal(by[4], 'overdue_90');
  assert.equal(by[5], 'paid');
  assert.equal(by[6], 'current');
});

test('g6-6: ma nghiep vu khong dua vao dong ho, co checksum (A11)', async () => {
  // 2 ma tao gan nhau khong trung va khong suy duoc tu nhau
  const a = codes.newBusinessCode('DHW', 8);
  const b = codes.newBusinessCode('DHW', 8);
  assert.notEqual(a, b);
  assert.match(a, /^DHW-[A-Z0-9]{8}-[A-Z0-9]$/);
  assert.ok(codes.isValidBusinessCode(a), 'checksum phai dung');
  // Go sai 1 ky tu => checksum phat hien
  const bad = a.slice(0, 5) + (a[5] === 'A' ? 'B' : 'A') + a.slice(6);
  assert.equal(codes.isValidBusinessCode(bad), false, 'phai bat duoc ma go sai');
  // lookup_code tach rieng khoi ma don
  const lk = codes.newLookupCode();
  assert.ok(lk.startsWith('LK-'));
  assert.notEqual(lk, a);
  // Khong con ma dua vao Date.now trong duong tao don/khach public
  const fs = require('fs');
  const path = require('path');
  const pub = fs.readFileSync(path.join(__dirname, '..', 'src', 'public', 'orders.js'), 'utf8');
  assert.doesNotMatch(pub, /Date\.now\(\)\)\.slice/, 'khong duoc sinh ma bang Date.now().slice');
});
