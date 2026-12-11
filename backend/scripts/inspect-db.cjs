'use strict';
// Doc-only: kiem tra trang thai DB thuc te (khong ghi).
require('dotenv').config();
const { createPool, closePool } = require('../src/db/database');

(async () => {
  const pool = createPool();
  const q = async (sql) => (await pool.query(sql)).rows;
  const tables = await q("SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1");
  console.log('TABLES(', tables.length, '):', tables.map((t) => t.table_name).join(', '));
  const mig = await q('SELECT version FROM schema_migrations ORDER BY version');
  console.log('MIGRATIONS:', mig.map((m) => m.version).join(', '));
  for (const t of ['users', 'employees', 'departments', 'customers', 'orders', 'products']) {
    const c = await q('SELECT COUNT(*)::int n FROM ' + t);
    console.log(t, '=', c[0].n);
  }
  const empCols = await q("SELECT column_name FROM information_schema.columns WHERE table_name='employees' ORDER BY ordinal_position");
  console.log('employees columns:', empCols.map((c) => c.column_name).join(', '));
  const userCols = await q("SELECT column_name FROM information_schema.columns WHERE table_name='users' ORDER BY ordinal_position");
  console.log('users columns:', userCols.map((c) => c.column_name).join(', '));
  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
