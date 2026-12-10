// E2E Phase 7: dat don web >= 50M -> duyet -> giao hang -> webhook thanh toan -> hoan tien -> tra cuu KH.
// Chay tren DB test rieng: node backend/tests/e2e-u6-flow.cjs
require('./setup');
process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'test-webhook-secret-32-ky-tu-cho-ci';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const app = require('../src/server');
const { get, all, query } = require('../src/common/db');
const { ensureStockAll } = require('./helpers/stock');
const { dropAppendOnlyTrigger, createAppendOnlyTrigger } = require('./helpers/triggers');

const PHONE = '0909888777';
const step = (m) => console.log('  ✓ ' + m);

(async () => {
  await dropAppendOnlyTrigger('stock_moves'); await dropAppendOnlyTrigger('payments');
  await ensureStockAll(['BANH-01'], 5000);
  await createAppendOnlyTrigger('payments'); await createAppendOnlyTrigger('stock_moves');

  // 1. Dat don web >= 50M => cho duyet, CHUA tru kho / chua co cong no
  process.env.VIETQR_BANK_BIN = '970418'; process.env.VIETQR_ACCOUNT_NO = '0123456789';
  const items = Array.from({ length: 20 }, () => ({ sku: 'BANH-01', qty: 100 }));
  const place = await request(app).post('/api/public/orders').send({
    name: 'KH E2E', phone: '+84 909 888 777', pay_method: 'bank', delivery_type: 'delivery',
    address: '99 Nguyen Trai, Quan 1, TP.HCM', items,
  }).expect(200);
  const o = place.body.data;
  assert.ok(o.amount >= 50000000, 'tong >= 50tr: ' + o.amount);
  assert.equal(o.awaiting_approval, true, 'don lon phai cho duyet');
  assert.equal(o.vietqr, null, 'cho duyet thi chua hien VietQR');
  const before = await get('SELECT released_at FROM orders WHERE id=?', [o.id]);
  assert.equal(before.released_at, null, 'chua release');
  assert.equal((await get("SELECT COUNT(*) c FROM stock_moves WHERE ref_code=?", [o.code])).c, 0, 'chua tru kho');
  step(`dat don ${o.code} ${o.amount} -> cho duyet, chua tru kho`);

  // 2. ERP duyet => release (tru kho + van don + cong no)
  const approval = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=?", [o.id]);
  assert.ok(approval, 'co yeu cau duyet');
  const { decideApproval } = require('../src/modules/governance/approvals');
  const salesService = require('../src/modules/sales/service');
  await decideApproval(null, approval.id, { decider: 1, decider_username: 'ceo', decision: 'approved', note: 'Duyet E2E' });
  await salesService.releaseOrder(null, o.id, 'e2e', null);
  const rel = await get('SELECT released_at, fulfillment_status FROM orders WHERE id=?', [o.id]);
  assert.ok(rel.released_at, 'da release');
  assert.ok((await get('SELECT id FROM shipments WHERE order_id=?', [o.id])), 'co van don');
  const debt = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  assert.ok(debt && Number(debt.amount) === Number(o.amount), 'cong no = tong don');
  step('duyet + release: tru kho, van don, cong no');

  // 3. Webhook thanh toan day du
  const remain = Number(debt.amount) - Number(debt.paid || 0);
  const ts = String(Math.floor(Date.now() / 1000));
  const body = { bank_ref: 'E2E-' + Date.now(), order_code: o.code, amount: remain, provider: 'vietqr' };
  const raw = JSON.stringify(body);
  const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${ts}.`).update(raw).digest('hex');
  await request(app).post('/api/public/payments/webhook').set('x-signature', sig).set('x-timestamp', ts)
    .set('Content-Type', 'application/json').send(raw).expect(200);
  const paidOrder = await get('SELECT payment_status FROM orders WHERE id=?', [o.id]);
  assert.equal(paidOrder.payment_status, 'paid', 'webhook => paid');
  step('webhook: don chuyen sang da thanh toan');

  // 4. Giao hang xong => delivered (qua ham chuan)
  const ship = await get('SELECT * FROM shipments WHERE order_id=?', [o.id]);
  const supplyService = require('../src/modules/supply/service');
  await supplyService.setShipment(null, ship.id, { status: 'shipping', carrier: 'shop tu giao' }, 'e2e');
  await supplyService.setShipment(null, ship.id, { status: 'done' }, 'e2e');
  const after = await get('SELECT fulfillment_status, payment_status FROM orders WHERE id=?', [o.id]);
  assert.equal(after.fulfillment_status, 'delivered', 'da giao');
  step('giao xong => fulfillment=delivered, payment=paid');

  // 5. Hoan tien: don DA GIAO phai bi chan (phai qua phieu tra hang)...
  await assert.rejects(
    () => salesService.refundOrder(null, o.id, 'e2e', null),
    (e) => /phieu tra hang/i.test(String(e.message)),
    'don da giao khong duoc refund truc tiep'
  );
  step('don da giao: refund truc tiep bi chan dung (can phieu tra hang)');

  // ...con don DA THANH TOAN nhung CHUA giao thi hoan tien duoc.
  const p2 = await request(app).post('/api/public/orders').send({
    name: 'KH E2E 2', phone: PHONE, pay_method: 'bank', delivery_type: 'pickup',
    items: [{ sku: 'BANH-01', qty: 1 }],
  }).expect(200);
  const o2 = p2.body.data;
  const debt2 = await get("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [o2.id]);
  const remain2 = Number(debt2.amount) - Number(debt2.paid || 0);
  const ts2 = String(Math.floor(Date.now() / 1000));
  const raw2 = JSON.stringify({ bank_ref: 'E2E2-' + Date.now(), order_code: o2.code, amount: remain2, provider: 'vietqr' });
  const sig2 = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${ts2}.`).update(raw2).digest('hex');
  await request(app).post('/api/public/payments/webhook').set('x-signature', sig2).set('x-timestamp', ts2)
    .set('Content-Type', 'application/json').send(raw2).expect(200);
  await salesService.refundOrder(null, o2.id, 'e2e', null);
  const refunded = await get('SELECT payment_status FROM orders WHERE id=?', [o2.id]);
  assert.equal(refunded.payment_status, 'refunded', 'hoan tien => payment_status=refunded');
  step('hoan tien don chua giao => payment_status=refunded');

  // 6. Khach tu tra cuu
  const lk = await request(app).get(`/api/public/orders/${o.code}?contact=${encodeURIComponent('+84 909 888 777')}`).expect(200);
  assert.equal(lk.body.data.code, o.code);
  assert.ok(lk.body.data.timeline, 'co timeline');
  assert.ok(typeof lk.body.data.remain === 'number');
  step(`tra cuu KH ok: remain=${lk.body.data.remain} timeline=${lk.body.data.timeline.current}`);

  console.log('\nE2E PASS');
})().catch((e) => { console.error('E2E FAIL', e); process.exit(1); });
