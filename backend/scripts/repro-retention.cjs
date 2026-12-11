'use strict';
// Tai hien loi that: chay DUNG truy van retention hien tai tren PostgreSQL.
require('dotenv').config();
const { get, closePool } = require('../src/common/db');
const { APPROVED_REVENUE_SQL } = require('../src/modules/sales/service');

(async () => {
  console.log('APPROVED_REVENUE_SQL =', APPROVED_REVENUE_SQL);
  const r1 = await get(`SELECT COUNT(DISTINCT customer_id) c FROM orders WHERE ${APPROVED_REVENUE_SQL}`);
  console.log('r1 (>=1 don):', r1);
  try {
    const r2 = await get(`SELECT COUNT(*) c FROM (SELECT customer_id FROM orders WHERE ${APPROVED_REVENUE_SQL} GROUP BY customer_id HAVING COUNT(*) >= 2)`);
    console.log('r2 (>=2 don):', r2);
  } catch (e) {
    console.log('r2 FAILED:', e.message);
  }
  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
