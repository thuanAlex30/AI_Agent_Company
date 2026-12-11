'use strict';
// Kiem tra PostgreSQL THAT co bat buoc alias cho subquery trong FROM khong.
require('dotenv').config();
const { getPool, closePool } = require('../src/db/database');

(async () => {
  const pool = getPool();
  const cases = [
    'SELECT COUNT(*) c FROM (SELECT customer_id FROM orders GROUP BY customer_id HAVING COUNT(*) >= 2)',
    'SELECT COUNT(*) c FROM (SELECT 1 AS x) AS t',
    'SELECT COUNT(*) c FROM (SELECT 1 AS x)',
  ];
  for (const sql of cases) {
    try {
      const r = await pool.query(sql);
      console.log('OK   :', r.rows[0].c, '<<', sql.slice(0, 70));
    } catch (e) {
      console.log('ERROR:', e.message, '<<', sql.slice(0, 70));
    }
  }
  console.log('server_version:', (await pool.query('SHOW server_version')).rows[0].server_version);
  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
