'use strict';
// Xuat TXT: danh sach tai khoan that (da chuan hoa) + co cau to chuc.
// Chay: node scripts/export-org-accounts-txt.cjs
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { all, closePool } = require('../src/common/db');
const { safe } = require('../src/modules/iam/account-report');

const LINE = '='.repeat(60);

(async () => {
  if (!await require('./_safety.cjs').confirmAccountOp('export-org-accounts-txt')) return;
  const dir = require('./_safety.cjs').privateOutputDir();
  const rows = await all(`
    SELECT e.code AS employee_code, e.name AS full_name, e.title, e.dept_code, d.name AS dept_name,
           m.code AS manager_code, m.name AS manager_name,
           (d.head_employee_id = e.id) AS is_head,
           u.username, u.email, u.role, u.account_status, u.phone_emp,
           to_char(u.created_at, 'YYYY-MM-DD HH24:MI') AS created_at
      FROM employees e
      LEFT JOIN departments d ON d.code = e.dept_code
      LEFT JOIN employees m ON m.id = e.manager_id
      LEFT JOIN LATERAL (
        SELECT uu.*, e.phone AS phone_emp FROM users uu WHERE uu.employee_code = e.code ORDER BY uu.id LIMIT 1
      ) u ON TRUE
     WHERE e.status <> 'off'
     ORDER BY e.dept_code, e.code`);

  const byRole = {};
  const byDept = {};
  const byStatus = {};
  rows.forEach((r) => {
    byRole[r.role || 'none'] = (byRole[r.role || 'none'] || 0) + 1;
    byDept[r.dept_code] = (byDept[r.dept_code] || 0) + 1;
    byStatus[r.account_status || 'none'] = (byStatus[r.account_status || 'none'] || 0) + 1;
  });

  const heads = await all(`
    SELECT d.code, d.name, e.code AS emp_code, e.name AS emp_name, e.title, u.role
      FROM departments d
      LEFT JOIN employees e ON e.id = d.head_employee_id
      LEFT JOIN LATERAL (SELECT role FROM users uu WHERE uu.employee_code = e.code ORDER BY uu.id LIMIT 1) u ON TRUE
     ORDER BY d.code`);

  const out = [];
  out.push(LINE, 'BIZOPS AI - EMPLOYEE ACCOUNTS & ORGANIZATION', LINE, '');
  out.push(`Generated At: ${new Date().toISOString()}`);
  out.push(`Total accounts (active employees): ${rows.length}`);
  out.push('');
  out.push('By account status: ' + Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join('  '));
  out.push('By role: ' + Object.entries(byRole).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join('  '));
  out.push('');
  out.push('--- DEPARTMENT HEADS ---');
  heads.forEach((h) => out.push(`  ${h.code.padEnd(10)} ${String(h.name || '').padEnd(24)} ${h.emp_code || 'null'} ${h.emp_name || ''} (${h.title || '-'}, role=${h.role || '-'})`));
  out.push('');
  out.push('Luu y: khong chua mat khau, hash hay token kich hoat.');
  out.push('');

  let i = 0;
  for (const r of rows) {
    i++;
    out.push(LINE);
    out.push(`EMPLOYEE ${String(i).padStart(3, '0')}${r.is_head ? '  [TRUONG PHONG]' : ''}`);
    out.push(LINE);
    const fields = [
      ['Employee Code', r.employee_code], ['Full Name', r.full_name], ['Username', r.username],
      ['Email', r.email], ['Phone', r.phone_emp],
      ['Department', r.dept_name ? `${r.dept_name} (${r.dept_code})` : r.dept_code],
      ['Position', r.title], ['Role', String(r.role || '').toUpperCase()],
      ['Account Status', String(r.account_status || '').toUpperCase()],
      ['Manager', r.manager_code ? `${r.manager_code} - ${r.manager_name}` : '-'],
      ['Created At', r.created_at],
    ];
    fields.forEach(([k, v]) => { const s = safe(v); if (s !== '') out.push(`${k}: ${s}`); });
    out.push('');
  }
  out.push(LINE, 'END OF REPORT', LINE);

  const content = out.join('\n');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const file = path.join(dir, `BIZOPS_EMPLOYEE_ACCOUNTS_AND_ORG.${stamp}.txt`);
  fs.writeFileSync(file, content, { encoding:'utf8', mode:0o600, flag:'wx', flush:true });
  console.log('Private export completed');
  console.log('Records:', rows.length, '| Bytes:', Buffer.byteLength(content));
  console.log('Status:', byStatus);
  console.log('Role:', byRole);
  await closePool();
})().catch((e) => { console.error('Account operation failed', /^[A-Z0-9_]{3,32}$/.test(e.code) ? e.code : 'check configuration and target'); process.exit(1); });
