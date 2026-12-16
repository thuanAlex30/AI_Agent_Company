'use strict';
// Probe tam thoi (F-04): do hien trang resource_dept tren DB test. Se xoa sau.
require('../tests/setup');
const db = require('../src/common/db');

const TABLES = [
  'customers', 'orders', 'order_items', 'quotes', 'contracts', 'suppliers', 'purchase_orders',
  'shipments', 'stock_moves', 'products', 'debts', 'payments', 'expenses', 'transactions',
  'approvals', 'tickets', 'service_requests', 'ratings', 'leads', 'qa_checks', 'campaigns',
  'risks', 'it_incidents', 'product_features',
];

(async () => {
  let total = 0; let missing = 0;
  for (const t of TABLES) {
    const r = await db.get(
      `SELECT (SELECT COUNT(*) FROM ${t}) rows,
              (SELECT COUNT(*) FROM resource_dept rd WHERE rd.table_name=?) scoped`,
      [t]
    );
    const miss = Number(r.rows) - Number(r.scoped);
    total += Number(r.rows); missing += miss;
    if (miss !== 0) console.log(`${t.padEnd(18)} rows=${r.rows} scoped=${r.scoped} thieu=${miss}`);
  }
  console.log(`TONG rows=${total} thieu=${missing}`);
  // resource_dept tro toi ban ghi khong con ton tai (orphan scope)?
  let orphans = 0;
  for (const t of TABLES) {
    const r = await db.get(`SELECT COUNT(*) c FROM resource_dept rd WHERE rd.table_name=? AND NOT EXISTS (SELECT 1 FROM ${t} x WHERE x.id=rd.record_id)`, [t]);
    orphans += Number(r.c);
  }
  console.log('orphan_scope_rows=', orphans);
  const badDept = await db.get(`SELECT COUNT(*) c FROM resource_dept rd WHERE NOT EXISTS (SELECT 1 FROM departments d WHERE d.code=rd.dept_code)`);
  console.log('scope_dept_khong_ton_tai=', badDept.c);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
