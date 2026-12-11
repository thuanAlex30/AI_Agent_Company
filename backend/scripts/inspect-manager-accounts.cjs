'use strict';
// Doc-only: tai khoan cua quan ly theo phong ban + danh sach truong phong.
require('dotenv').config();
const { all, closePool } = require('../src/common/db');

(async () => {
  console.log('--- users by role (chi vai tro quan ly/dieu hanh) ---');
  for (const r of await all(`SELECT role, COUNT(*)::int n FROM users
    WHERE role IN ('owner','ceo','coo','cfo','director','manager','leader')
    GROUP BY role ORDER BY n DESC`)) console.log(r.role, r.n);

  console.log('\n--- 12 phong ban: truong phong duoc khai bao vs tai khoan thuc te ---');
  console.log(await all(`
    SELECT d.code AS dept, d.name,
           eh.code AS head_emp_code, eh.name AS head_name,
           u.username AS head_username, u.role AS head_role, u.account_status
      FROM departments d
      LEFT JOIN employees eh ON eh.id = d.head_employee_id
      LEFT JOIN LATERAL (SELECT * FROM users uu WHERE uu.employee_code = eh.code ORDER BY uu.id LIMIT 1) u ON TRUE
     ORDER BY d.code`));

  console.log('\n--- nhan su co chuc danh Director/Manager/Leader: vai tro tai khoan ---');
  console.log(await all(`
    SELECT e.code, e.name, e.dept_code, e.title, u.username, u.role
      FROM employees e
      LEFT JOIN LATERAL (SELECT * FROM users uu WHERE uu.employee_code = e.code ORDER BY uu.id LIMIT 1) u ON TRUE
     WHERE e.title IN ('Director','Manager','Leader') OR e.title ILIKE '%giam doc%'
     ORDER BY e.dept_code, e.code LIMIT 25`));

  console.log('\n--- so nhan su chuc danh quan ly theo phong ban ---');
  console.log(await all(`SELECT dept_code, COUNT(*)::int n FROM employees
    WHERE title IN ('Director','Manager','Leader') GROUP BY dept_code ORDER BY n DESC`));

  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
