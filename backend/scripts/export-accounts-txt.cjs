'use strict';
// Xuat file TXT ban giao: BIZOPS_FULL_EMPLOYEE_ACCOUNTS.txt
// Chay: node scripts/export-accounts-txt.cjs [--kind=full|success|pending|failed]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { all, closePool } = require('../src/common/db');
const { buildReport, fileNameFor, filterAccounts } = require('../src/modules/iam/account-report');

(async () => {
  if (!await require('./_safety.cjs').confirmAccountOp('export-accounts-txt')) return;
  const dir = require('./_safety.cjs').privateOutputDir();
  const kindArg = process.argv.find((a) => a.startsWith('--kind='));
  const kind = kindArg ? kindArg.split('=')[1] : 'full';

  const rows = await all(`
    SELECT e.code AS employee_code, e.name AS full_name, e.phone, e.dept_code, d.name AS dept_name,
           e.title, u.username, u.email, u.role, u.account_status,
           CASE WHEN u.account_status = 'pending' THEN 'pending' ELSE 'active' END AS activation_status,
           to_char(u.created_at, 'YYYY-MM-DD HH24:MI') AS created_at
      FROM employees e
      LEFT JOIN departments d ON d.code = e.dept_code
      LEFT JOIN LATERAL (
        SELECT * FROM users uu WHERE uu.employee_code = e.code ORDER BY uu.id LIMIT 1
      ) u ON TRUE
     WHERE e.status <> 'off'
     ORDER BY e.code`);

  const accounts = rows.map((r) => ({
    ...r,
    outcome: r.username ? (r.account_status === 'pending' ? 'pending' : 'existing') : 'failed',
    activation_method: r.account_status === 'pending' ? 'One-time activation link' : 'Already active',
    reason: r.username ? undefined : 'Chưa có tài khoản (vai trò đặc quyền cần quản trị duyệt)',
  }));

  const filtered = filterAccounts(accounts, kind);
  const content = buildReport(filtered, { generatedAt: new Date(), generatedBy: 'export-accounts-txt', batchId: 1 });
  const file = path.join(dir, fileNameFor(kind));
  fs.writeFileSync(file, content, { encoding:'utf8', mode:0o600, flag:'wx', flush:true });

  console.log('Private export completed');
  console.log('Records:', filtered.length, '| Bytes:', Buffer.byteLength(content));
  const counts = {};
  filtered.forEach((a) => { counts[a.outcome] = (counts[a.outcome] || 0) + 1; });
  console.log('By outcome:', counts);
  await closePool();
})().catch((e) => { console.error('Account operation failed', /^[A-Z0-9_]{3,32}$/.test(e.code) ? e.code : 'check configuration and target'); process.exit(1); });
