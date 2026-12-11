'use strict';
// Doc-only: tim ban ghi trong giong du lieu test trong employees + users.
require('dotenv').config();
const { all, closePool } = require('../src/common/db');

(async () => {
  console.log('--- employees: code khong theo mau nghiep vu ---');
  console.log(await all(`SELECT code, name, dept_code, title, status FROM employees
    WHERE code ~ '^[A-Z]+[0-9]{10,}$' OR name ~ '^[A-Z]{2,5}$'
    ORDER BY code LIMIT 40`));

  console.log('--- employees: ten ngan / ten trung chuc danh ---');
  console.log(await all(`SELECT code, name, title FROM employees WHERE length(name) <= 4 OR name = title LIMIT 20`));

  console.log('--- users: username kieu test ---');
  console.log(await all(`SELECT username, employee_code, role FROM users
    WHERE username ~ '(test|pwuser|tmp|dummy|_[0-9]{5,})' ORDER BY id LIMIT 40`));

  console.log('--- counts ---');
  console.log(await all(`SELECT
    (SELECT COUNT(*)::int FROM employees WHERE code ~ '^[A-Z]+[0-9]{10,}$') AS scc_codes,
    (SELECT COUNT(*)::int FROM users WHERE username ~ '(test|pwuser|_[0-9]{5,})') AS test_users,
    (SELECT COUNT(*)::int FROM users WHERE employee_code IS NULL) AS users_no_emp`));

  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
