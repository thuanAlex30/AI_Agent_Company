// outbox-report.cjs — Do trang thai outbox/notification (READ-ONLY).
//
// Chi SELECT: khong update, khong delete, khong archive. Dung de tra loi
// "pending nghia la gi" bang so lieu that thay vi gia dinh.
//
// Chay: node scripts/outbox-report.cjs
'use strict';
require('dotenv').config();
const { all, get } = require('../src/common/db');

(async () => {
  console.log('=== do luc:', new Date().toISOString(), '| db:', process.env.PG_DB, '@', process.env.PG_HOST, '===');
  console.log('\n-- outbox theo status --');
  console.table(await all('SELECT status, COUNT(*)::int n, MIN(id) min_id, MAX(id) max_id FROM notification_outbox GROUP BY status ORDER BY status'));
  console.log('\n-- outbox pending theo ngay tao (10 ngay moi nhat co du lieu) --');
  console.table(await all(`SELECT date_trunc('day', created_at)::date d, COUNT(*)::int n
     FROM notification_outbox WHERE status='pending' GROUP BY 1 ORDER BY 1 DESC LIMIT 10`));
  console.log('\n-- pending cu nhat / moi nhat --');
  console.table(await all(`SELECT MIN(created_at) oldest, MAX(created_at) newest,
      EXTRACT(EPOCH FROM (now()-MIN(created_at)))/3600::int hours_old
    FROM notification_outbox WHERE status='pending'`));
  console.log('\n-- top 5 user co nhieu pending --');
  console.table(await all(`SELECT user_id, COUNT(*)::int n FROM notification_outbox
    WHERE status='pending' GROUP BY user_id ORDER BY n DESC LIMIT 5`));
  console.log('\n-- pending theo loai notification --');
  console.table(await all(`SELECT n.event_type, COUNT(*)::int n FROM notification_outbox o
    JOIN notifications n ON n.id=o.notification_id
    WHERE o.status='pending' GROUP BY n.event_type ORDER BY n DESC LIMIT 8`));
  console.log('\n-- bat thuong --');
  console.log('outbox tro toi notification KHONG ton tai:', await get(
    `SELECT COUNT(*)::int n FROM notification_outbox o WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.id=o.notification_id)`));
  console.log('outbox user khac user cua notification:', await get(
    `SELECT COUNT(*)::int n FROM notification_outbox o JOIN notifications n ON n.id=o.notification_id WHERE n.user_id<>o.user_id`));
  console.log('notification khong co outbox row:', await get(
    `SELECT COUNT(*)::int n FROM notifications n WHERE NOT EXISTS (SELECT 1 FROM notification_outbox o WHERE o.notification_id=n.id)`));
  console.log('pending ma client da doc (read_at not null):', await get(
    `SELECT COUNT(*)::int n FROM notification_outbox o JOIN notifications n ON n.id=o.notification_id WHERE o.status='pending' AND n.read_at IS NOT NULL`));
  console.log('pending ma client CHUA doc:', await get(
    `SELECT COUNT(*)::int n FROM notification_outbox o JOIN notifications n ON n.id=o.notification_id WHERE o.status='pending' AND n.read_at IS NULL`));
  console.log('\n-- toc do phat sinh --');
  console.table(await all(`SELECT date_trunc('hour', created_at) h, COUNT(*)::int n FROM notifications
    GROUP BY 1 ORDER BY 1 DESC LIMIT 5`));
  process.exit(0);
})().catch((e) => { console.error('REPORT ERROR:', e.message); process.exit(1); });
