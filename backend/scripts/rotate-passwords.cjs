'use strict';
// Xoay mat khau NGAU NHIEN RIENG cho tung tai khoan cu (ke ca admin) + xuat TXT.
//
// Chi ap dung cho tai khoan dang dung duoc (account_status='active').
// Khong dong toi tai khoan 'disabled' (rac test da vo hieu hoa).
//
// Mat khau KHONG bao gio luu plaintext vao DB/log: chi ghi ra file TXT trong
// ACCOUNT_OUTPUT_DIR/ (da gitignore) de ban phat hanh roi xoa.
//
// Chay: node scripts/rotate-passwords.cjs [--apply]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { all, tx, closePool } = require('../src/common/db');
const { confirmAccountOp } = require('./_safety.cjs');

const APPLY = process.argv.includes('--apply');

// 20 ky tu base64url (~120 bit) - manh, khong doan duoc, moi tai khoan khac nhau.
const genPassword = () => crypto.randomBytes(15).toString('base64url');

(async () => {
  if (!await confirmAccountOp('rotate-passwords')) return;
  const dir = require('./_safety.cjs').privateOutputDir();
  const users = await all(`
    SELECT u.id, u.username, u.role, u.employee_code, e.name AS full_name, e.dept_code
      FROM users u
      LEFT JOIN employees e ON e.code = u.employee_code
     WHERE u.account_status = 'active'
     ORDER BY u.id`);

  console.log('MODE:', APPLY ? 'APPLY' : 'DRY-RUN');
  console.log('Tai khoan se doi mat khau:', users.length);
  const used = new Set();
  const rows = users.map((u) => {
    let pw = genPassword();
    while (used.has(pw)) pw = genPassword();
    used.add(pw);
    return { ...u, password: pw };
  });
  console.log('Mat khau duy nhat:', used.size, '/', rows.length, used.size === rows.length ? 'OK' : 'LOI TRUNG');

  for (const row of rows) row.hash = await bcrypt.hash(row.password, 10);
  await tx(async conn => {
    for (const r of rows) {
      const updated = await conn.run(
        `UPDATE users SET password_hash=$2, must_change_password=TRUE,
                auth_version = COALESCE(auth_version,1) + 1,
                failed_attempts=0, failed_window_start=NULL, locked_until=NULL,
                updated_at=CURRENT_TIMESTAMP
          WHERE id=$1 AND account_status='active' AND username=$3`,
        [r.id, r.hash, r.username],
      );
      if (updated.changes !== 1) throw Error('Account changed');
      // Thu hoi moi phien dang nhap cu cua tai khoan nay.
      await conn.run('UPDATE refresh_tokens SET revoked=TRUE WHERE user_id=$1 AND revoked=FALSE', [r.id]);
    }

    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const file = path.join(dir, `PASSWORDS_ROTATED.${stamp}.txt`);
    const lines = [
      '='.repeat(70),
      'BIZOPS AI - MAT KHAU MOI (NGAN HAN, KHONG COMMIT)',
      '='.repeat(70),
      `Generated At: ${new Date().toISOString()}`,
      `Total accounts: ${rows.length}`,
      'Moi tai khoan mot mat khau ngau nhien rieng (20 ky tu).',
      'Bat buoc doi mat khau o lan dang nhap dau (must_change_password=true).',
      'Hay phat hanh an toan roi XOA file nay.',
      '',
      'USERNAME             | ROLE        | MA NV    | MAT KHAU',
      '-'.repeat(70),
      ...rows.map((r) => `${r.username.padEnd(20)} | ${String(r.role).padEnd(11)} | ${String(r.employee_code || '-').padEnd(8)} | ${r.password}`),
      '',
    ];
    fs.writeFileSync(file, lines.join('\n'), { encoding:'utf8', mode:0o600, flag:'wx', flush:true });
  });
  console.log('Private export completed');

  const admin = rows.find((r) => r.username === 'admin');
  console.log('admin da doi:', Boolean(admin), '| role:', admin?.role);
  await closePool();
})().catch((e) => { console.error('Account operation failed', /^[A-Z0-9_]{3,32}$/.test(e.code) ? e.code : 'check configuration and target'); process.exit(1); });
