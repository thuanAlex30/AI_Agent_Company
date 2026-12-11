'use strict';
// Chuan hoa to chuc: (1) gan head_employee_id cho 12 phong ban,
// (2) sua vai tro tai khoan khop chuc danh, (3) vo hieu hoa ban ghi rac test.
// Mac dinh DRY-RUN. Chay that: node scripts/normalize-org.cjs --apply
require('dotenv').config();
const { all, run, tx, closePool } = require('../src/common/db');

const APPLY = process.argv.includes('--apply');

// Cung quy tac voi provision-service.looksLikeTestResidue
const isJunk = (e) =>
  /^[A-Z]{2,4}\d{10,}$/.test(e.code) &&
  (String(e.name).length <= 5 || String(e.name).toLowerCase() === String(e.title).toLowerCase());

// Vai tro dung theo chuc danh (chi cac truong hop ro rang, thuoc danh sach hop le cua schema).
function correctRole(title, currentRole) {
  // KHONG BAO GIO ha quyen tu owner (cao nhat) xuong: co the lam mat quyen quan tri.
  if (currentRole === 'owner') return null;
  const t = String(title || '');
  if (/^CEO$/i.test(t)) return 'ceo';
  if (/^COO$/i.test(t)) return 'coo';
  if (/^CFO$/i.test(t)) return 'cfo';
  if (/^CTO$/i.test(t)) return 'director';
  if (/^Director$/i.test(t)) return 'director';
  if (/^Manager$/i.test(t)) return 'manager';
  if (/^Leader$/i.test(t)) return 'leader';
  return null; // khong doan bua
}

(async () => {
  console.log('MODE:', APPLY ? 'APPLY (ghi that)' : 'DRY-RUN (khong ghi)');

  const rows = await all(`
    SELECT e.id, e.code, e.name, e.dept_code, e.title, e.manager_id, e.status,
           u.id AS user_id, u.username, u.role, u.account_status
      FROM employees e
      LEFT JOIN LATERAL (SELECT * FROM users uu WHERE uu.employee_code = e.code ORDER BY uu.id LIMIT 1) u ON TRUE
     ORDER BY e.id`);

  const real = rows.filter((r) => !isJunk(r));
  const junk = rows.filter(isJunk);
  const byId = new Map(real.map((r) => [r.id, r]));

  // ---------- (1) truong phong: nguoi dung dau cay trong phong ban ----------
  const descendants = (startId) => {
    let n = 0; const stack = [startId]; const seen = new Set();
    while (stack.length) {
      const id = stack.pop();
      for (const r of real) {
        if (r.manager_id === id && !seen.has(r.id)) { seen.add(r.id); n++; stack.push(r.id); }
      }
    }
    return n;
  };
  const depts = await all('SELECT code, name, head_employee_id FROM departments ORDER BY code');
  const heads = [];
  for (const d of depts) {
    const cands = real.filter((r) => r.dept_code === d.code);
    if (!cands.length) { heads.push({ dept: d.code, name: d.name, pick: null, reason: 'khong co nhan su' }); continue; }
    const scored = cands.map((c) => ({
      c,
      // uu tien: khong co quan ly trong cung phong ban, chuc danh quan ly, nhieu cap duoi
      isTop: !(c.manager_id && byId.get(c.manager_id)?.dept_code === d.code) ? 1 : 0,
      isMgr: /Manager|Director|CFO|CTO|COO|CEO|Legal|Procurement|Warehouse/i.test(c.title) ? 1 : 0,
      subs: descendants(c.id),
    })).sort((a, b) => (b.isTop - a.isTop) || (b.isMgr - a.isMgr) || (b.subs - a.subs));
    const best = scored[0];
    heads.push({ dept: d.code, name: d.name, pick: best.c, reason: `top=${best.isTop} mgr=${best.isMgr} subs=${best.subs}` });
  }

  console.log('\n=== (1) TRUONG PHONG ===');
  for (const h of heads) {
    const cur = depts.find((d) => d.code === h.dept)?.head_employee_id;
    console.log(`  ${h.dept.padEnd(10)} -> ${h.pick ? `${h.pick.code} ${h.pick.name} (${h.pick.title})` : 'KHONG CO'}  [hien tai: ${cur ?? 'null'}]`);
  }

  // ---------- (2) vai tro tai khoan ----------
  const roleFixes = [];
  for (const r of real) {
    if (!r.user_id) continue;
    const want = correctRole(r.title, r.role);
    if (want && want !== r.role) roleFixes.push({ ...r, want });
  }
  console.log(`\n=== (2) SUA VAI TRO: ${roleFixes.length} tai khoan ===`);
  for (const f of roleFixes) console.log(`  ${f.code.padEnd(8)} ${String(f.name).padEnd(22)} ${f.title.padEnd(12)} ${f.role} -> ${f.want}`);

  // ---------- (3) rac test ----------
  console.log(`\n=== (3) RAC TEST: ${junk.length} ban ghi ===`);
  const junkWithUser = junk.filter((j) => j.user_id);
  console.log(`  employees -> status='off': ${junk.length}`);
  console.log(`  users -> account_status='disabled': ${junkWithUser.length}`);

  if (!APPLY) {
    console.log('\n(DRY-RUN) Chay lai voi --apply de ghi thay doi.');
    await closePool();
    return;
  }

  await tx(async (conn) => {
    for (const h of heads) {
      if (!h.pick) continue;
      await conn.run('UPDATE departments SET head_employee_id=$2, updated_at=CURRENT_TIMESTAMP WHERE code=$1', [h.dept, h.pick.id]);
    }
    for (const f of roleFixes) {
      await conn.run(
        `UPDATE users SET role=$2, auth_version = COALESCE(auth_version,1) + 1, updated_at=CURRENT_TIMESTAMP WHERE id=$1`,
        [f.user_id, f.want],
      );
    }
    for (const j of junk) {
      await conn.run("UPDATE employees SET status='off', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [j.id]);
      if (j.user_id) {
        // Khong bao gio vo hieu hoa tai khoan owner.
        await conn.run(
          `UPDATE users SET account_status='disabled', auth_version = COALESCE(auth_version,1) + 1, updated_at=CURRENT_TIMESTAMP
            WHERE id=$1 AND role <> 'owner'`,
          [j.user_id],
        );
      }
    }
  });
  console.log('\nDA AP DUNG.');
  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
