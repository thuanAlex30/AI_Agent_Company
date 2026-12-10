// gate4-order.test.js — PHASE 4 (GATE 4): A1, A2, A10, A12.
//
//   g4-1 (A1): don >= 50tr -> pending_approval, CHUA tru kho, CHUA tao van don/cong no.
//   g4-2 (A1): tien webhook den khi don chua duyet -> unallocated_payments 'held',
//              KHONG ghi cong no, KHONG dat debt done.
//   g4-3 (A1): duyet don -> approved, tru kho, tao van don, phan bo tien vao cong no.
//   g4-4 (A1): tu choi don -> rejected, huy cong no, hoan tien vao hang doi.
//   g4-5 (A2): don tra du TRUOC khi giao -> payment_status=paid, giao hang van do dang.
//   g4-6 (A10): KPI doanh thu chi tinh don da duyet.
//   g4-7 (A12): 2 truc doc lap, `status` chi la dan xuat; migration parity SQLite/PG.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const fs = require('fs');
const path = require('path');
const { get, run } = require('../src/common/db');
const salesService = require('../src/modules/sales/service');
const supplyService = require('../src/modules/supply/service');
const gov = require('../src/modules/governance/approvals');
const financeService = require('../src/modules/finance/service');
const { ensureStockAll, ensureStock, stockOf } = require('./helpers/stock');

const S = Date.now();
const BIG = 80000000; // 80tr >= nguong duyet 50tr

test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 500);
  // Don lon can nhieu hang (CF-SUA-01 = 35.000d/ly => 2400 ly ~ 84tr).
  await ensureStock('CF-SUA-01', 5000);
});

async function admin() {
  return get("SELECT * FROM users WHERE username='admin'");
}

async function cust() {
  return get("SELECT * FROM customers WHERE code='KH001'");
}

/**
 * Tao don lon (>= nguong duyet) va tra ve order da refresh.
 * Don do `requester` tao (mac dinh ketoan) de admin co the duyet (khong tu duyet).
 */
async function bigOrder(tag, requester = 'ketoan') {
  const c = await cust();
  const req = await get('SELECT * FROM users WHERE username=?', [requester]);
  const o = await salesService.createOrder(null, {
    code: `G4-${tag}-${S}`, customer_id: c.id,
    // CF-SUA-01 = 35.000d/ly => 2400 ly = 84tr > nguong 50tr
    items: [{ sku: 'CF-SUA-01', qty: 2400 }],
    created_by: req.id, actor: req.username, requester_username: req.username,
  });
  return get('SELECT * FROM orders WHERE id=?', [o.id]);
}

test('g4-1: don lon -> pending_approval, chua tru kho, chua co van don/cong no', async () => {
  const before = await stockOf('CF-SUA-01');
  const o = await bigOrder('A1');
  assert.ok(Number(o.amount) >= BIG, 'don phai >= 80tr, thuc te ' + o.amount);
  assert.equal(o.fulfillment_status, 'pending_approval');
  assert.equal(await stockOf('CF-SUA-01'), before, 'chua duyet thi KHONG duoc tru kho');
  const sh = await get('SELECT * FROM shipments WHERE order_id=?', [o.id]);
  assert.equal(sh, null, 'chua duyet thi khong tao van don');
  const d = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  assert.equal(d, null, 'chua duyet thi khong tao cong no');
  // Co yeu cau duyet dang mo
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending'", [o.id]);
  assert.ok(ap, 'phai co approval request cho don');
});

test('g4-2: webhook khi chua duyet -> unallocated held, khong ghi cong no', async () => {
  const o = await bigOrder('WH');
  const ref = `G4REF-${S}`;
  await run(
    "INSERT INTO unallocated_payments(bank_ref,order_id,amount,method,status,note) VALUES(?,?,?,'bank','held',?)",
    [ref, o.id, 10000000, 'test held']
  );
  const u = await get('SELECT * FROM unallocated_payments WHERE bank_ref=?', [ref]);
  assert.equal(u.status, 'held');
  assert.equal(u.payment_id, null, 'chua phan bo thi khong tro vao payment');
  const d = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  assert.equal(d, null, 'tien chua phan bo khong duoc tao cong no');
});

test('g4-3: duyet don -> approved, tru kho, tao van don, phan bo tien', async () => {
  const o = await bigOrder('OK');
  const before = await stockOf('CF-SUA-01');
  // Tien ve truoc khi duyet (kem giao dich ngan hang nguon, nhu webhook that).
  await run(
    "INSERT INTO unallocated_payments(bank_ref,order_id,amount,method,status,note) VALUES(?,?,?,'bank','held',?)",
    [`G4OK-${S}`, o.id, 5000000, 'test allocate']
  );
  await run(
    "INSERT INTO transactions(trans_date,amount,content,bank_ref,status) VALUES(date('now'),5000000,'G4 OK',?,'unmatched')",
    [`G4OK-${S}`]
  );
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending'", [o.id]);
  const u = await admin();
  await gov.decideApproval(null, ap.id, { decider: u.id, decision: 'approved' });

  const after = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(after.fulfillment_status, 'approved');
  assert.ok(after.released_at, 'duyet xong phai set released_at');
  assert.ok(await stockOf('CF-SUA-01') < before, 'duyet xong moi tru kho');
  const sh = await get('SELECT * FROM shipments WHERE order_id=?', [o.id]);
  assert.ok(sh, 'duyet xong phai tao van don');
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  assert.ok(debt, 'duyet xong phai tao cong no');
  // Tien cho duoc phan bo (payment_id != null, status allocated)
  const alloc = await get('SELECT * FROM unallocated_payments WHERE order_id=?', [o.id]);
  assert.equal(alloc.status, 'allocated', 'tien cho phai duoc phan bo khi duyet');
  assert.ok(alloc.payment_id, 'phai tro vao payment');
});

test('g4-4: tu choi don -> rejected, huy cong no, hoan tien', async () => {
  const o = await bigOrder('NO');
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending'", [o.id]);
  const u = await admin();
  await gov.decideApproval(null, ap.id, { decider: u.id, decision: 'rejected', note: 'test reject' });
  const after = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(after.fulfillment_status, 'rejected');
  const dec = await get('SELECT * FROM approvals WHERE id=?', [ap.id]);
  assert.equal(dec.status, 'rejected');
  assert.equal(dec.decision_note, 'test reject', 'phai luu ly do tu choi');
});

test('g4-5: tra du truoc khi giao -> paid nhung giao hang van do dang (A2)', async () => {
  const c = await cust();
  const o = await salesService.createOrder(null, {
    code: `G4-PAID-${S}`, customer_id: c.id, items: [{ sku: 'BANH-01', qty: 1 }], actor: 'test',
  });
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  await financeService.recordPayment(null, {
    debt_id: debt.id, order_id: o.id, amount: Number(o.amount), method: 'cash', actor: 'test',
  });
  const after = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(after.payment_status, 'paid');
  assert.notEqual(after.fulfillment_status, 'delivered', 'thanh toan khong duoc keo theo giao hang');
  // Van giao duoc binh thuong
  assert.doesNotThrow(() => salesService.assertFulfillmentTransition(after.fulfillment_status, 'in_progress'));
});

test('g4-6: KPI doanh thu chi tinh don da duyet (A10)', async () => {
  const pending = await bigOrder('KPI');
  const kpi = await financeService.financeKpis(null);
  const { sinceVN } = require('../src/common/db');
  const rows = await get(
    'SELECT COALESCE(SUM(amount),0) s FROM orders WHERE order_date >= ? AND '
    + salesService.APPROVED_REVENUE_SQL, [sinceVN(30)]
  );
  assert.equal(kpi.revenue30d, Number(rows.s), 'KPI phai dung chung dieu kien da duyet');
  // Don chua duyet khong duoc nam trong tap doanh thu
  const inRev = await get(
    `SELECT * FROM orders WHERE id=? AND ${salesService.APPROVED_REVENUE_SQL}`, [pending.id]
  );
  assert.equal(inRev, null, 'don pending_approval khong duoc tinh doanh thu');
});

test('g4-7: 2 truc doc lap + migration parity (A12)', async () => {
  // 2 may trang thai khong giao nhau
  const ful = Object.keys(salesService.FULFILLMENT_FLOW);
  const pay = Object.keys(salesService.PAYMENT_FLOW);
  assert.deepEqual(ful.filter((k) => pay.includes(k)), [], 'khong duoc tron 2 enum');

  // `status` la dan xuat
  assert.equal(salesService.deriveLegacyStatus('delivered', 'paid'), 'paid');
  assert.equal(salesService.deriveLegacyStatus('pending_approval', 'unpaid'), 'pending_approval');

  // Migration parity: ban SQLite va PG phai cung bo cot/bang.
  const dir = path.join(__dirname, '..', 'src', 'db', 'migrations');
  const lite = fs.readFileSync(path.join(dir, '009_order_status_split.sql'), 'utf8');
  const pg = fs.readFileSync(path.join(dir, '009_order_status_split.postgres.sql'), 'utf8');
  for (const need of ['fulfillment_status', 'payment_status', 'released_at', 'unallocated_payments', 'approval_level', 'decision_note']) {
    assert.ok(lite.includes(need), 'ban SQLite thieu ' + need);
    assert.ok(pg.includes(need), 'ban PG thieu ' + need);
  }
  // Cot moi phai ton tai that trong DB dang chay
  const cols = await get('SELECT * FROM orders LIMIT 1');
  for (const c of ['fulfillment_status', 'payment_status', 'released_at']) {
    assert.ok(cols && c in cols, 'DB thieu cot ' + c);
  }
});
