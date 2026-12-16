'use strict';
// Probe tam thoi (F-04/F-08): do hien trang snapshot + dept scope. Se xoa sau khi dung.
require('../tests/setup');
const db = require('../src/common/db');

(async () => {
  const a = await db.get('SELECT COUNT(*) c, MIN(created_at) mn, MAX(created_at) mx, COUNT(expires_at) e FROM ai_context_snapshots');
  console.log('snapshots:', a);
  const b = await db.query('SELECT scope_key, COUNT(*) c FROM ai_context_snapshots GROUP BY scope_key ORDER BY c DESC LIMIT 5');
  console.log('by_scope:', b);
  const c = await db.get('SELECT COUNT(*) c FROM ai_context_snapshots WHERE dept_code IS NULL');
  console.log('null_dept:', c);
  const d = await db.get("SELECT COUNT(*) c FROM ai_context_snapshots WHERE payload::text LIKE '%password%' OR payload::text LIKE '%token%'");
  console.log('sensitive_like:', d);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
