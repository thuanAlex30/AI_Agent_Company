'use strict';
// Probe tam thoi (V17.957 baseline): gia thuyet notifications.test.js fail trong full suite
// la do flushOutbox() co LIMIT 100 va bi backlog cua cac suite khac chiem truoc.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
const db = require('../src/common/db');
const notify = require('../src/common/notify');
const hub = require('../src/common/notify-hub');

(async () => {
  const u = await db.get("SELECT id FROM users WHERE username='admin'");
  const frames = [];
  const sub = hub.createSubscriber({ userId: Number(u.id), res: { write: (f) => { frames.push(f); return true; } } });
  // Tao 120 dong outbox pending gia (tu thong bao cu) de mo phong backlog.
  const olds = await db.query('SELECT id, user_id FROM notifications ORDER BY id LIMIT 120');
  const made = [];
  for (const o of olds) {
    const r = await db.run(
      "INSERT INTO notification_outbox(notification_id,user_id,status) VALUES(?,?,'pending') ON CONFLICT(notification_id) DO NOTHING RETURNING id",
      [o.id, o.user_id]
    );
    if (r.lastInsertRowid) made.push(r.lastInsertRowid);
  }
  console.log('FAKE_BACKLOG_INSERTED:', made.length);
  // Thong bao THAT cua "toi" (admin) nam sau backlog.
  const out = await notify.notify(null, [Number(u.id)], {
    eventType: 'probe.backlog', category: 'system', title: 'Probe', idempotencyKey: `probe:${Date.now()}`,
  });
  const before = frames.filter((f) => f.includes('probe.backlog')).length;
  await notify.flushOutbox();
  const after = frames.filter((f) => f.includes('probe.backlog')).length;
  console.log('PROBE_PUBLISHED_WITH_BACKLOG:', after - before, '(0 => backlog chiem LIMIT 100)');
  // Don dep: xoa dong gia da chen + thong bao probe.
  if (made.length) await db.run(`DELETE FROM notification_outbox WHERE id IN (${made.map(() => '?').join(',')})`, made);
  if (out.ids.length) {
    await db.run('DELETE FROM notification_outbox WHERE notification_id IN (' + out.ids.map(() => '?').join(',') + ')', out.ids);
    await db.run('DELETE FROM notifications WHERE id IN (' + out.ids.map(() => '?').join(',') + ')', out.ids);
  }
  hub.removeSubscriber(sub);
  const left = await db.get("SELECT COUNT(*) n FROM notification_outbox WHERE status='pending'");
  console.log('PENDING_LEFT_AFTER_CLEANUP:', left.n);
  await db.closePool();
})().catch((e) => { console.error('PROBE_FAIL:', e.message); process.exit(1); });
