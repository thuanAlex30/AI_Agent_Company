'use strict';
// Probe tam thoi (V17.957 baseline): flushOutbox() co LIMIT 100 -> backlog cua nguoi khac
// co the chiem het luot phat, lam thong bao MOI cua mot nguoi khong duoc phat trong lan flush do.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
const db = require('../src/common/db');
const notify = require('../src/common/notify');
const hub = require('../src/common/notify-hub');

(async () => {
  const u = await db.get("SELECT id FROM users WHERE username='admin'");
  const tag = `PROBE-${Date.now()}`;
  const notifIds = [];
  const outboxIds = [];
  for (let i = 0; i < 120; i++) {
    const r = await db.run(
      "INSERT INTO notifications(user_id,event_type,category,title,idempotency_key) VALUES(?,?,?,?,?) RETURNING id",
      [Number(u.id), 'probe.backlog', 'system', 'backlog ' + i, `${tag}:n:${i}`]
    );
    const nid = Number(r.lastInsertRowid);
    notifIds.push(nid);
    const o = await db.run('INSERT INTO notification_outbox(notification_id,user_id) VALUES(?,?) RETURNING id', [nid, Number(u.id)]);
    outboxIds.push(Number(o.lastInsertRowid));
  }
  console.log('FAKE_PENDING_BACKLOG:', outboxIds.length);
  const frames = [];
  const sub = hub.createSubscriber({ userId: Number(u.id), res: { write: (f) => { frames.push(f); return true; } } });
  const out = await notify.notify(null, [Number(u.id)], {
    eventType: 'probe.newest', category: 'system', title: 'NEWEST', idempotencyKey: `${tag}:newest`,
  });
  await notify.flushOutbox();
  const newestPublished = frames.filter((f) => f.includes('NEWEST')).length;
  console.log('NEWEST_PUBLISHED_AFTER_ONE_FLUSH:', newestPublished, '(0 => bi backlog chiem LIMIT 100)');
  // Don dep.
  hub.removeSubscriber(sub);
  if (out.ids.length) {
    await db.run('DELETE FROM notification_outbox WHERE notification_id IN (' + out.ids.map(() => '?').join(',') + ')', out.ids);
    await db.run('DELETE FROM notifications WHERE id IN (' + out.ids.map(() => '?').join(',') + ')', out.ids);
  }
  await db.run('DELETE FROM notification_outbox WHERE id IN (' + outboxIds.map(() => '?').join(',') + ')', outboxIds);
  await db.run('DELETE FROM notifications WHERE id IN (' + notifIds.map(() => '?').join(',') + ')', notifIds);
  const left = await db.get("SELECT COUNT(*) n FROM notification_outbox WHERE status='pending'");
  console.log('PENDING_LEFT_AFTER_CLEANUP:', left.n);
  await db.closePool();
})().catch((e) => { console.error('PROBE_FAIL:', e.message); process.exit(1); });
