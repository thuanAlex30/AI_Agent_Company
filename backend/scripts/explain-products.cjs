// Do plan cua query ton kho tren /api/products (L4). Chay: node scripts/explain-products.cjs
'use strict';
require('../tests/setup');
const db = require('../src/common/db');

(async () => {
  const plan = await db.all(
    'EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT p.*, COALESCE((SELECT SUM(qty) FROM stock_moves s WHERE s.product_sku=p.sku),0) AS stock FROM products p ORDER BY p.sku'
  );
  for (const r of plan) console.log(r['QUERY PLAN']);
  const c = await db.get('SELECT COUNT(*)::int n FROM products');
  const m = await db.get('SELECT COUNT(*)::int n FROM stock_moves');
  console.log(`DATA products=${c.n} stock_moves=${m.n}`);
  const idx = await db.all("SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('stock_moves','products') ORDER BY indexname");
  for (const i of idx) console.log('INDEX ' + i.indexname + ' :: ' + i.indexdef);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
