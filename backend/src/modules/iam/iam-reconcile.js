'use strict';
// iam-reconcile.js — DOI SOAT tai khoan <-> nhan su (dry-run mac dinh).
//
// VAN DE: provisionEmployees() khi tai khoan da ton tai chi cap nhat metadata va
// CHU DONG giu nguyen role cu. Neu role cu bi gan sai (vi du staff co quyen
// finance) thi chay lai provisioning KHONG BAO GIO sua duoc. Dong thoi khong co
// cong cu nao liet ke: tai khoan mo coi, employee chua co tai khoan, employee_code
// trung, tai khoan da nghi viec van active, tai khoan privileged khong co can cu.
//
// NGUYEN TAC:
//   - KHONG tu dong nang/ha quyen hang loat chi dua tren chuc danh.
//   - Dry-run mac dinh: chi bao cao truoc/sau + ly do, khong ghi.
//   - Quyen NHẠY CAM (privileged) can xac nhan RIENG (allowPrivileged) va luon
//     duoc ghi audit kem ly do.
//   - Apply chay trong MOT transaction: loi => rollback toan bo (khong nua voi).
//   - Moi thay doi role deu ghi audit_log trong cung transaction.
//   - Khong bao gio xuat password hash / token.

const { tx } = require('../../common/db');
const { roleForEmployee, PRIVILEGED_ROLES } = require('./role-mapping');

const FINDINGS = {
  ORPHAN_ACCOUNT: 'tai_khoan_khong_co_employee',
  MISSING_ACCOUNT: 'employee_chua_co_tai_khoan',
  DUPLICATE_EMPLOYEE_CODE: 'employee_code_trung',
  ROLE_MISMATCH: 'role_khong_phu_hop',
  INACTIVE_EMPLOYEE_ACTIVE_ACCOUNT: 'da_nghi_viec_van_active',
  UNACTIVATED_ACCOUNT: 'tai_khoan_chua_kich_hoat',
  DEPT_SCOPE_MISMATCH: 'department_scope_khong_dung',
};

/**
 * Thu thập findings. CHI DOC, khong thay doi du lieu.
 * @param {object} [conn] connection co san (test); mac dinh pool.
 */
async function scan(conn = null) {
  const q = async (sql, p) => (conn ? conn.query(sql, p) : require('../../common/db').query(sql, p));
  const findings = [];

  // 1. Tai khoan khong co employee lien ket (employee_code NULL hoac khong ton tai).
  for (const u of await q(`
    SELECT u.id, u.username, u.role, u.employee_code, u.account_status
      FROM users u
     WHERE u.employee_code IS NULL
        OR NOT EXISTS (SELECT 1 FROM employees e WHERE e.code = u.employee_code)
     ORDER BY u.id`)) {
    findings.push({
      type: FINDINGS.ORPHAN_ACCOUNT, user_id: Number(u.id), username: u.username,
      current_role: u.role, account_status: u.account_status, employee_code: u.employee_code,
      // Khong tu y xoa/ha quyen: chi bao cao.
      action: 'review', proposed_role: null,
      reason: u.employee_code ? `employee_code ${u.employee_code} khong ton tai` : 'tai khoan khong gan employee',
    });
  }

  // 2. Employee con lam nhung chua co tai khoan.
  for (const e of await q(`
    SELECT e.id, e.code, e.name, e.dept_code, e.title
      FROM employees e
     WHERE e.status <> 'off'
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_code = e.code)
     ORDER BY e.code`)) {
    findings.push({
      type: FINDINGS.MISSING_ACCOUNT, employee_id: Number(e.id), employee_code: e.code,
      full_name: e.name, dept_code: e.dept_code, title: e.title,
      action: 'provision', reason: 'chua co tai khoan (chay provision-accounts)',
    });
  }

  // 3. employee_code trung tren nhieu tai khoan.
  for (const d of await q(`
    SELECT employee_code, COUNT(*)::int n FROM users
     WHERE employee_code IS NOT NULL GROUP BY employee_code HAVING COUNT(*) > 1`)) {
    findings.push({
      type: FINDINGS.DUPLICATE_EMPLOYEE_CODE, employee_code: d.employee_code, count: d.n,
      action: 'review', reason: `${d.n} tai khoan cung employee_code`,
    });
  }

  // 4. Role khong phu hop voi nhan su (CHI de xuat, khong tu ap dung).
  for (const u of await q(`
    SELECT u.id, u.username, u.role, u.employee_code, e.name, e.dept_code, e.title, e.status
      FROM users u JOIN employees e ON e.code = u.employee_code
     ORDER BY u.id`)) {
    const mapped = roleForEmployee({ code: u.employee_code, name: u.name, dept_code: u.dept_code, title: u.title });
    if (String(mapped.role) !== String(u.role)) {
      findings.push({
        type: FINDINGS.ROLE_MISMATCH, user_id: Number(u.id), username: u.username,
        employee_code: u.employee_code, current_role: u.role, proposed_role: mapped.role,
        privileged: PRIVILEGED_ROLES.has(mapped.role) || PRIVILEGED_ROLES.has(String(u.role)),
        action: 'change_role',
        reason: `${mapped.reason}; hien tai ${u.role} -> de xuat ${mapped.role}`,
      });
    }
  }

  // 5. Da nghi viec nhung tai khoan van active.
  for (const u of await q(`
    SELECT u.id, u.username, u.role, u.employee_code, e.status AS emp_status
      FROM users u JOIN employees e ON e.code = u.employee_code
     WHERE e.status = 'off' AND u.account_status = 'active'
     ORDER BY u.id`)) {
    findings.push({
      type: FINDINGS.INACTIVE_EMPLOYEE_ACTIVE_ACCOUNT, user_id: Number(u.id), username: u.username,
      current_role: u.role, action: 'review',
      reason: 'nhan su da nghi nhung tai khoan van active',
    });
  }

  // 6. Tai khoan pending chua kich hoat qua lau (co token het han / khong con token).
  for (const u of await q(`
    SELECT u.id, u.username, u.role, u.employee_code, u.created_at
      FROM users u
     WHERE u.account_status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM user_activation_tokens t
                        WHERE t.user_id = u.id AND t.used_at IS NULL AND t.expires_at > CURRENT_TIMESTAMP)
     ORDER BY u.id`)) {
    findings.push({
      type: FINDINGS.UNACTIVATED_ACCOUNT, user_id: Number(u.id), username: u.username,
      current_role: u.role, action: 'review',
      reason: 'tai khoan pending khong con token kich hoat hop le',
    });
  }

  // 7. Department scope thieu / sai so voi employee.
  for (const r of await q(`
    SELECT u.id, u.username, u.role, u.employee_code, e.dept_code,
           rd.dept_code AS scope_dept
      FROM users u
      JOIN employees e ON e.code = u.employee_code
      LEFT JOIN resource_dept rd ON rd.table_name = 'users' AND rd.record_id = u.id
     WHERE e.status <> 'off'
       AND (rd.dept_code IS NULL OR rd.dept_code <> e.dept_code)
     ORDER BY u.id`)) {
    findings.push({
      type: FINDINGS.DEPT_SCOPE_MISMATCH, user_id: Number(r.id), username: r.username,
      current_role: r.role, expected_dept: r.dept_code, current_dept: r.scope_dept,
      action: 'review', reason: `scope ${r.scope_dept || '(khong co)'} <> employee dept ${r.dept_code}`,
    });
  }

  return findings;
}

/** Tong hop findings thanh bang dem theo loai + theo muc do nhay cam. */
function summarize(findings) {
  const byType = {};
  for (const f of findings) byType[f.type] = (byType[f.type] || 0) + 1;
  const roleChanges = findings.filter((f) => f.action === 'change_role');
  return {
    total: findings.length,
    byType,
    role_changes: roleChanges.length,
    privileged_changes: roleChanges.filter((f) => f.privileged).length,
    provisionable: findings.filter((f) => f.action === 'provision').length,
    needs_review: findings.filter((f) => f.action === 'review').length,
  };
}

/**
 * Ap dung cac thay doi ROLE de xuat trong MOT transaction.
 *
 * @param {object} opts
 * @param {boolean} [opts.apply]           false (mac dinh) = dry-run.
 * @param {boolean} [opts.allowPrivileged] xac nhan quyen cho thay doi privileged.
 * @param {Array<{user_id:number}>} [opts.only] gioi han pham vi (user_id).
 * @param {number|null} [opts.actorId]     nguoi thuc hien (ghi audit).
 * @param {string} [opts.actor]
 * @returns {Promise<{applied:boolean, changes:Array, skipped:Array, summary:object, rollback?:object}>}
 */
async function reconcile({ apply = false, allowPrivileged = false, only = null, actorId = null, actor = 'iam-reconcile' } = {}) {
  const onlyIds = Array.isArray(only) && only.length
    ? new Set(only.map((x) => Number(typeof x === 'object' ? x.user_id : x))) : null;

  const findings = await scan();
  const changes = [];
  const skipped = [];

  for (const f of findings) {
    if (f.action !== 'change_role') continue;
    if (onlyIds && !onlyIds.has(Number(f.user_id))) continue;
    if (f.privileged && !allowPrivileged) {
      skipped.push({ ...f, skip_reason: 'quyen nhay cam: can xac nhan allowPrivileged' });
      continue;
    }
    changes.push({
      user_id: f.user_id, username: f.username, employee_code: f.employee_code,
      before: f.current_role, after: f.proposed_role, reason: f.reason,
      privileged: !!f.privileged,
    });
  }

  const summary = summarize(findings);
  if (!apply) {
    return { applied: false, changes, skipped, summary };
  }
  if (!changes.length) {
    return { applied: true, changes: [], skipped, summary };
  }

  // Trang thai truoc khi apply => du lieu rollback neu con loi sau giao dich.
  const before = changes.map((c) => ({ user_id: c.user_id, role: c.before }));

  await tx(async (conn) => {
    for (const ch of changes) {
      // Chi doi khi role hien tai VAN la gia tri da doc (chong ghi de thay doi moi).
      const r = await conn.run(
        'UPDATE users SET role=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND role=$3',
        [ch.user_id, ch.after, ch.before],
      );
      if (Number(r.rowCount || r.changes || 0) !== 1) {
        throw new Error(`Role cua user ${ch.user_id} da thay doi trong luc doi soat — huy toan bo batch`);
      }
      // Audit trong CUNG transaction: khong the co thay doi quyen ma thieu vet.
      await conn.run(
        `INSERT INTO audit_log(actor, action, table_name, record_id, old_json, new_json)
         VALUES($1,'update','users',$2,$3,$4)`,
        [actorId ? String(actorId) : actor, ch.user_id,
          JSON.stringify({ role: ch.before }), JSON.stringify({ role: ch.after, reason: ch.reason, privileged: ch.privileged })],
      );
    }
  });

  return { applied: true, changes, skipped, summary, rollback: { previous: before } };
}

module.exports = { scan, summarize, reconcile, FINDINGS };
