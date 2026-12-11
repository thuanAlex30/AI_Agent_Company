'use strict';
// Doc-only: dung cay to chuc thuc te tu employees.manager_id, loai ban ghi rac test.
require('dotenv').config();
const { all, closePool } = require('../src/common/db');

// Rac test: ma kieu chu+chuoi so dai VA ten ngan/trung chuc danh (giong provision-service).
const isJunk = (e) => /^[A-Z]{2,4}\d{10,}$/.test(e.code) && (String(e.name).length <= 5 || String(e.name).toLowerCase() === String(e.title).toLowerCase());

(async () => {
  const rows = await all(`
    SELECT e.id, e.code, e.name, e.dept_code, e.title, e.manager_id, e.status,
           u.username, u.role
      FROM employees e
      LEFT JOIN LATERAL (SELECT * FROM users uu WHERE uu.employee_code = e.code ORDER BY uu.id LIMIT 1) u ON TRUE
     ORDER BY e.id`);

  const real = rows.filter((r) => !isJunk(r));
  console.log(`TONG: ${rows.length} nhan su | that: ${real.length} | rac test: ${rows.length - real.length}`);

  const byId = new Map(real.map((r) => [r.id, r]));
  const children = new Map();
  const roots = [];
  for (const r of real) {
    if (r.manager_id && byId.has(r.manager_id)) {
      if (!children.has(r.manager_id)) children.set(r.manager_id, []);
      children.get(r.manager_id).push(r);
    } else roots.push(r);
  }

  console.log(`\nROOTS (khong co quan ly truc tiep): ${roots.length}`);
  for (const r of roots.slice(0, 10)) console.log(`  ${r.code} | ${r.name} | ${r.dept_code} | ${r.title} | role=${r.role}`);

  // In cay tu cac root cap cao nhat (CEO/COO/CTO/CFO...).
  const printed = new Set();
  function walk(node, depth) {
    if (printed.has(node.id) || depth > 4) return;
    printed.add(node.id);
    console.log(`${'  '.repeat(depth)}${node.code} | ${node.name} | ${node.dept_code} | ${node.title} | role=${node.role || '-'}`);
    for (const c of (children.get(node.id) || [])) walk(c, depth + 1);
  }

  console.log('\n=== CAY TU CAC CAP DIEU HANH ===');
  const exec = roots.filter((r) => /CEO|COO|CTO|CFO|Director/i.test(r.title));
  for (const r of exec) walk(r, 0);

  console.log('\n=== TITLE THAT (khong rac) ===');
  const t = {};
  real.forEach((r) => { t[r.title] = (t[r.title] || 0) + 1; });
  Object.entries(t).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${k}: ${v}`));

  console.log('\n=== NHAN SU THAT THEO PHONG BAN ===');
  const d = {};
  real.forEach((r) => { d[r.dept_code] = (d[r.dept_code] || 0) + 1; });
  Object.entries(d).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${k}: ${v}`));

  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
