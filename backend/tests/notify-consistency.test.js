'use strict';
// notify-consistency.test.js — MOT dispatcher, chong trung, chong race.
//
// Truoc day co 2 duong cung ghi notification_outbox: notify.flushOutbox() va
// notify-bridge.sweep(). Cac test nay chung minh sau khi hop nhat:
//   NC-1 flush + sweep dong thoi khong phat trung cung event
//   NC-2 nhieu lan sweep dong thoi (khong chong lan) khong nhan doi
//   NC-3 crash sau khi da gui nhung truoc khi ghi trang thai => khong mat event
//   NC-4 user khong co ket noi => KHONG danh dau 'sent' (khong "an" thong bao)
//   NC-5 retry cung idempotency key khong tao thong bao thu 2
//   NC-6 event id lon hon commit muon: con tro khong nhay qua event dang pending
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const db = require('../src/common/db');
const { get, run } = db;
const hub = require('../src/common/notify-hub');
const bridge = require('../src/common/notify-bridge');
const notify = require('../src/common/notify');

const S = Date.now();

function fakeRes() {
  const frames = [];
  return {
    frames,
    writableEnded: false, destroyed: false, socket: { destroyed: false },
    write(f) { frames.push(String(f)); return true; },
    end() { this.writableEnded = true; },
  };
}
const countEvents = (frames) => frames.filter((f) => /event: notification/.test(f)).length;

async function makeUser() {
  const bcrypt = require('bcryptjs');
  const uname = `nc_${S}_${Math.random().toString(36).slice(2, 6)}`;
  await run("INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,'staff','active')",
    [uname, await bcrypt.hash('Passw0rd!23', 10)]);
  return get('SELECT * FROM users WHERE username=?', [uname]);
}
async function cleanupUser(u) {
  await run('DELETE FROM notification_outbox WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM notifications WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM users WHERE id=?', [u.id]).catch(() => {});
}

test('NC-1: flushOutbox + sweep dong thoi khong phat trung', async () => {
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  try {
    await bridge.watch(u.id);
    // 3 notification moi
    for (let i = 0; i < 3; i++) {
      await notify.notify(null, [u.id], {
        eventType: 'nc', category: 'system', title: `NC1-${i}`, idempotencyKey: `nc1-${S}-${i}`,
      });
    }
    // Chay 2 duong cung luc (giong request nghiep vu + nhip quet).
    await Promise.all([notify.flushOutbox(), bridge.sweep(), notify.flushOutbox()]);
    // Moi event id chi xuat hien 1 lan.
    const ids = res.frames.filter((f) => /event: notification/.test(f))
      .map((f) => Number(/id: (\d+)/.exec(f)[1]));
    assert.equal(ids.length, 3, 'phai phat dung 3: ' + JSON.stringify(res.frames));
    assert.equal(new Set(ids).size, ids.length, 'khong duoc phat trung id');
  } finally {
    hub.removeSubscriber(sub); bridge.unwatch(u.id); await cleanupUser(u);
  }
});

test('V31 shipment notifications use resource scope, attempt and commit boundary', async () => {
  const id = S;
  const rolledBack = new Error('test rollback');
  await assert.rejects(db.tx(async c => {
    const send = (attempt,status) => notify.onShipmentUpdated(c, {shipment:{id,attempt},status});
    assert.deepEqual((await send(1,'shipping')).ids, []);
    await c.run("INSERT INTO resource_dept(table_name,record_id,dept_code) VALUES('shipments',?,'sales')",[id]);
    const first = await send(1,'shipping');
    assert.ok(first.ids.length > 0);
    assert.equal((await send(1,'shipping')).ids.length,0);
    assert.equal((await send(2,'shipping')).ids.length,first.ids.length);
    const done = await send(2,'done');
    const row = await c.get('SELECT n.event_type FROM notifications n JOIN notification_outbox o ON o.notification_id=n.id WHERE n.id=?',[done.ids[0]]);
    assert.equal(row.event_type,'shipment.completed');
    throw rolledBack;
  }), e => e === rolledBack);
  assert.ok(!await get("SELECT id FROM notifications WHERE entity_type='shipments' AND entity_id=?",[id]));
});

test('NC-2: nhieu sweep dong thoi khong nhan doi', async () => {
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  try {
    await bridge.watch(u.id);
    await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC2', idempotencyKey: `nc2-${S}` });
    await Promise.all([bridge.sweep(), bridge.sweep(), bridge.sweep(), bridge.sweep()]);
    assert.equal(countEvents(res.frames), 1, 'chi 1 lan: ' + JSON.stringify(res.frames));
  } finally {
    hub.removeSubscriber(sub); bridge.unwatch(u.id); await cleanupUser(u);
  }
});

test('NC-3: "crash" sau khi gui, truoc khi ghi trang thai => khong mat event', async () => {
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  try {
    // Con tro lui lai (mo phong instance restart / chua kip cap nhat):
    // outbox van 'pending' => event phai duoc gui lai, khong bi mat.
    const out = await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC3', idempotencyKey: `nc3-${S}` });
    await run("UPDATE notification_outbox SET status='pending' WHERE notification_id=?", [out.ids[0]]);
    await bridge.watch(u.id, { replayedThrough: Number(out.ids[0]) - 1 });
    await bridge.sweep();
    // At-least-once: gui lai duoc event (client chong trung theo id).
    assert.equal(countEvents(res.frames), 1, 'event phai duoc gui lai: ' + JSON.stringify(res.frames));
    // I.2: day SSE = transport da nhan payload, KHONG phai client da nhan.
    // Dong outbox giu 'pending' de con replay duoc sau restart; chi ack cua
    // client (POST /notifications/:id/read) moi chuyen sang 'sent'.
    const row = await get('SELECT status FROM notification_outbox WHERE notification_id=?', [out.ids[0]]);
    assert.equal(row.status, 'pending', 'chua ack thi phai giu pending de replay');
  } finally {
    hub.removeSubscriber(sub); bridge.unwatch(u.id); await cleanupUser(u);
  }
});

test('NC-4: user khong co ket noi => KHONG danh dau sent (khong an thong bao)', async () => {
  const u = await makeUser();
  try {
    const out = await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC4', idempotencyKey: `nc4-${S}` });
    await notify.flushOutbox();
    await bridge.sweep();
    const row = await get('SELECT status FROM notification_outbox WHERE notification_id=?', [out.ids[0]]);
    assert.equal(row.status, 'pending', 'khong ket noi thi phai giu pending de con replay');
  } finally { await cleanupUser(u); }
});

test('NC-5: retry cung idempotency key khong tao thong bao thu 2', async () => {
  const u = await makeUser();
  try {
    const a = await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC5', idempotencyKey: `nc5-${S}` });
    const b = await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC5', idempotencyKey: `nc5-${S}` });
    assert.equal(a.ids.length, 1);
    assert.equal(b.ids.length, 0, 'retry khong duoc tao ban ghi moi');
    const n = await get('SELECT COUNT(*)::int c FROM notifications WHERE user_id=? AND idempotency_key=?', [u.id, `nc5-${S}`]);
    assert.equal(n.c, 1);
  } finally { await cleanupUser(u); }
});

test('NC-6: delivery dua tren trang thai outbox, khong dua tren thu tu id', async () => {
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  try {
    const first = await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC6-a', idempotencyKey: `nc6a-${S}` });
    // Mo phong: id nho hon da 'sent', id lon hon van 'pending'.
    await run("UPDATE notification_outbox SET status='sent' WHERE notification_id=?", [first.ids[0]]);
    const second = await notify.notify(null, [u.id], { eventType: 'nc', category: 'system', title: 'NC6-b', idempotencyKey: `nc6b-${S}` });
    await bridge.watch(u.id);
    // Event dang pending phai duoc gui du id cua no lon hon event da sent.
    await bridge.sweep();
    assert.equal(countEvents(res.frames), 1, 'event pending phai duoc gui: ' + JSON.stringify(res.frames));
    // Chua ack => van pending (xem I.2 trong notify-bridge.deliverIds).
    const row = await get('SELECT status FROM notification_outbox WHERE notification_id=?', [second.ids[0]]);
    assert.equal(row.status, 'pending', 'chua ack thi phai giu pending');
  } finally {
    hub.removeSubscriber(sub); bridge.unwatch(u.id); await cleanupUser(u);
  }
});
