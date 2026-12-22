// explain-notify-indexes.cjs (L4) — index hien co + phan bo trang thai outbox.
'use strict';
require('../tests/setup');
const db = require('../src/common/db');

(async () => {
  const idx = await db.all(
    "SELECT indexdef FROM pg_indexes WHERE tablename IN ('notifications','notification_outbox') ORDER BY tablename, indexname"
  );
  for (const i of idx) console.log('IDX ' + i.indexdef);
  const agg = await db.all('SELECT status, COUNT(*)::int n FROM notification_outbox GROUP BY status ORDER BY n DESC');
  for (const r of agg) console.log(`OUTBOX status=${r.status} n=${r.n}`);
  const plan = await db.all(
    "EXPLAIN (ANALYZE, FORMAT TEXT) SELECT n.id AS notification_id FROM notification_outbox o JOIN notifications n ON n.id = o.notification_id WHERE o.user_id = 1 AND (o.status = 'pending' OR n.id > 0) ORDER BY n.id ASC LIMIT 200"
  );
  for (const p of plan) console.log('PLAN ' + p['QUERY PLAN']);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
