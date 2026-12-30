'use strict';
// Demo: kich hoat toan bo tai khoan dang pending bang MAT KHAU NGAU NHIEN RIENG tung tai khoan.
// KHONG dung chung mat khau. Ket qua ghi ra ACCOUNT_OUTPUT_DIR, khong vao DB dang plaintext.
// Chay: node scripts/demo-activate-all.cjs
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { all, get, tx, closePool } = require('../src/common/db');
const { confirmAccountOp } = require('./_safety.cjs');

(async () => {
  if (!await confirmAccountOp('demo-activate-all')) { await closePool().catch(() => {}); return; }
  const outDir = require('./_safety.cjs').privateOutputDir();
  const pending = await all(
    "SELECT id, username, employee_code, role FROM users WHERE account_status = 'pending' ORDER BY id",
  );
  console.log('pending accounts:', pending.length);
  const creds = [];
  for (const u of pending) {
    // 16 ky tu base64url: du manh cho demo, moi tai khoan mot gia tri khac nhau.
    const pw = crypto.randomBytes(12).toString('base64url');
    const hash = await bcrypt.hash(pw, 10);
    creds.push({ ...u, password:pw, hash });
  }
  await tx(async conn => {
    for (const u of creds) {
      const updated = await conn.run(
        `UPDATE users SET password_hash=$2, account_status='active', must_change_password=TRUE,
                activated_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
          WHERE id=$1 AND account_status='pending' AND username=$3`,
        [u.id, u.hash, u.username],
      );
      if (updated.changes !== 1) throw Error('Account changed');
      await conn.run('UPDATE user_activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND used_at IS NULL', [u.id]);
    }

    const file = path.join(outDir, 'DEMO_CREDENTIALS.txt');
    const lines = [
      'BIZOPS AI - DEMO ACCOUNT CREDENTIALS (tam thoi, KHONG commit)',
      'Generated: ' + new Date().toISOString(),
      'Moi tai khoan mot mat khau rieng. Bat buoc doi o lan dang nhap dau.',
      '='.repeat(60),
      ...creds.map((c) => `${c.username} | ${c.employee_code || '-'} | ${c.role} | ${c.password}`),
    ];
    fs.writeFileSync(file, lines.join('\n'), { encoding:'utf8', mode:0o600, flag:'wx', flush:true });
  });
  console.log('activated:', creds.length);

  const summary = await get(`SELECT
      COUNT(*)::int total,
      COUNT(*) FILTER (WHERE account_status='pending')::int pending,
      COUNT(*) FILTER (WHERE account_status='active')::int active
    FROM users`);
  console.log(summary);
  await closePool();
})().catch((e) => { console.error('Account operation failed', /^[A-Z0-9_]{3,32}$/.test(e.code) ? e.code : 'check configuration and target'); process.exit(1); });
