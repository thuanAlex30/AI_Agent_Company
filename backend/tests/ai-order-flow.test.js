// ai-order-flow.test.js — realtime AI cho don hang (outbox + playbook + verify).
//
// Bat buoc (master prompt v17.4):
//  1. POST /api/public/orders => ai_events order_created (source=storefront) cung
//     transaction; sau runOnce co ai_plans KHONG noop va >=1 ai_tasks gan order.
//  2. Don >= nguong duyet => order_approval_pending + task duyet; duyet =>
//     order_approved; thanh toan => order_paid.
//  3. Rollback don (het hang 409) => KHONG co ai_events mo coi.
//  4. 5 request cung Idempotency-Key => dung 1 event/plan/task.
//  5. Task chi 'completed' khi order.check_fulfillment dat; xoa shipment =>
//     khong completed.
//  6. Thieu AI_EXECUTOR_USER => co ai_fallback, don van tao thanh cong.
//  7. Scope: user phong ban khac goi GET /api/orders/:id/ai => 403.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const app = require('../src/server');
const db = require('../src/common/db');
const { get, run, query } = db;
const { ensureStockAll } = require('./helpers/stock');

const S = Date.now();
const PHONE = '0977' + String(S).slice(-6);

async function tokenOf(username, password) {
  const r = await request(app).post('/api/auth/login').send({ username, password });
  assert.equal(r.status, 200, 'login ' + username + ': ' + JSON.stringify(r.body));
  return r.body.data.token;
}

const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
async function checkout(extra = {}) {
  const payload = { name: 'KH AI Flow', phone: PHONE, items: [{ sku: 'BANH-01', qty: 1 }], pay_method: 'cash',
    delivery_type: 'pickup', shipping_method: 'pickup', expected_account: null, ...extra };
  const quote = await request(app).post('/api/public/orders/quote').send(payload).expect(200);
  payload.quote_id = quote.body.data.quote_id;
  const proof = crypto.randomBytes(32).toString('hex');
  return { key: digest(proof + digest(JSON.stringify(payload))), body: { ...payload, proof } };
}

async function placeOrder(extra = {}, prepared = null) {
  const { key, body } = prepared || await checkout(extra);
  return request(app).post('/api/public/orders').set('Idempotency-Key', key).send(body);
}

const eventsOf = (orderId) => query('SELECT * FROM ai_events WHERE entity_type=? AND entity_id=? ORDER BY id', ['orders', orderId]);
const plansOfEvents = async (evIds) => (evIds.length
  ? query(`SELECT * FROM ai_plans WHERE trigger_event_id IN (${evIds.map(() => '?').join(',')})`, evIds) : []);
const tasksOfPlans = async (planIds) => (planIds.length
  ? query(`SELECT * FROM ai_tasks WHERE plan_id IN (${planIds.map(() => '?').join(',')})`, planIds) : []);

/**
 * Xu ly DUNG cac event cua 1 don qua handleEvent (duong that cua orchestrator).
 * Khong dung runOnce o day: hang doi dung chung con backlog event cu, nen event
 * moi co the chua duoc claim trong 1 lan chay => test se phu thuoc thu tu hang doi.
 * runOnce van duoc test rieng (ai1b) de bao dam no xu ly duoc order event.
 */
async function processOrderEvents(orderId) {
  const orc = require('../src/modules/ai/orchestrator');
  const evs = await eventsOf(orderId);
  const out = [];
  for (const ev of evs) out.push(await orc.handleEvent(ev));
  return { evs, out };
}

test.before(async () => {
  await ensureStockAll(['BANH-01', 'TRA-DAO-01'], 800);
});

// ---------------------------------------------------------------------------
// 1. Storefront tao don => event order_created (source=storefront) + plan that + task
// ---------------------------------------------------------------------------
test('ai1: storefront dat don => order_created cung transaction, plan khong noop, co task gan don', async () => {
  const r = await placeOrder();
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const orderId = Number(r.body.data.id);

  const evs = await eventsOf(orderId);
  const created = evs.find((e) => e.event_type === 'order_created');
  assert.ok(created, 'phai co ai_events order_created');
  const payload = typeof created.payload === 'string' ? JSON.parse(created.payload) : created.payload;
  assert.equal(payload.source, 'storefront');
  assert.equal(Number(payload.order_id), orderId);
  assert.ok(payload.code, 'payload phai co code');

  const { evs: processedEvs } = await processOrderEvents(orderId);
  const plans = await plansOfEvents(processedEvs.map((e) => Number(e.id)));
  const createdPlan = plans.find((p) => Number(p.trigger_event_id) === Number(created.id));
  assert.ok(createdPlan, 'phai co ai_plan cho order_created');
  assert.notEqual(createdPlan.status, 'noop', 'plan khong duoc la noop');
  const decision = typeof createdPlan.decision === 'string' ? JSON.parse(createdPlan.decision) : createdPlan.decision;
  assert.ok(decision && decision.action !== 'noop', 'decision khong phai noop: ' + JSON.stringify(decision));

  const tasks = await tasksOfPlans([Number(createdPlan.id)]);
  assert.ok(tasks.length >= 1, 'phai co >= 1 ai_task');
  assert.match(createdPlan.objective, new RegExp(String(payload.code).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'objective phai gan ma don');
});

// ---------------------------------------------------------------------------
// 2. Duong duyet: pending -> approved -> paid
// ---------------------------------------------------------------------------
test('ai2: don >= nguong => approval_pending + task duyet; duyet => approved; thu tien => paid', async () => {
  // San pham gia cao rieng cho test (nguong duyet 50tr, qty toi da 100/1 mon).
  const bigSku = 'AI-BIG-' + S;
  await run('INSERT INTO products(sku,name,price,cost,unit,stock_alert,is_published) VALUES(?,?,?,?,?,?,TRUE) ON CONFLICT(sku) DO NOTHING',
    [bigSku, 'San pham gia cao test', 20000000, 10000000, 'cai', 1]);
  await ensureStockAll([bigSku], 10);
  const big = await placeOrder({ items: [{ sku: bigSku, qty: 3 }] });   // 3 x 20tr = 60tr >= 50tr
  assert.ok([200, 201].includes(big.status), JSON.stringify(big.body));
  assert.equal(big.body.data.awaiting_approval, true, 'don 60tr phai can duyet: ' + JSON.stringify(big.body.data));
  const orderId = Number(big.body.data.id);
  const amount = Number(big.body.data.amount);

  const evs = await eventsOf(orderId);
  assert.ok(evs.some((e) => e.event_type === 'order_approval_pending'), 'phai co order_approval_pending');
  // Both events request the same approval. Deliver them concurrently to
  // exercise the unique task key across independent event transactions.
  const orc = require('../src/modules/ai/orchestrator');
  await Promise.all(evs.map((event) => orc.handleEvent(event)));
  const plans = await plansOfEvents(evs.map((e) => Number(e.id)));
  const tasks = await tasksOfPlans(plans.map((p) => Number(p.id)));
  const approvalTask = tasks.find((t) => String(t.idempotency_key || '').endsWith(':approval'));
  assert.equal(tasks.filter((t) => t.idempotency_key === `order:${orderId}:approval`).length, 1);
  assert.ok(approvalTask, 'phai co task duyet (idempotency_key ...:approval)');
  assert.ok(approvalTask.assignee_user, 'task duyet phai duoc giao cho nguoi that: ' + JSON.stringify(approvalTask));

  // Duyet bang nguoi that (owner co quyen duyet cap cao nhat).
  const ownerToken = await tokenOf('admin', 'Admin@123');
  const ap = await get("SELECT * FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' LIMIT 1", [orderId]);
  assert.ok(ap, 'phai co approvals pending cho don');
  const decide = await request(app).post(`/api/approvals/${ap.id}/decide`)
    .set('Authorization', 'Bearer ' + ownerToken).send({ decision: 'approved', note: 'duyet test' });
  assert.ok([200, 201].includes(decide.status), 'decide: ' + JSON.stringify(decide.body));

  const evs2 = await eventsOf(orderId);
  assert.ok(evs2.some((e) => e.event_type === 'order_approved'), 'phai co order_approved sau khi duyet');

  // Thu tien qua webhook (nguon su that payments) => order_paid.
  const o = await get('SELECT * FROM orders WHERE id=?', [orderId]);
  const ref = `AIFLOW-${S}-${orderId}`;
  const body = JSON.stringify({ bank_ref: ref, order_code: o.code, amount: Number(o.amount) });
  const ts = String(Math.floor(Date.now() / 1000));
  // Chu ky = HMAC(secret, `${ts}.` + rawBody) — dung nhu webhook.js kiem tra.
  const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${ts}.`).update(Buffer.from(body)).digest('hex');
  const wh = await request(app).post('/api/public/payments/webhook')
    .set('Content-Type', 'application/json').set('x-timestamp', ts).set('x-signature', sig).send(body);
  assert.ok([200, 201].includes(wh.status), 'webhook: ' + JSON.stringify(wh.body));
  const evs3 = await eventsOf(orderId);
  assert.ok(evs3.some((e) => e.event_type === 'order_paid'), 'phai co order_paid sau khi thu tien: ' + evs3.map((e) => e.event_type).join(','));
  assert.ok(amount > 0);
});

// ---------------------------------------------------------------------------
// 3. Rollback don => khong co event mo coi
// ---------------------------------------------------------------------------
test('ai3: dat don that bai (het hang 409) => KHONG co ai_events mo coi', async () => {
  const before = await get('SELECT COUNT(*) c FROM ai_events');
  // SKU khong ton tai => don bi rollback (404/409), khong duoc ghi event.
  const r = await request(app).post('/api/public/orders')
    .send({ name: 'KH Het Hang', phone: PHONE, items: [{ sku: 'KHONG-TON-TAI-' + S, qty: 1 }], pay_method: 'cash' });
  assert.ok(r.status >= 400, 'phai loi: ' + r.status);
  const after = await get('SELECT COUNT(*) c FROM ai_events');
  assert.equal(Number(after.c), Number(before.c), 'rollback don khong duoc de lai ai_events');
});

// ---------------------------------------------------------------------------
// 4. Idempotency: 5 request cung key => 1 don, 1 event, 1 plan, 1 bo task
// ---------------------------------------------------------------------------
test('ai4: 5 request cung Idempotency-Key => dung 1 event/plan/task', async () => {
  const prepared = await checkout();
  const { key } = prepared;
  const rs = await Promise.all(Array.from({ length: 5 }, () => placeOrder({}, prepared)));
  for (const r of rs) assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const codes = new Set(rs.map((r) => r.body.data.code));
  assert.equal(codes.size, 1, 'phai cung 1 don');
  const orderId = Number(rs[0].body.data.id);
  const cnt = await get('SELECT COUNT(*) c FROM orders WHERE idempotency_key=?', [key]);
  assert.equal(Number(cnt.c), 1);

  const evs = await eventsOf(orderId);
  assert.equal(evs.filter((e) => e.event_type === 'order_created').length, 1, 'dung 1 order_created');
  // Redeliver before the first transaction commits.
  await Promise.all([processOrderEvents(orderId), processOrderEvents(orderId)]);
  const plans = await plansOfEvents(evs.map((e) => Number(e.id)));
  const createdPlans = plans.filter((p) => Number(p.trigger_event_id) === Number(evs.find((e) => e.event_type === 'order_created').id));
  assert.equal(createdPlans.length, 1, 'dung 1 plan cho order_created');
  const tasks = await tasksOfPlans([Number(createdPlans[0].id)]);
  assert.ok(tasks.length > 0);
  assert.equal(createdPlans[0].status, 'running');
  const keys = tasks.map((t) => t.idempotency_key);
  assert.equal(new Set(keys).size, keys.length, 'khong co task trung idempotency_key');
});

// ---------------------------------------------------------------------------
// 1b. runOnce (duong cron/realtime) cung xu ly duoc order event
// ---------------------------------------------------------------------------
test('ai1b: runOnce xu ly order_created thanh plan that (khong noop)', async () => {
  // Dat AI_MAX_EVENTS_PER_RUN cao de claim het hang doi trong test.
  const r = await placeOrder();
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const orderId = Number(r.body.data.id);
  const orc = require('../src/modules/ai/orchestrator');
  // Lap toi khi event cua don duoc claim (hang doi co the co event cu truoc).
  let done = null;
  for (let i = 0; i < 40 && !done; i++) {
    await orc.runOnce({ limit: 200 });
    const ev = await get("SELECT * FROM ai_events WHERE entity_type='orders' AND entity_id=? AND event_type='order_created'", [orderId]);
    if (ev && ev.status === 'done') done = ev;
  }
  assert.ok(done, 'order_created phai duoc xu ly boi runOnce');
  const plan = await get('SELECT * FROM ai_plans WHERE trigger_event_id=?', [Number(done.id)]);
  assert.ok(plan, 'runOnce phai tao plan');
  assert.notEqual(plan.status, 'noop');
});

// ---------------------------------------------------------------------------
// 5. Worker chi completed khi xac minh DB dat
// ---------------------------------------------------------------------------
test('ai5: order.check_fulfillment dat => verified; xoa shipment => khong dat', async () => {
  const playbook = require('../src/modules/ai/order-playbook');
  const r = await placeOrder();
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const orderId = Number(r.body.data.id);

  let st = await playbook.checkFulfillment(db, orderId);
  assert.equal(st.found, true);
  assert.equal(st.ok, true, 'don vua release phai day du: ' + JSON.stringify(st.gaps));
  assert.ok(st.shipments.length >= 1 && st.debts.length >= 1 && st.stock_out_moves >= 1);

  // Xoa (huy) van don => xac minh lai phai that bai.
  await run("UPDATE shipments SET status='cancelled' WHERE order_id=?", [orderId]);
  await run('DELETE FROM shipments WHERE order_id=?', [orderId]);
  st = await playbook.checkFulfillment(db, orderId);
  assert.equal(st.ok, false, 'thieu van don => khong duoc ok');
  assert.ok(st.gaps.includes('no_shipment'), 'phai bao thieu van don: ' + JSON.stringify(st.gaps));

  // Task co verification_method order.check_fulfillment khong duoc completed.
  const v = require('../src/modules/ai/verification');
  const res = await v.verifyByTool(db, {
    tool: 'order.check_fulfillment',
    action: { input: JSON.stringify({ order_id: orderId }), output: JSON.stringify({ verification: { entity: { id: orderId } } }) },
    task: { id: 0, evidence: null },
  });
  assert.equal(res.verified, false, 'khong duoc verified khi thieu van don: ' + JSON.stringify(res));
});

// ---------------------------------------------------------------------------
// 6. Thieu AI_EXECUTOR_USER => ai_fallback, don van thanh cong
// ---------------------------------------------------------------------------
test('ai6: thieu AI_EXECUTOR_USER => ai_fallback, don van tao thanh cong', async () => {
  const prev = process.env.AI_EXECUTOR_USER;
  delete process.env.AI_EXECUTOR_USER;
  try {
    const r = await placeOrder();
    assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
    const orderId = Number(r.body.data.id);
    await processOrderEvents(orderId);
    const work = await require('../src/modules/ai/worker').runOnce({ limit: 20 });
    assert.ok(work, 'worker phai chay khong loi');
    const fb = await get("SELECT COUNT(*) c FROM ai_fallback WHERE status IN ('open','taken_over')");
    assert.ok(Number(fb.c) >= 1, 'phai co ai_fallback khi khong co executor');
    const o = await get('SELECT id FROM orders WHERE id=?', [orderId]);
    assert.ok(o, 'don van ton tai');
    // Khong im lang: fallback phai co ly do.
    const reason = await get("SELECT reason FROM ai_fallback WHERE status IN ('open','taken_over') ORDER BY id DESC LIMIT 1");
    assert.ok(reason && reason.reason, 'fallback phai co ly do ro rang');
  } finally {
    if (prev === undefined) delete process.env.AI_EXECUTOR_USER; else process.env.AI_EXECUTOR_USER = prev;
  }
});

// ---------------------------------------------------------------------------
// 7. Scope: user phong ban khac => 403
// ---------------------------------------------------------------------------
test('ai7: user phong ban khac goi GET /api/orders/:id/ai => 403', async () => {
  const r = await placeOrder();
  assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
  const orderId = Number(r.body.data.id);

  // Owner (toan cuc) duoc xem.
  const ownerToken = await tokenOf('admin', 'Admin@123');
  const okRes = await request(app).get(`/api/orders/${orderId}/ai`).set('Authorization', 'Bearer ' + ownerToken);
  assert.equal(okRes.status, 200, 'owner phai xem duoc: ' + JSON.stringify(okRes.body));
  assert.ok(Array.isArray(okRes.body.data.events) && okRes.body.data.events.length >= 1, 'phai co event trong timeline');

  // User phong ban KHAC (hr) voi role staff => khong thay don.
  const empCode = `EMPHR-${S}`;
  const uname = `hrscope_${S}`;
  const hash = bcrypt.hashSync('User@123', 10);
  await run("INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)", [empCode, 'NV HR', 'hr', 'Nhan vien', 'active']);
  await run('INSERT INTO users(employee_code,username,password_hash,role) VALUES(?,?,?,?)', [empCode, uname, hash, 'staff']);
  const t = await tokenOf(uname, 'User@123');
  const forbid = await request(app).get(`/api/orders/${orderId}/ai`).set('Authorization', 'Bearer ' + t);
  assert.equal(forbid.status, 403, 'phai 403: ' + JSON.stringify(forbid.body));
});
