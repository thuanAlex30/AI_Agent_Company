// table-sizes.cjs (L4) — kich thuoc bang de quyet dinh index nao dang.
// Chay: node scripts/table-sizes.cjs [nguong_dong]
'use strict';
require('../tests/setup');
const db = require('../src/common/db');

(async () => {
  const min = Number(process.argv[2] || 0);
  const rows = await db.all(`
    SELECT relname AS tbl, n_live_tup::bigint AS rows, pg_size_pretty(pg_total_relation_size(relid)) AS size
      FROM pg_stat_user_tables ORDER BY n_live_tup DESC`);
  for (const r of rows) if (Number(r.rows) >= min) console.log(`${r.tbl} rows=${r.rows} ${r.size}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
