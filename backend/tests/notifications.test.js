// notifications.test.js — Realtime Notification System: quyen, co lap nguoi nhan,
// chong trung, pagination, mark-as-read, IDOR va replay.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/server');
const { get, run, all } = require('../src/common/db');
const notify = require('../src/common/notify');
const hub = require('../src/common/notify-hub');

const S = Date.now();

async function mkUser({ username, role, empCode, dept, title }) {
  const hash = await bcrypt.hash('Notif@12345', 10);
  await run('INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)',
    [empCode, 'NV ' + empCode, dept, title || 'Nhan vien', 'active']);
  await run('INSERT INTO users(employee_code,username,password_hash,role) VALUES(?,?,?,?)',
    [empCode, username, hash, role]);
  const u = await get('SELECT * FROM users WHERE username=?', [username]);
  const r = await request(app).post('/api/auth/login').send({ username, password: 'Notif@12345' });
  assert.equal(r.status, 200, 'login fail: ' + JSON.stringify(r.body));
  return { id: u.id, role, token: r.body.data.token };
}

/** Gia lap 1 ket noi SSE de kiem tra fan-out (khong mo mang that). */
async function fakeSub(userId) {
  const frames = [];
  const sub = hub.createSubscriber({
    userId,
    res: { write: (f) => { frames.push(f); return true; } },
  });
  // Nhu route that: dat con tro delivery khi ket noi mo (truoc khi co event moi).
  await require('../src/common/notify-bridge').watch(userId);
  return { sub, frames, close: () => { hub.removeSubscriber(sub); require('../src/common/notify-bridge').unwatch(userId); } };
}

test('notify: tao thong bao dung nguoi nhan, day outbox va phat SSE', async () => {
  const u = await mkUser({ username: `ntf_u_${S}`, role: 'staff', empCode: `NTF-${S}`, dept: 'qa' });
  const f = await fakeSub(u.id);
  try {
    const out = await notify.notify(null, [u.id], {
      eventType: 'test.created', category: 'system', title: 'Xin chao', body: 'Noi dung',
      link: '/notifications', idempotencyKey: `t1:${S}`,
    });
    assert.equal(out.ids.length, 1);
    const pending = await get("SELECT * FROM notification_outbox WHERE notification_id=? AND status='pending'", [out.ids[0]]);
    assert.ok(pending, 'phai co dong outbox pending');
    // Truoc flush: chua phat.
    assert.equal(f.frames.length, 0, 'chua commit/chua flush thi khong duoc phat');
    await notify.flushOutbox();
    assert.ok(f.frames.some((x) => x.includes('event: notification')), 'sau flush phai phat SSE');
    // I.2: day SSE khong dong nghia client da nhan => outbox giu 'pending'.
    const pushed = await get('SELECT * FROM notification_outbox WHERE notification_id=?', [out.ids[0]]);
    assert.equal(pushed.status, 'pending', 'chua ack thi phai giu pending');
    // Ack cua client (dung user) moi chuyen sang 'sent'.
    const ack = await run(
      "UPDATE notification_outbox SET status='sent', sent_at=CURRENT_TIMESTAMP WHERE notification_id=? AND user_id=? AND status='pending'",
      [out.ids[0], u.id]
    );
    assert.equal(Number(ack.changes), 1, 'ack phai chuyen duoc pending -> sent');
    const sent = await get('SELECT * FROM notification_outbox WHERE notification_id=?', [out.ids[0]]);
    assert.equal(sent.status, 'sent');
  } finally { f.close(); }
});

test('notify: idempotency — cung key khong tao trung', async () => {
  const u = await mkUser({ username: `ntf_idem_${S}`, role: 'staff', empCode: `NTFI-${S}`, dept: 'qa' });
  const payload = { eventType: 'dup', category: 'system', title: 'Trung', idempotencyKey: `dup:${S}` };
  const a = await notify.notify(null, [u.id], payload);
  const b = await notify.notify(null, [u.id], payload);
  assert.equal(a.ids.length, 1);
  assert.equal(b.ids.length, 0, 'lan 2 phai dedupe');
  const rows = await all('SELECT id FROM notifications WHERE user_id=? AND idempotency_key=?', [u.id, `dup:${S}`]);
  assert.equal(rows.length, 1);
});

test('notify: khong gui cho nguoi khac room (co lap theo user id)', async () => {
  const a = await mkUser({ username: `ntf_iso_a_${S}`, role: 'staff', empCode: `NTFA-${S}`, dept: 'qa' });
  const b = await mkUser({ username: `ntf_iso_b_${S}`, role: 'staff', empCode: `NTFB-${S}`, dept: 'qa' });
  const fa = await fakeSub(a.id); const fb = await fakeSub(b.id);
  try {
    await notify.notify(null, [a.id], { eventType: 'iso', category: 'system', title: 'Cho A', idempotencyKey: `iso:${S}` });
    await notify.flushOutbox();
    assert.ok(fa.frames.length > 0, 'A phai nhan');
    assert.equal(fb.frames.length, 0, 'B KHONG duoc nhan thong bao cua A');
  } finally { fa.close(); fb.close(); }
});

test('notify: link duoc chuan hoa (chong open redirect) va text duoc lam sach', async () => {
  const u = await mkUser({ username: `ntf_link_${S}`, role: 'staff', empCode: `NTFL-${S}`, dept: 'qa' });
  assert.equal(notify.safeLink('//evil.example.com'), null);
  assert.equal(notify.safeLink('https://evil.example.com'), null);
  assert.equal(notify.safeLink('javascript:alert(1)'), null);
  assert.equal(notify.safeLink('/approvals'), '/approvals');
  assert.equal(notify.cleanText('<img src=x onerror=alert(1)>'), 'img src=x onerror=alert(1)');
  const out = await notify.notify(null, [u.id], {
    eventType: 'xss', category: 'system', title: '<script>alert(1)</script>',
    link: '//evil.example.com', idempotencyKey: `xss:${S}`,
  });
  const row = await get('SELECT * FROM notifications WHERE id=?', [out.ids[0]]);
  assert.equal(row.link, null, 'link nguy hiem phai bi bo');
  assert.ok(!String(row.title).includes('<'), 'title khong con tag');
});

test('API: chi tra thong bao CUA CHINH MINH (khong IDOR)', async () => {
  const a = await mkUser({ username: `ntf_api_a_${S}`, role: 'staff', empCode: `NTFAA-${S}`, dept: 'qa' });
  const b = await mkUser({ username: `ntf_api_b_${S}`, role: 'staff', empCode: `NTFAB-${S}`, dept: 'qa' });
  const out = await notify.notify(null, [a.id], { eventType: 'priv', category: 'system', title: 'Rieng cua A', idempotencyKey: `priv:${S}` });
  const nid = out.ids[0];

  const listB = await request(app).get('/api/notifications').set('Authorization', 'Bearer ' + b.token);
  assert.equal(listB.status, 200);
  assert.equal((listB.body.data || []).some((n) => n.id === nid), false, 'B khong duoc thay thong bao cua A');

  const readB = await request(app).post(`/api/notifications/${nid}/read`).set('Authorization', 'Bearer ' + b.token).send({});
  assert.equal(readB.status, 404, 'B khong duoc danh dau da doc thong bao cua A (404, khong lo ton tai)');

  const delB = await request(app).delete(`/api/notifications/${nid}`).set('Authorization', 'Bearer ' + b.token);
  assert.equal(delB.status, 404, 'B khong duoc xoa thong bao cua A');

  const listA = await request(app).get('/api/notifications').set('Authorization', 'Bearer ' + a.token);
  assert.ok((listA.body.data || []).some((n) => n.id === nid), 'A van thay thong bao cua minh');
});

test('API: mark as read + read-all chi anh huong cua minh', async () => {
  const a = await mkUser({ username: `ntf_rd_a_${S}`, role: 'staff', empCode: `NTFRA-${S}`, dept: 'qa' });
  const b = await mkUser({ username: `ntf_rd_b_${S}`, role: 'staff', empCode: `NTFRB-${S}`, dept: 'qa' });
  const oa = await notify.notify(null, [a.id], { eventType: 'r1', category: 'system', title: 'A1', idempotencyKey: `ra:${S}` });
  const ob = await notify.notify(null, [b.id], { eventType: 'r1', category: 'system', title: 'B1', idempotencyKey: `rb:${S}` });

  const cnt = await request(app).get('/api/notifications/unread-count').set('Authorization', 'Bearer ' + a.token);
  assert.ok(Number(cnt.body.data.unread) >= 1);

  const r = await request(app).post(`/api/notifications/${oa.ids[0]}/read`).set('Authorization', 'Bearer ' + a.token).send({});
  assert.equal(r.status, 200);
  const row = await get('SELECT read_at FROM notifications WHERE id=?', [oa.ids[0]]);
  assert.ok(row.read_at, 'phai duoc danh dau da doc');
  const other = await get('SELECT read_at FROM notifications WHERE id=?', [ob.ids[0]]);
  assert.equal(other.read_at, null, 'thong bao cua B khong bi anh huong');

  const all2 = await request(app).post('/api/notifications/read-all').set('Authorization', 'Bearer ' + a.token).send({});
  assert.equal(all2.status, 200);
  const leftA = await get('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read_at IS NULL', [a.id]);
  assert.equal(Number(leftA.c), 0);
});

test('API: yeu cau khong dang nhap -> 401', async () => {
  for (const [m, p] of [['get', '/api/notifications'], ['post', '/api/notifications/read-all'], ['get', '/api/notifications/unread-count']]) {
    const r = await request(app)[m](p).send({});
    assert.equal(r.status, 401, `${m.toUpperCase()} ${p} phai 401`);
  }
});

test('API: phan trang limit/offset', async () => {
  const u = await mkUser({ username: `ntf_pg_${S}`, role: 'staff', empCode: `NTFP-${S}`, dept: 'qa' });
  for (let i = 0; i < 5; i++) {
    await notify.notify(null, [u.id], { eventType: 'pg', category: 'system', title: 'PG ' + i, idempotencyKey: `pg:${S}:${i}` });
  }
  const p1 = await request(app).get('/api/notifications?limit=2&offset=0').set('Authorization', 'Bearer ' + u.token);
  const p2 = await request(app).get('/api/notifications?limit=2&offset=2').set('Authorization', 'Bearer ' + u.token);
  assert.equal(p1.body.data.length, 2);
  assert.equal(p2.body.data.length, 2);
  assert.notEqual(p1.body.data[0].id, p2.body.data[0].id, '2 trang khac nhau');
});

test('API: loc unread + category, category sai -> 400', async () => {
  const u = await mkUser({ username: `ntf_flt_${S}`, role: 'staff', empCode: `NTFF-${S}`, dept: 'qa' });
  await notify.notify(null, [u.id], { eventType: 'f1', category: 'system', title: 'Sys', idempotencyKey: `f1:${S}` });
  const r = await request(app).get('/api/notifications?category=system&unread=1').set('Authorization', 'Bearer ' + u.token);
  assert.equal(r.status, 200);
  assert.ok(r.body.data.every((n) => n.category === 'system' && !n.read_at));
  const bad = await request(app).get('/api/notifications?category=khong_co').set('Authorization', 'Bearer ' + u.token);
  assert.equal(bad.status, 400);
});

test('approval moi: nguoi duyet hop le nhan thong bao, nguoi de xuat khong', async () => {
  const requester = await mkUser({ username: `ntf_req_${S}`, role: 'staff', empCode: `NTFRQ-${S}`, dept: 'qa' });
  const ceo = await mkUser({ username: `ntf_ceo_${S}`, role: 'ceo', empCode: `NTFCEO-${S}`, dept: 'ceo' });
  await run('INSERT INTO expenses(code,type,amount,status) VALUES(?,?,?,?)', [`EXP-N-${S}`, 'fee', 1000000, 'open']);
  const exp = await get('SELECT * FROM expenses WHERE code=?', [`EXP-N-${S}`]);
  const { setBusinessScope } = require('../src/common/scope');
  await setBusinessScope(null, 'expenses', exp.id, 'qa');

  const created = await request(app).post('/api/approvals')
    .set('Authorization', 'Bearer ' + requester.token)
    .send({ ref_type: 'expense', ref_id: exp.id, note: 'chi phi QA' });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const apId = created.body.data.id;

  const forCeo = await all("SELECT * FROM notifications WHERE user_id=? AND event_type='approval.created'", [ceo.id]);
  assert.ok(forCeo.length >= 1, 'CEO (co quyen duyet) phai nhan');
  const forReq = await all("SELECT * FROM notifications WHERE user_id=? AND event_type='approval.created'", [requester.id]);
  assert.equal(forReq.length, 0, 'nguoi de xuat khong nhan thong bao cua chinh minh');

  // Duyet => nguoi de xuat nhan ket qua.
  const dec = await request(app).post(`/api/approvals/${apId}/decide`)
    .set('Authorization', 'Bearer ' + ceo.token).send({ decision: 'approved' });
  assert.equal(dec.status, 200, JSON.stringify(dec.body));
  const decided = await all("SELECT * FROM notifications WHERE user_id=? AND event_type='approval.approved'", [requester.id]);
  assert.ok(decided.length >= 1, 'nguoi de xuat phai duoc bao da duyet');
});

test('approval: nguoi ngoai phong ban khong nhan thong bao (scope)', async () => {
  const requester = await mkUser({ username: `ntf_sc_req_${S}`, role: 'sales', empCode: `NTFSR-${S}`, dept: 'sales' });
  const itMgr = await mkUser({ username: `ntf_sc_it_${S}`, role: 'manager', empCode: `NTFSI-${S}`, dept: 'it' });
  await run('INSERT INTO expenses(code,type,amount,status) VALUES(?,?,?,?)', [`EXP-SC-${S}`, 'fee', 500000, 'open']);
  const exp = await get('SELECT * FROM expenses WHERE code=?', [`EXP-SC-${S}`]);
  const { setBusinessScope } = require('../src/common/scope');
  await setBusinessScope(null, 'expenses', exp.id, 'sales');

  const created = await request(app).post('/api/approvals')
    .set('Authorization', 'Bearer ' + requester.token).send({ ref_type: 'expense', ref_id: exp.id });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const rows = await all('SELECT * FROM notifications WHERE user_id=?', [itMgr.id]);
  assert.equal(rows.filter((r) => r.event_type === 'approval.created').length, 0,
    'quan ly phong IT khong duoc nhan thong bao phe duyet cua phong Sales');
});

test('hub: publish chi toi ket noi cua dung user, closeUser dong het', async () => {
  const f1 = await fakeSub(90001); const f2 = await fakeSub(90002);
  hub.publish(90001, 'notification', { id: 1 });
  assert.ok(f1.frames.length === 1);
  assert.ok(f2.frames.length === 0);
  hub.closeUser(90001, 'revoked');
  assert.equal(hub.connectionCount(90001), 0);
  assert.equal(hub.connectionCount(90002), 1);
  hub.closeUser(90002, 'revoked');
});

test('order moi: chi phong ban cua don nhan thong bao, khong lo sang phong khac', async () => {
  const salesU = await mkUser({ username: `ntf_ord_s_${S}`, role: 'sales', empCode: `NTFOS-${S}`, dept: 'sales' });
  // Role ngoai pham vi: warehouse (chi quyen kho), phong supply — khong duoc nhan don sales.
  const outU = await mkUser({ username: `ntf_ord_w_${S}`, role: 'warehouse', empCode: `NTFOW-${S}`, dept: 'supply' });
  const cust = await get("SELECT id FROM customers WHERE code='KH001'");
  // products dung sku lam khoa chinh (khong co cot id).
  // Chon san pham CON TON: `LIMIT 1` co the tra ve SKU ton 0 con lai tu test
  // race truoc => don hang bi STOCK_SHORTAGE, test fail khong do loi nghiep vu.
  const prod = await get(
    `SELECT p.sku FROM products p
      WHERE COALESCE((SELECT SUM(qty) FROM stock_moves m WHERE m.product_sku=p.sku),0) >= 1
      ORDER BY p.sku LIMIT 1`);
  assert.ok(cust && prod, 'can seed customers/products co ton');

  const res = await request(app).post('/api/orders')
    .set('Authorization', 'Bearer ' + salesU.token)
    .send({ customer_id: cust.id, items: [{ sku: prod.sku, qty: 1 }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const orderId = res.body.data.id;
  assert.ok(orderId, 'don phai co id');

  // Nguoi tao don KHONG tu nhan (excludeUserId), nhung phong sales khac thi co.
  const salesRows = await all(
    "SELECT * FROM notifications WHERE event_type='order.created' AND entity_id=?", [orderId]);
  assert.ok(salesRows.length >= 1, 'phong ban cua don phai co thong bao');
  // Khong co ban ghi nao gui cho user ngoai pham vi (supply/warehouse).
  const leaked = salesRows.filter((r) => Number(r.user_id) === Number(outU.id));
  assert.equal(leaked.length, 0, 'khong duoc gui cho phong ban khac');
  // Tu dong chong trung: khong co 2 ban ghi cung (user, idempotency_key).
  const keys = new Set(salesRows.map((r) => r.user_id + '|' + r.idempotency_key));
  assert.equal(keys.size, salesRows.length, 'idempotency key phai duy nhat theo user');
});
