'use strict';
// Provision tai khoan cho nhan su chua co tai khoan, roi doi soat.
// Chay: node scripts/provision-accounts.cjs [--allow-privileged] [--dept=CODE]
require('dotenv').config();
const { provisionEmployees, reconcileAccounts } = require('../src/modules/iam/provision-service');
const { closePool } = require('../src/common/db');

(async () => {
  if (!await require('./_safety.cjs').confirmAccountOp('provision-accounts')) return;
  const allowPrivileged = process.argv.includes('--allow-privileged');
  const deptArg = process.argv.find((a) => a.startsWith('--dept='));
  const deptCode = deptArg ? deptArg.split('=')[1] : undefined;

  console.log('=== BEFORE ===');
  const before = await reconcileAccounts();
  console.log({ employees: before.employees, accounts: before.accounts, missing: before.missing, pending: before.pending, duplicates: before.duplicates.length });

  console.log('\n=== PROVISIONING ===');
  const res = await provisionEmployees({ allowPrivileged, deptCode, issueActivation: true });
  console.log('batchId:', res.batchId);
  console.log('summary:', res.summary);
  console.log('activation links issued:', res.activationLinks.length);
  const byOutcome = {};
  res.results.forEach((r) => { byOutcome[r.outcome] = (byOutcome[r.outcome] || 0) + 1; });
  console.log('outcomes:', byOutcome);
  const failed = res.results.filter((r) => r.outcome === 'failed');
  if (failed.length) console.log('Failed count', failed.length);
  const skipped = res.results.filter((r) => r.outcome === 'skipped');
  if (skipped.length) console.log('SKIPPED (can duyet):', skipped.map((s) => s.employee_code + ' (' + s.role + ')').join(', '));

  console.log('\n=== AFTER ===');
  const after = await reconcileAccounts();
  console.log({ employees: after.employees, accounts: after.accounts, missing: after.missing, pending: after.pending, active: after.active, duplicates: after.duplicates.length });

  await closePool();
})().catch((e) => { console.error('Account operation failed', /^[A-Z0-9_]{3,32}$/.test(e.code) ? e.code : 'check configuration and target'); process.exit(1); });
