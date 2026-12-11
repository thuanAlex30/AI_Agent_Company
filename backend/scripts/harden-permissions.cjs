'use strict';
// FINAL HARDENING: tach 'orders.read' dung chung thanh permission theo module,
// va them 'executive.dashboard.read' cho tab CEO.
//
// Nguyen tac:
//  - KHONG cap quyen moi rong hon 'orders.read' hien tai cho role thuong.
//  - Moi endpoint duoc phan loai theo nghiep vu that cua no.
//  - Idempotent: permission da co thi bo qua.
//
// Chay: node scripts/harden-permissions.cjs [--apply]
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const FILE = path.join(ROOT, 'docs', 'contract', 'roles-permissions.json');
const APPLY = process.argv.includes('--apply');
const MGMT = ['manager', 'director', 'coo', 'ceo', 'owner'];

// permission moi -> role. Danh sach role la tap con hop ly cua pham vi nghiep vu.
const NEW_PERMS = {
  // Dashboard dieu hanh: CHI dieu hanh cap cao, khong suy tu finance.read.
  'executive.dashboard.read': ['owner', 'ceo'],
  'executive.reports.read': ['owner', 'ceo', 'cfo', 'coo', 'director'],
  // Tong quan phong ban (du lieu toan cong ty theo scope).
  'departments.overview.read': ['owner', 'ceo', 'coo', 'cfo', 'director', 'manager', 'leader', 'hr', 'warehouse'],
  // Rui ro doanh nghiep.
  'risks.read': ['owner', 'ceo', 'cfo', 'coo', 'director', 'manager', 'legal'],
  // Van hanh / kho.
  'ops.alerts.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'warehouse'],
  'products.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'sales', 'warehouse', 'cskh'],
  'suppliers.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'warehouse', 'cfo'],
  'purchase_orders.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'warehouse', 'cfo'],
  'shipments.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'warehouse', 'sales'],
  'sop.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'staff', 'warehouse'],
  // IT.
  'it.health.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'it'],
  // Marketing.
  'marketing.reports.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'marketing'],
  // CSKH: tab CSKH goi sla/csat.
  'cskh.sla.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'leader', 'cskh'],
  'cskh.csat.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'leader', 'cskh'],
  // Sales: tach ro customers / leads / quotes / contracts / kpi.
  'sales.customers.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'sales', 'cskh', 'accountant'],
  'sales.leads.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'sales', 'marketing'],
  'sales.quotes.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'sales'],
  'sales.contracts.read': ['owner', 'ceo', 'coo', 'director', 'manager', 'sales', 'legal', 'accountant'],
  'sales.kpi.read': ['owner', 'ceo', 'coo', 'cfo', 'director', 'manager', 'sales'],
};

// Permission cu -> permission moi thay the. Giu permission cu (deprecated) de khong
// pha API/frontend dang phu thuoc; chi ghi nhan mapping.
const REPLACED = {
  'orders.read': [
    'executive.dashboard.read', 'departments.overview.read', 'risks.read', 'ops.alerts.read',
    'products.read', 'suppliers.read', 'purchase_orders.read', 'shipments.read', 'sop.read',
    'it.health.read', 'marketing.reports.read', 'cskh.sla.read', 'cskh.csat.read',
  ],
};

const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
doc.matrix = doc.matrix || {};
let added = 0; let skipped = 0;
for (const [perm, roles] of Object.entries(NEW_PERMS)) {
  if (doc.matrix[perm]) { skipped++; console.log(`  SKIP (da co): ${perm}`); continue; }
  doc.matrix[perm] = Array.from(new Set(roles)).sort();
  added++;
  console.log(`  ADD ${perm} -> ${doc.matrix[perm].join(',')}`);
}
console.log(`\nMODE: ${APPLY ? 'APPLY' : 'DRY-RUN'} | them ${added}, bo qua ${skipped}`);

// Ghi mapping deprecated (additive, khong xoa permission cu).
doc.deprecated = doc.deprecated || {};
for (const [oldP, news] of Object.entries(REPLACED)) doc.deprecated[oldP] = { replaced_by: news, note: 'Van giu de tuong thich; route da chuyen sang permission moi.' };

if (APPLY) {
  doc.matrix = Object.fromEntries(Object.entries(doc.matrix).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log('Wrote:', FILE);
}
