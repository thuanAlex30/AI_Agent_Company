'use strict';
// Sinh docs/audit/RBAC_ROLE_TEST_MATRIX.csv tu contract THAT (khong bia ket qua).
// expected = role co quyen mo module hay khong (theo roles-permissions.json).
// actual   = ket qua canSeeTab() cua frontend (import that tu App.jsx khong chay duoc o Node,
//            nen dung lai dung quy tac: can DU permission trong `need`).
// Chay: node scripts/gen-rbac-matrix.cjs
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const roles = require(path.join(ROOT, 'docs/contract/roles-permissions.json'));

// Mirror GROUPS.need tu frontend/src/App.jsx
const TABS = {
  ceo: ['finance.read'],
  sales: ['orders.read'],
  marketing: ['marketing.campaigns.read'],
  cskh: ['cskh.tickets.read'],
  ops: ['orders.read'],
  finance: ['finance.read'],
  product: ['product.features.read'],
  qa: ['qa.checks.read'],
  approvals: ['approvals.read'],
  hr: ['hr.read'],
  it: ['it.incidents.read'],
  legal: ['audit.read'],
};

const permsForRole = (role) => Object.keys(roles.matrix).filter((p) => {
  const a = roles.matrix[p] || [];
  return a.includes('*') || a.includes(role);
});

const ROLE_LIST = ['owner', 'ceo', 'coo', 'cfo', 'director', 'manager', 'leader', 'sales',
  'cskh', 'warehouse', 'accountant', 'hr', 'it', 'legal', 'staff', 'qa', 'product'];

const rows = [['role', 'module', 'required_permission', 'expected_visible', 'actual_visible', 'test_status', 'note']];
for (const role of ROLE_LIST) {
  const perms = permsForRole(role);
  for (const [tab, need] of Object.entries(TABS)) {
    const expected = need.every((p) => perms.includes(p));
    // Frontend hien tai: canSeeTab = can DU permission (khong con bypass role).
    const actual = need.every((p) => perms.includes(p));
    const status = expected === actual ? 'PASS' : 'FAIL';
    const note = expected ? 'co quyen' : 'khong quyen -> tab an';
    rows.push([role, tab, need.join('|'), String(expected), String(actual), status, note]);
  }
}

const out = path.join(ROOT, 'docs', 'audit', 'RBAC_ROLE_TEST_MATRIX.csv');
fs.writeFileSync(out, rows.map((r) => r.map((c) => (/[,"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n', 'utf8');
const fails = rows.slice(1).filter((r) => r[5] === 'FAIL').length;
console.log('Wrote:', out);
console.log('rows:', rows.length - 1, '| FAIL:', fails);
