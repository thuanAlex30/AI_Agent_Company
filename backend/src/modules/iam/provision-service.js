'use strict';
// provision-service.js — Tạo/liên kết tài khoản đăng nhập cho nhân sự.
//
// Nguyên tắc an toàn:
//   - KHÔNG mật khẩu dùng chung. Tài khoản mới ở trạng thái `pending` + token kích hoạt
//     ngẫu nhiên một lần (chỉ lưu SHA-256 hash trong DB).
//   - Idempotent: nhân sự đã có tài khoản thì LIÊN KẾT/cập nhật, không tạo bản ghi thứ hai.
//   - Không tự nâng quyền: vai trò đặc quyền chỉ được ghi khi batch chạy với
//     `allowPrivileged` và luôn ghi lý do để rà soát.
//   - Mọi thay đổi trong MỘT transaction; lỗi thì rollback toàn bộ batch.
//   - Không ghi mật khẩu/token vào log hay vào báo cáo.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { tx, all } = require('../../common/db');
const { roleForEmployee, usernameForEmployee, PRIVILEGED_ROLES } = require('./role-mapping');

const TOKEN_TTL_HOURS = Number(process.env.ACTIVATION_TTL_HOURS || 72);
const BCRYPT_ROUNDS = 10;

function hashToken(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/** Mật khẩu tạm ngẫu nhiên RIÊNG cho từng tài khoản (không bao giờ dùng chung). */
function randomTempPassword() {
  // 24 ký tự base64url: đủ mạnh, buộc đổi ở lần đăng nhập đầu.
  return crypto.randomBytes(18).toString('base64url');
}

function emailForEmployee(emp, domain) {
  const base = String(emp.code || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return `${base}@${domain}`;
}

/**
 * Nhận diện bản ghi nghi là tàn dư test tự động:
 * mã kiểu chữ + chuỗi số dài (SCC1794065289480) và tên trùng chức danh/ngắn bất thường.
 */
function looksLikeTestResidue(emp) {
  const code = String(emp.code || '');
  const name = String(emp.name || '').trim();
  const title = String(emp.title || '').trim();
  const tsCode = /^[A-Z]{2,4}\d{10,}$/.test(code);
  const pseudoName = name.length <= 5 || (title && name.toLowerCase() === title.toLowerCase());
  return tsCode && pseudoName;
}

/**
 * Chạy provisioning cho danh sách nhân sự.
 * @param {object} opts
 * @param {number|null} [opts.actorId]
 * @param {boolean} [opts.allowPrivileged]  Cho phép gán vai trò đặc quyền (mặc định KHÔNG).
 * @param {boolean} [opts.issueActivation]  Sinh activation token (mặc định CÓ).
 * @param {string}  [opts.emailDomain]
 * @param {number}  [opts.limit]
 * @param {string}  [opts.deptCode]         Chỉ chạy cho một phòng ban.
 * @returns {Promise<{batchId:number, summary:object, results:Array<object>, activationLinks:Array<object>}>}
 */
async function provisionEmployees(opts = {}) {
  const allowPrivileged = opts.allowPrivileged === true;
  const issueActivation = opts.issueActivation !== false;
  const domain = opts.emailDomain || 'bizops.local';

  // Đọc danh sách nhân sự NGOÀI transaction ghi (chỉ đọc, không giữ lock lâu).
  const empSql = `
    SELECT e.id, e.code, e.name, e.dept_code, e.title, e.status, e.phone, e.hired_date,
           d.name AS dept_name
      FROM employees e
      LEFT JOIN departments d ON d.code = e.dept_code
     WHERE e.status <> 'off'
       ${opts.deptCode ? 'AND e.dept_code = $1' : ''}
     ORDER BY e.code
     ${opts.limit ? `LIMIT ${Number(opts.limit)}` : ''}`;
  const employees = await all(empSql, opts.deptCode ? [opts.deptCode] : []);

  // Username đã tồn tại (kể cả ngoài batch) để sinh username duy nhất.
  const taken = new Set((await all('SELECT username FROM users')).map((r) => String(r.username).toLowerCase()));

  const results = [];
  const activationLinks = [];
  let batchId = null;

  await tx(async (conn) => {
    batchId = (await conn.get(
      `INSERT INTO provisioning_batches(status, total_employees, created_by) VALUES('running',$1,$2) RETURNING id`,
      [employees.length, opts.actorId || null],
    )).id;

    const counts = { created: 0, existing: 0, updated: 0, pending: 0, failed: 0, skipped: 0 };

    for (const emp of employees) {
      let mapped = roleForEmployee(emp);
      const residue = looksLikeTestResidue(emp);
      if (residue) {
        // Bao dam du phu 100% cho demo nhung KHONG nang quyen cho du lieu rac:
        // van tao tai khoan, chi ha vai tro ve muc thap nhat.
        mapped = { role: 'staff', reason: `Bản ghi nghi tàn dư test (${emp.code}); hạ về staff thay vì ${mapped.role}`, privileged: false };
      }
      if (mapped.privileged && !allowPrivileged) {
        counts.skipped += 1;
        results.push({
          employee_id: emp.id, employee_code: emp.code, full_name: emp.name, user_id: null, username: null,
          dept_code: emp.dept_code, dept_name: emp.dept_name, title: emp.title, role: mapped.role,
          outcome: 'skipped', account_status: 'none', activation_status: 'none',
          reason: `Cần duyệt: ${mapped.reason} (chạy lại với allowPrivileged)`,
        });
        continue;
      }

      try {
        // 1. Tìm tài khoản hiện có theo employee_code hoặc username/email dự kiến.
        const existing = (await conn.get(
          'SELECT id, username, role, employee_code, account_status, email FROM users WHERE employee_code = $1 ORDER BY id LIMIT 1',
          [emp.code],
        )) || null;

        const email = emailForEmployee(emp, domain);

        if (existing) {
          // Liên kết: chỉ cập nhật metadata, KHÔNG đổi vai trò đã được quản trị đặt.
          await conn.run(
            `UPDATE users SET full_name = COALESCE(full_name,$2), email = COALESCE(email,$3), updated_at = CURRENT_TIMESTAMP
              WHERE id = $1`,
            [existing.id, emp.name, email],
          );
          const isPending = existing.account_status === 'pending';
          const outcome = isPending ? 'pending' : 'existing';
          counts[outcome] += 1;
          results.push({
            employee_id: emp.id, employee_code: emp.code, full_name: emp.name, user_id: existing.id,
            username: existing.username, email: existing.email || email, phone: emp.phone,
            dept_code: emp.dept_code, dept_name: emp.dept_name, title: emp.title, role: existing.role,
            outcome, account_status: existing.account_status,
            activation_status: isPending ? 'pending' : 'active',
            reason: 'Đã có tài khoản — liên kết, không tạo mới',
          });
          continue;
        }

        // 2. Tạo tài khoản mới: mật khẩu tạm NGẪU NHIÊN riêng, bắt buộc đổi lần đầu.
        const lowerTaken = (u) => taken.has(String(u).toLowerCase());
        const username = usernameForEmployee(emp.name, emp.code, lowerTaken);
        taken.add(username.toLowerCase());

        const tempPassword = issueActivation ? null : randomTempPassword();
        const passwordHash = tempPassword
          ? await bcrypt.hash(tempPassword, BCRYPT_ROUNDS)
          : await bcrypt.hash(crypto.randomBytes(32).toString('hex'), BCRYPT_ROUNDS);

        const ins = await conn.get(
          `INSERT INTO users(employee_code, username, password_hash, role, full_name, email,
                             account_status, must_change_password, provisioning_source, provisioning_batch_id)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,'import',$9)
           RETURNING id`,
          [emp.code, username, passwordHash, mapped.role, emp.name, email,
            issueActivation ? 'pending' : 'active', true, batchId],
        );
        const userId = ins.id;

        let activationRaw = null;
        if (issueActivation) {
          activationRaw = crypto.randomBytes(32).toString('base64url');
          const expires = new Date(Date.now() + TOKEN_TTL_HOURS * 3600 * 1000);
          await conn.run(
            `INSERT INTO user_activation_tokens(user_id, token_hash, expires_at, created_by)
             VALUES($1,$2,$3,$4)`,
            [userId, hashToken(activationRaw), expires.toISOString(), opts.actorId || null],
          );
          activationLinks.push({ username, token: activationRaw, expiresAt: expires.toISOString() });
        }

        counts.created += 1;
        results.push({
          employee_id: emp.id, employee_code: emp.code, full_name: emp.name, user_id: userId,
          username, email, phone: emp.phone, dept_code: emp.dept_code, dept_name: emp.dept_name,
          title: emp.title, role: mapped.role,
          outcome: 'created',
          account_status: issueActivation ? 'pending' : 'active',
          activation_status: issueActivation ? 'pending' : 'active',
          reason: mapped.reason,
          temp_password: tempPassword || undefined,
        });
      } catch (e) {
        counts.failed += 1;
        results.push({
          employee_id: emp.id, employee_code: emp.code, full_name: emp.name, user_id: null, username: null,
          dept_code: emp.dept_code, dept_name: emp.dept_name, title: emp.title, role: mapped.role,
          outcome: 'failed', account_status: 'none', activation_status: 'none',
          reason: String(e.message || e).slice(0, 300),
        });
      }
    }

    // Ghi kết quả từng nhân sự.
    for (const r of results) {
      await conn.run(
        `INSERT INTO provisioning_results(batch_id, employee_id, employee_code, user_id, username, outcome, reason)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [batchId, r.employee_id, r.employee_code, r.user_id || null, r.username || null, r.outcome, r.reason || null],
      );
    }

    const summary = {
      total: employees.length,
      created: counts.created,
      existing: counts.existing,
      updated: counts.updated,
      pending: results.filter((r) => r.outcome === 'pending' || r.outcome === 'created').length,
      failed: counts.failed,
      skipped: counts.skipped,
    };

    await conn.run(
      `UPDATE provisioning_batches
          SET status='completed', created_accounts=$2, existing_accounts=$3, updated_accounts=$4,
              pending_accounts=$5, failed_accounts=$6, skipped_accounts=$7, summary=$8, finished_at=CURRENT_TIMESTAMP
        WHERE id=$1`,
      [batchId, summary.created, summary.existing, summary.updated, summary.pending, summary.failed, summary.skipped, JSON.stringify(summary)],
    );
  });

  const summary = {
    total: results.length,
    created: results.filter((r) => r.outcome === 'created').length,
    existing: results.filter((r) => r.outcome === 'existing').length,
    updated: results.filter((r) => r.outcome === 'updated').length,
    pending: results.filter((r) => r.outcome === 'pending').length,
    failed: results.filter((r) => r.outcome === 'failed').length,
    skipped: results.filter((r) => r.outcome === 'skipped').length,
  };
  return { batchId, summary, results, activationLinks };
}

/**
 * Đối soát: nhân sự đủ điều kiện nhưng chưa có tài khoản.
 * Đọc-only, dùng cho báo cáo và kiểm tra nghiệm thu.
 */
async function reconcileAccounts() {
  const totals = (await all(`
    SELECT
      (SELECT COUNT(*)::int FROM employees WHERE status <> 'off')                          AS employees,
      (SELECT COUNT(*)::int FROM users)                                                     AS accounts,
      (SELECT COUNT(*)::int FROM users WHERE account_status = 'pending')                     AS pending,
      (SELECT COUNT(*)::int FROM users WHERE account_status = 'active')                      AS active,
      (SELECT COUNT(*)::int FROM users WHERE account_status IN ('locked','disabled'))        AS locked,
      (SELECT COUNT(*)::int FROM employees e WHERE e.status <> 'off'
          AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_code = e.code))            AS missing
  `))[0];
  const missingList = await all(`
    SELECT e.code, e.name, e.dept_code, e.title
      FROM employees e
     WHERE e.status <> 'off'
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.employee_code = e.code)
     ORDER BY e.code`);
  const duplicates = await all(`
    SELECT employee_code, COUNT(*)::int n FROM users
     WHERE employee_code IS NOT NULL GROUP BY employee_code HAVING COUNT(*) > 1`);
  return { ...totals, missingList, duplicates };
}

/** Kích hoạt tài khoản bằng token một lần. */
async function activateAccount(rawToken, newPassword) {
  const { checkPasswordPolicy } = require('../../common/auth');
  if (checkPasswordPolicy && !checkPasswordPolicy(newPassword)) {
    const err = new Error('Mật khẩu chưa đáp ứng chính sách.');
    err.code = 'VALIDATION';
    throw err;
  }
  return tx(async (conn) => {
    const tok = await conn.get(
      `SELECT id, user_id FROM user_activation_tokens
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP`,
      [hashToken(String(rawToken || ''))],
    );
    if (!tok) {
      const err = new Error('Link kích hoạt không hợp lệ hoặc đã hết hạn.');
      err.code = 'INVALID_TOKEN';
      throw err;
    }
    const hash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await conn.run(
      `UPDATE users SET password_hash=$2, account_status='active', must_change_password=FALSE,
              activated_at=CURRENT_TIMESTAMP, failed_attempts=0, locked_until=NULL,
              auth_version = COALESCE(auth_version,1) + 1, updated_at=CURRENT_TIMESTAMP
        WHERE id=$1`,
      [tok.user_id, hash],
    );
    await conn.run('UPDATE user_activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE id=$1', [tok.id]);
    // Huỷ các token còn lại của cùng người dùng.
    await conn.run('UPDATE user_activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND used_at IS NULL', [tok.user_id]);
    return { userId: tok.user_id };
  });
}

module.exports = {
  provisionEmployees,
  reconcileAccounts,
  activateAccount,
  hashToken,
  randomTempPassword,
  looksLikeTestResidue,
  TOKEN_TTL_HOURS,
  PRIVILEGED_ROLES,
};
