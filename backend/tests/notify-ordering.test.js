'use strict';
// notify-ordering.test.js — ID sequence KHONG phai commit order.
//
// PostgreSQL cap sequence value TRUOC khi transaction commit. Vi vay:
//   - TX A tao notification id=100 nhung chua commit.
//   - TX B tao notification id=101 va commit truoc => id 101 duoc gui truoc.
//   - Neu con tro chi tang theo id lon nhat da gui (100 -> 101), event 100
//     commit sau se BI BO QUA VINH VIEN.
// Test nay tai hien dung tinh huong do bang 2 connection PostgreSQL doc lap.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const db = require('../src/common/db');
const { get, run } = db;
const hub = require('../src/common/notify-hub');
const bridge = require('../src/common/notify-bridge');

const S = Date.now();

function fakeRes() {
  const frames = [];
  return {
    frames, writableEnded: false, destroyed: false, socket: { destroyed: false },
    write(f) { frames.push(String(f)); return true; },
    end() { this.writableEnded = true; },
  };
}
const idsSent = (frames) => frames.filter((f) => /event: notification/.test(f))
  .map((f) => Number(/id: (\d+)/.exec(f)[1]));

async function makeUser() {
  const bcrypt = require('bcryptjs');
  const uname = `ord_${S}_${Math.random().toString(36).slice(2, 6)}`;
  await run("INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,'staff','active')",
    [uname, await bcrypt.hash('Passw0rd!23', 10)]);
  return get('SELECT * FROM users WHERE username=?', [uname]);
}
async function cleanupUser(u) {
  await run('DELETE FROM notification_outbox WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM notifications WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM users WHERE id=?', [u.id]).catch(() => {});
}

/**
 * Tao notification trong 1 transaction CHUA commit.
 * Tra ve { id, commit(), rollback() }.
 */
async function openUncommitted(client, userId, title) {
  await client.query('BEGIN');
  // Cam id tu sequence ngay bay gio (chua commit).
  const ins = await client.query(
    `INSERT INTO notifications(user_id,event_type,category,priority,title,idempotency_key)
     VALUES($1,'ord','system','low',$2,$3) RETURNING id`,
    [userId, title, `ord-${S}-${title}-${Math.random()}`]);
  const id = Number(ins.rows[0].id);
  await client.query(
    'INSERT INTO notification_outbox(notification_id,user_id) VALUES($1,$2)', [id, userId]);
  return {
    id,
    commit: async () => { await client.query('COMMIT'); },
    rollback: async () => { await client.query('ROLLBACK'); },
  };
}

test('ORD-1: event commit muon (id nho hon) KHONG bi bo qua', async () => {
  const { Client } = require('pg');
  const { buildPoolConfig } = require('../src/db/database');
  const u = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  const cA = new Client(buildPoolConfig());
  const cB = new Client(buildPoolConfig());
  await cA.connect(); await cB.connect();
  try {
    await bridge.watch(u.id);

    // 1+2. TX A giu chua commit; TX B commit truoc.
    const txA = await openUncommitted(cA, u.id, 'A-cham');
    const txB = await openUncommitted(cB, u.id, 'B-nhanh');
    await txB.commit();
    assert.ok(txA.id < txB.id, `A phai co id nho hon (${txA.id} < ${txB.id})`);

    // 3. User nhan event cua B.
    await bridge.sweep();
    assert.deepEqual(idsSent(res.frames), [txB.id], 'chi B da commit');

    // 4. A moi commit.
    await txA.commit();

    // 5. Disconnect/reconnect: stream moi, khong replay (client da co B).
    hub.removeSubscriber(sub);
    bridge.unwatch(u.id);
    const res2 = fakeRes();
    const sub2 = hub.createSubscriber({ userId: u.id, res: res2 });
    await bridge.watch(u.id);

    // 6. Event cua A van phai duoc giao (outbox cua no van 'pending').
    await bridge.sweep();
    assert.ok(idsSent(res2.frames).includes(txA.id),
      `event id=${txA.id} commit sau KHONG duoc mat. Da gui: ${JSON.stringify(res2.frames)}`);
    hub.removeSubscriber(sub2);
  } finally {
    await cA.end(); await cB.end();
    hub.removeSubscriber(sub);
    bridge.unwatch(u.id);
    await cleanupUser(u);
  }
});

test('ORD-2: event cua user KHAC khong lam con tro cua minh nhay qua', async () => {
  const { Client } = require('pg');
  const { buildPoolConfig } = require('../src/db/database');
  const u = await makeUser();
  const other = await makeUser();
  const res = fakeRes();
  const sub = hub.createSubscriber({ userId: u.id, res });
  const cA = new Client(buildPoolConfig());
  const cO = new Client(buildPoolConfig());
  await cA.connect(); await cO.connect();
  try {
    await bridge.watch(u.id);
    // TX A cua user u chua commit.
    const txA = await openUncommitted(cA, u.id, 'u-cham');
    // User khac tao + commit event id lon hon => global MAX(id) tang.
    const txO = await openUncommitted(cO, other.id, 'other');
    await txO.commit();
    await bridge.sweep();
    await txA.commit();
    // Pham vi phai theo user: event cua other khong anh huong con tro cua u.
    await bridge.sweep();
    assert.ok(idsSent(res.frames).includes(txA.id),
      `event ${txA.id} cua u phai duoc giao. Da gui: ${JSON.stringify(res.frames)}`);
    assert.ok(!idsSent(res.frames).includes(txO.id), 'khong duoc gui event cua user khac');
  } finally {
    await cA.end(); await cO.end();
    hub.removeSubscriber(sub);
    bridge.unwatch(u.id);
    await cleanupUser(u); await cleanupUser(other);
  }
});
