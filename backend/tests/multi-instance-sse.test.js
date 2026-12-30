'use strict';
// multi-instance-sse.test.js — Realtime khi co NHIEU backend instance.
//
// Truoc day notify-hub giu ket noi SSE trong bo nho CUA MOT PROCESS: user ket noi
// vao instance A, thong bao tao o instance B => A khong biet gi, user khong nhan
// duoc cho den khi tai lai trang. Test nay chung minh tren PostgreSQL THAT:
//   MIS-1 cross-instance delivery (LISTEN/NOTIFY chi de danh thuc)
//   MIS-2 khong ro ri thong bao cua user khac (khong broadcast)
//   MIS-3 outbox la nguon su that => mat tin hieu van khong mat thong bao
//   MIS-4 payload NOTIFY chi chua dinh danh, khong chua noi dung
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const db = require('../src/common/db');
const { get, run } = db;
const hub = require('../src/common/notify-hub');
const bridge = require('../src/common/notify-bridge');
const notify = require('../src/common/notify');

const S = Date.now();

/** Subscriber gia lap: ghi cac frame SSE vao mang de kiem tra. */
function fakeRes() {
  const frames = [];
  return {
    frames,
    writableEnded: false,
    destroyed: false,
    socket: { destroyed: false },
    write(f) { frames.push(String(f)); return true; },
    end() { this.writableEnded = true; },
  };
}

test('targeted notice reads only the subscribed recipient', async t => {
  const users = await Promise.all([makeUser(), makeUser()]);
  for (const { id } of users) {
    const sub = hub.createSubscriber({ userId:id, res:fakeRes() });
    t.after(() => hub.removeSubscriber(sub));
    await bridge.watch(id);
  }
  const all = t.mock.method(db, 'all');
  await bridge.onNotice(bridge.payloadFor(users[0].id, 1));
  const calls = all.mock.calls.map(call => call.arguments[1][0]);
  assert.deepEqual(calls, [users[0].id, users[0].id]);
  assert.equal((await bridge.outboxHealth(users[0].id)).pending, 0);
});

test('V27 notice during a target read schedules a follow-up and disconnect clears the room', async t => {
  const { id } = await makeUser();
  const sub = hub.createSubscriber({ userId:id, res:fakeRes() });
  t.after(() => hub.removeSubscriber(sub));
  await bridge.watch(id);
  const original = db.all;
  let fresh = 0;
  t.mock.method(db,'all', async (sql,args) => {
    if (sql.includes('n.id>?') && ++fresh === 1) void bridge.onNotice(bridge.payloadFor(id,2));
    return original(sql,args);
  });
  await bridge.onNotice(bridge.payloadFor(id,1));
  assert.equal(fresh,2);
  hub.removeSubscriber(sub);
  await bridge.onNotice(bridge.payloadFor(id,3));
  assert.equal(fresh,2);
});

function parseFrames(frames) {
  const out = [];
  for (const f of frames) {
    const ev = /event: (.+)/.exec(f);
    const id = /id: (.+)/.exec(f);
    const data = /data: (.+)/.exec(f);
    if (ev && data) {
      try { out.push({ event: ev[1].trim(), id: id ? Number(id[1]) : null, data: JSON.parse(data[1]) }); } catch { /* bo qua */ }
    }
  }
  return out;
}

async function makeUser() {
  const bcrypt = require('bcryptjs');
  const uname = `mis_${S}_${Math.random().toString(36).slice(2, 6)}`;
  await run("INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,'staff','active')",
    [uname, await bcrypt.hash('Passw0rd!23', 10)]);
  return get('SELECT * FROM users WHERE username=?', [uname]);
}

async function cleanupUser(u) {
  await run('DELETE FROM notification_outbox WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM notifications WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM users WHERE id=?', [u.id]);
}

test('MIS-1: thong bao tao o instance B den duoc user dang ket noi o instance A', async () => {
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  try {
    await bridge.watch(u.id);
    await bridge.begin({ sweepMs: 3600 * 1000 });
    assert.equal(bridge.status().mode, 'listen', 'LISTEN phai hoat dong tren PostgreSQL that');

    // B tao thong bao (khong qua hub cua A) => ghi outbox + pg_notify.
    await notify.notify(db, [u.id], {
      eventType: 'multi_instance_test', category: 'system',
      title: 'Thong bao tu instance B', body: 'cross-instance', idempotencyKey: `mis-${S}-1`,
    });

    // Cho tin hieu NOTIFY duoc xu ly (khong dua vao nhip quet 15s).
    for (let i = 0; i < 100 && !parseFrames(res.frames).some(f => f.event === 'notification'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const got = parseFrames(res.frames).filter((f) => f.event === 'notification');
    assert.equal(got.length, 1, 'phai nhan dung 1 thong bao: ' + JSON.stringify(res.frames));
    assert.equal(got[0].data.title, 'Thong bao tu instance B');
  } finally {
    hub.removeSubscriber(sub);
    await bridge.stop();
    await cleanupUser(u);
  }
});

test('MIS-2: khong ro ri thong bao cua user khac (khong broadcast)', async () => {
  const a = await makeUser();
  const b = await makeUser();
  const resA = fakeRes();
  const subA = hub.createSubscriber({ userId: a.id, res: resA });
  try {
    await bridge.begin({ sweepMs: 3600 * 1000 });
    await notify.notify(db, [b.id], {
      eventType: 'multi_instance_test', category: 'system',
      title: 'Chi cua B', body: 'private', idempotencyKey: `mis-${S}-2`,
    });
    await new Promise((r) => setTimeout(r, 1500));
    await bridge.sweep();
    const got = parseFrames(resA.frames).filter((f) => f.event === 'notification');
    assert.equal(got.length, 0, 'A khong duoc nhan thong bao cua B: ' + JSON.stringify(resA.frames));
  } finally {
    hub.removeSubscriber(subA);
    await bridge.stop();
    await cleanupUser(a);
    await cleanupUser(b);
  }
});

test('MIS-3: outbox la nguon su that — mat tin hieu NOTIFY van khong mat thong bao', async () => {
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  try {
    await bridge.watch(u.id);
    // Khong LISTEN: mo phong listener chet / instance moi khoi dong.
    const { ids } = await notify.notify(db, [u.id], {
      eventType: 'multi_instance_test', category: 'system',
      title: 'Bi mat tin hieu', body: 'van phai quet ra', idempotencyKey: `mis-${S}-3`,
    });
    assert.equal(ids.length, 1);
    const out = await bridge.sweep();
    assert.ok(out.delivered >= 1, 'quet tu outbox phai day duoc thong bao');
    const got = parseFrames(res.frames).filter((f) => f.event === 'notification');
    assert.equal(got.length, 1);
  } finally {
    hub.removeSubscriber(sub);
    await cleanupUser(u);
  }
});

test('MIS-4: payload NOTIFY chi la dinh danh, khong chua noi dung thong bao', () => {
  const p = bridge.payloadFor(42, 7);
  const msg = JSON.parse(p);
  assert.deepEqual(Object.keys(msg).sort(), ['o', 'u']);
  assert.equal(msg.u, 42);
  assert.ok(!/title|body|token|password/i.test(p));
});

test('adjacent BIGINT recipients and SSE cursors remain distinct', async () => {
  const a = '9999999999999999', b = '10000000000000000';
  assert.deepEqual(JSON.parse(bridge.payloadFor(a, b)), { u: a, o: b });
  assert.equal(notify.serialize({ id: a, entity_id: b }).entity_id, b);
  const frames = [];
  const sub = hub.createSubscriber({ userId: a, res: { write(frame) { frames.push(frame); return true; } } });
  try {
    sub.historyThrough = a;
    assert.equal(hub.publish(b, 'notification', { id: b }), 0);
    assert.equal(await bridge.watch(a, { replayedThrough: a }), a);
    assert.equal(hub.publish(a, 'notification', { id: b }), 1);
    assert.ok(frames[0].includes('id: ' + b + '\n'));
  } finally { hub.removeSubscriber(sub); }
  assert.equal(hub.connectionCount(a), 0);
});
