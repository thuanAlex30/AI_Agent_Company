// explain-missing-fk-indexes.cjs (L4) — liet ke FK chua co index dan dau.
// FK khong co index => subquery/JOIN/ON DELETE quet tuan tu. Chay:
//   node scripts/explain-missing-fk-indexes.cjs
'use strict';
require('../tests/setup');
const db = require('../src/common/db');

(async () => {
  const rows = await db.all(`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
      FROM pg_constraint c
      JOIN LATERAL unnest(c.conkey) AS k(attnum) ON true
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
     WHERE c.contype = 'f'
       AND NOT EXISTS (
         SELECT 1 FROM pg_index i
          WHERE i.indrelid = c.conrelid AND i.indkey[0] = k.attnum
       )
     ORDER BY tbl, col`);
  for (const r of rows) console.log(`${r.tbl}.${r.col}`);
  console.log('TOTAL ' + rows.length);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
