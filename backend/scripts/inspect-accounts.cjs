'use strict';
// Doc-only: doi soat nhan su <-> tai khoan, vai tro, trang thai.
require('dotenv').config();
const { createPool, closePool } = require('../src/db/database');

(async () => {
  const pool = createPool();
  const q = async (sql, p) => (await pool.query(sql, p)).rows;

  console.log('--- users by role ---');
  for (const r of await q('SELECT role, COUNT(*)::int n FROM users GROUP BY role ORDER BY n DESC')) console.log(r.role, r.n);

  console.log('--- users with employee_code ---');
  console.log(await q("SELECT COUNT(*)::int linked FROM users WHERE employee_code IS NOT NULL"));

  console.log('--- employees by status ---');
  for (const r of await q('SELECT status, COUNT(*)::int n FROM employees GROUP BY status ORDER BY n DESC')) console.log(r.status, r.n);

  console.log('--- employees by dept ---');
  for (const r of await q('SELECT dept_code, COUNT(*)::int n FROM employees GROUP BY dept_code ORDER BY n DESC')) console.log(r.dept_code, r.n);

  console.log('--- employees WITHOUT user account ---');
  const orphan = await q('SELECT COUNT(*)::int n FROM employees e WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_code = e.code)');
  console.log(orphan[0]);

  console.log('--- users WITHOUT employee ---');
  const ghost = await q('SELECT COUNT(*)::int n FROM users u WHERE u.employee_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.code = u.employee_code)');
  console.log(ghost[0]);

  console.log('--- duplicate employee_code in users ---');
  console.log(await q('SELECT employee_code, COUNT(*)::int n FROM users WHERE employee_code IS NOT NULL GROUP BY employee_code HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 10'));

  console.log('--- sample users ---');
  console.log(await q('SELECT id, username, employee_code, role FROM users ORDER BY id LIMIT 8'));

  console.log('--- sample employees ---');
  console.log(await q('SELECT id, code, name, dept_code, title, status FROM employees ORDER BY id LIMIT 8'));

  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
