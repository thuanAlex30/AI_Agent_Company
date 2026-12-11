'use strict';
// Them permission doc RIENG cho tung module thay vi dung chung 'orders.read'.
// Vi sao: 'orders.read' dang mo dong thoi Sales, Marketing, CSKH, Ops/Kho, Product, QA, IT.
// Chay: node scripts/split-module-permissions.cjs [--apply]
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'docs', 'contract', 'roles-permissions.json');
const APPLY = process.argv.includes('--apply');

// Vai tro nao that su thuoc tung module (dua tren phong ban + cap quan ly).
const MGMT = ['manager', 'director', 'coo', 'ceo', 'owner'];
const NEW_PERMS = {
  'cskh.tickets.read': ['cskh', 'leader', ...MGMT],
  'marketing.campaigns.read': ['marketing', ...MGMT],
  'it.incidents.read': ['it', ...MGMT],
  'product.features.read': ['product', 'qa', ...MGMT],
  'qa.checks.read': ['qa', ...MGMT],
};

const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const matrix = doc.matrix || {};

let added = 0; let skipped = 0;
for (const [perm, roles] of Object.entries(NEW_PERMS)) {
  if (matrix[perm]) { skipped++; console.log(`  SKIP (da co): ${perm}`); continue; }
  matrix[perm] = Array.from(new Set(roles)).sort();
  added++;
  console.log(`  ADD: ${perm} -> ${matrix[perm].join(',')}`);
}
console.log(`\nMODE: ${APPLY ? 'APPLY' : 'DRY-RUN'} | them ${added}, bo qua ${skipped}`);

if (APPLY && added) {
  // Sap xep lai key cho giong dinh dang goc (alphabet).
  doc.matrix = Object.fromEntries(Object.entries(matrix).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log('Wrote:', FILE);
}
