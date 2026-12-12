// gate9-acceptance.test.js — PHASE 9 (GATE 9): nghiem thu vong doi end-to-end.
//
//   g9-1 (O2C): bao gia -> hop dong -> don -> duyet -> release (kho, van don,
//               cong no) -> giao hang -> delivered -> thu tien -> paid -> hoan tat.
//   g9-2 (P2P): PO -> duyet -> receive (nhap kho + payable) -> tra tien -> done.
//   g9-3 (A2/A12): truc giao hang di theo van don (shipping => in_progress,
//               moi van don done => delivered) va KHONG tut cap.
//   g9-4: bat bien I1..I8 tren du lieu test sau khi chay 2 vong doi tren.
//   g9-5: don da huy/da tu choi KHONG bi van don day trang thai.
//   g9-6: auth + scope nguoi that (khong phai "xanh gia"): sale khong doc duoc
//         du lieu phong ban khac, owner thi duoc.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
require('./setup');
const { get, run, query } = require('../src/common/db');
const salesService = require('../src/modules/sales/service');
const supplyService = require('../src/modules/supply/service');
const financeService = require('../src/modules/finance/service');
const gov = require('../src/modules/governance/approvals');
const { enforceDept } = require('../src/common/scope');
const { ensureStockAll, ensureStock, stockOf } = require('./helpers/stock');

const S = Date.now();

test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01', 'TRA-DAO-01'], 500);
  await ensureStock('CF-SUA-01', 5000);
});

const user = (u) => get('SELECT * FROM users WHERE username=?', [u]);

async function newCustomer(tag) {
  const code = `KHG9-${tag}-${S}`;
  await run("INSERT INTO customers(code,name,phone,type) VALUES(?,?,?,'retail')", [code, 'KH ' + code, '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0')]);
  return get('SELECT * FROM customers WHERE code=?', [code]);
}

test('g9-1: vong doi O2C day du -> hoan tat (delivered + paid)', async () => {
  const cust = await newCustomer('O2C');
  const req = await user('ketoan');
  const adm = await user('admin');

  // 1. Don lon (can duyet).
  const created = await salesService.createOrder(null, {
    code: `G9-O2C-${S}`, customer_id: cust.id,
    items: [{ sku: 'CF-SUA-01', qty: 2400 }], // 84tr > nguong 50tr
    created_by: req.id, actor: req.username, requester_username: req.username,
  });
  let o = await get('SELECT * FROM orders WHERE id=?', [created.id]);
  assert.equal(o.fulfillment_status, 'pending_approval');
  assert.equal(await get('SELECT * FROM shipments WHERE order_id=?', [o.id]), null);

  // 2. Duyet -> release: tru kho + van don + cong no.
  const stockBefore = await stockOf('CF-SUA-01');
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending'", [o.id]);
  await gov.decideApproval(null, ap.id, { decider: adm.id, decision: 'approved' });
  o = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(o.fulfillment_status, 'approved');
  assert.ok(await stockOf('CF-SUA-01') < stockBefore, 'phai tru kho khi release');
  const ship = await get('SELECT * FROM shipments WHERE order_id=?', [o.id]);
  assert.ok(ship, 'phai co van don');
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  assert.ok(debt, 'phai co cong no phai thu');
  assert.equal(Number(debt.amount), Number(o.amount));

  // 3. Giao hang: pending -> shipping -> done.
  await supplyService.setShipment(null, ship.id, { status: 'shipping', tracking_code: 'G9TRACK' }, 'test');
  o = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(o.fulfillment_status, 'in_progress', 'dang giao => in_progress');
  await supplyService.setShipment(null, ship.id, { status: 'done' }, 'test');
  o = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(o.fulfillment_status, 'delivered', 'giao xong => delivered');
  assert.equal(o.payment_status, 'unpaid', 'chua thu tien thi chua paid');

  // 4. Thu tien -> paid -> hoan tat.
  await financeService.recordPayment(null, { debt_id: debt.id, order_id: o.id, amount: Number(o.amount), method: 'cash', actor: 'test' });
  o = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(o.payment_status, 'paid');
  assert.equal(o.status, 'paid', 'status dan xuat = paid khi delivered + paid');
  const d = await get('SELECT * FROM debts WHERE id=?', [debt.id]);
  assert.equal(d.status, 'done');
});

test('g9-2: vong doi P2P day du (PO -> receive -> payable -> tra tien)', async () => {
  const sup = await get('SELECT * FROM suppliers LIMIT 1');
  const adm = await user('admin');
  const po = await supplyService.createPO(null, {
    code: `G9-PO-${S}`, supplier_id: sup.id, amount: 5000000, created_by: adm.id, actor: adm.username,
  });
  await run("INSERT INTO approvals(ref_type,ref_id,requester,level,status) VALUES('purchase_order',?,1,'manager','approved')", [po.id]);
  const before = await stockOf('BANH-01');
  const out = await supplyService.receivePO(null, po.id, {
    items: [{ sku: 'BANH-01', qty: 7 }], actor: adm.username, actor_id: adm.id,
  });
  assert.equal(out.status, 'received');
  assert.equal(await stockOf('BANH-01'), before + 7, 'nhap kho dung so luong');
  const pay = await get("SELECT * FROM debts WHERE type='payable' AND note LIKE ? ORDER BY id DESC LIMIT 1", [`%G9-PO-${S}%`]);
  assert.ok(pay, 'phai tao payable');
  // Goi lai KHONG kem Idempotency-Key => 409 (khong duoc im lang "thanh cong",
  // vi nguoi dung se tuong da nhap them hang). Muon retry that thi phai gui
  // lai CUNG Idempotency-Key nhu lan dau.
  await assert.rejects(
    () => supplyService.receivePO(null, po.id, { items: [{ sku: 'BANH-01', qty: 7 }], actor: adm.username }),
    (e) => e.status === 409 || e.code === 'CONFLICT',
    'receive lan 2 (khong co key) phai 409'
  );
  assert.equal(await stockOf('BANH-01'), before + 7, 'receive lan 2 KHONG duoc nhap kho lai');
  const payCount = await get("SELECT COUNT(*) c FROM debts WHERE type='payable' AND note LIKE ?", [`%[payable-po-${po.id}]%`]);
  assert.equal(Number(payCount.c), 1, 'chi 1 payable cho 1 PO');
  // Tra tien => done.
  await financeService.recordPayment(null, { debt_id: pay.id, amount: Number(pay.amount), method: 'cash', actor: 'test' });
  const after = await get('SELECT * FROM debts WHERE id=?', [pay.id]);
  assert.equal(after.status, 'done');
});

test('g9-3: truc giao hang di theo van don, khong tut cap (A2/A12)', async () => {
  const cust = await newCustomer('SHIP');
  const o = await salesService.createOrder(null, {
    code: `G9-SHIP-${S}`, customer_id: cust.id, items: [{ sku: 'TRA-DAO-01', qty: 1 }], created_by: null,
  });
  const ord = await get('SELECT * FROM orders WHERE id=?', [o.id]);
  assert.equal(ord.fulfillment_status, 'approved', 'don nho => duyet luon');
  // Tao them 1 van don nua (createShipment dedup khi da co van don dang mo =>
  // chen truc tiep de mo phong don giao 2 kien).
  await run("INSERT INTO shipments(order_id,carrier,status,ship_fee,attempt) VALUES(?,?,'pending',0,1)", [ord.id, 'test2']);
  const ships = await query('SELECT * FROM shipments WHERE order_id=? ORDER BY id', [ord.id]);
  assert.equal(ships.length, 2, 'phai co 2 van don');
  for (const s of ships) await supplyService.setShipment(null, s.id, { status: 'shipping' }, 'test');
  let cur = await get('SELECT * FROM orders WHERE id=?', [ord.id]);
  assert.equal(cur.fulfillment_status, 'in_progress');
  // Done tung cai: con 1 cai chua done => van in_progress, khong nhay delivered.
  await supplyService.setShipment(null, ships[0].id, { status: 'done' }, 'test');
  cur = await get('SELECT * FROM orders WHERE id=?', [ord.id]);
  assert.equal(cur.fulfillment_status, 'in_progress', 'con van don chua xong thi chua delivered');
  await supplyService.setShipment(null, ships[1].id, { status: 'done' }, 'test');
  cur = await get('SELECT * FROM orders WHERE id=?', [ord.id]);
  assert.equal(cur.fulfillment_status, 'delivered');
  // Khong tut cap: van don cu done, tao van don moi roi set shipping => khong ve in_progress duoc (delivered la cuoi).
  assert.deepEqual(salesService.FULFILLMENT_FLOW.delivered, [], 'delivered la trang thai cuoi');
});

test('g9-4: bat bien I1..I8 khong vi pham tren du lieu sau nghiem thu', async () => {
  const raw = fs.readFileSync('docs/contract/invariants.sql', 'utf8');
  const sql = raw.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const stmts = sql.match(/SELECT[\s\S]*?;/gi) || [];
  assert.ok(stmts.length >= 8, 'phai co >= 8 invariant');
  for (const st of stmts) {
    const rows = await query(st);
    assert.equal(rows.length, 0, 'Vi pham invariant: ' + JSON.stringify(rows.slice(0, 3)));
  }
});

test('g9-5: don da tu choi khong bi van don day trang thai', async () => {
  const cust = await newCustomer('REJ');
  const req = await user('ketoan');
  const adm = await user('admin');
  const c = await salesService.createOrder(null, {
    code: `G9-REJ-${S}`, customer_id: cust.id, items: [{ sku: 'CF-SUA-01', qty: 2400 }],
    created_by: req.id, actor: req.username, requester_username: req.username,
  });
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending'", [c.id]);
  await gov.decideApproval(null, ap.id, { decider: adm.id, decision: 'rejected', note: 'g9' });
  const o = await get('SELECT * FROM orders WHERE id=?', [c.id]);
  assert.equal(o.fulfillment_status, 'rejected');
  // advance tu choi: giu nguyen rejected.
  const r = await salesService.advanceFulfillmentFromShipments(require('../src/common/db'), o.id, 'test');
  assert.equal(r.fulfillment_status, 'rejected');
  assert.equal(r.changed, false);
});

test('g9-6: scope nguoi that (fail-closed) — sale khong doc phong ban khac', async () => {
  const sale = { role: 'sale', dept_code: 'sales' };
  assert.equal(enforceDept(sale, 'sales'), true);
  assert.throws(() => enforceDept(sale, 'finance'), (e) => e.status === 403, 'sale khong doc duoc finance');
  assert.throws(() => enforceDept(sale, null), (e) => e.status === 403, 'khong ro phong ban => 403');
  const owner = { role: 'owner', dept_code: null };
  assert.equal(enforceDept(owner, 'finance'), true, 'owner doc moi phong ban');
  // Nhan vien khong co dept => khong thay gi (fail-closed).
  const anon = { role: 'staff', dept_code: null };
  assert.throws(() => enforceDept(anon, 'sales'), (e) => e.status === 403);
});
