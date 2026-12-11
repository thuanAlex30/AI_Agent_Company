'use strict';
// Doc-only: kiem tra du lieu nhan su bat thuong (ma SCC..., chuc danh).
require('dotenv').config();
const { all, closePool } = require('../src/common/db');

(async () => {
  console.log('--- employees with code starting SCC ---');
  const scc = await all("SELECT code, name, dept_code, title, status FROM employees WHERE code LIKE 'SCC%' ORDER BY code LIMIT 8");
  console.log(scc);
  console.log('count:', (await all("SELECT COUNT(*)::int n FROM employees WHERE code LIKE 'SCC%'"))[0].n);

  console.log('--- distinct titles containing CFO/Giam doc tai chinh ---');
  console.log(await all("SELECT title, COUNT(*)::int n FROM employees WHERE title ILIKE '%cfo%' OR title ILIKE '%tai chinh%' OR title ILIKE '%tài chính%' GROUP BY title ORDER BY n DESC LIMIT 10"));

  console.log('--- employees still missing account ---');
  console.log(await all(`SELECT e.code, e.name, e.dept_code, e.title FROM employees e
    WHERE e.status <> 'off' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_code = e.code)`));

  console.log('--- distinct titles overall (top 20) ---');
  console.log(await all('SELECT title, COUNT(*)::int n FROM employees GROUP BY title ORDER BY n DESC LIMIT 20'));

  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
