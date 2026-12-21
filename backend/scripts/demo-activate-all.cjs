'use strict';
// Demo: kich hoat toan bo tai khoan dang pending bang MAT KHAU NGAU NHIEN RIENG tung tai khoan.
// KHONG dung chung mat khau. Ket qua ghi ra file tam (da gitignore), khong vao DB dang plaintext.
// Chay: node scripts/demo-activate-all.cjs
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { all, get, tx, closePool } = require('../src/common/db');
const { confirmAccountOp } = require('./_safety.cjs');

(async () => {
  if (!confirmAccountOp('demo-activate-all')) { await closePool().catch(() => {}); return; }
  const pending = await all(
    "SELECT id, username, employee_code, role FROM users WHERE account_status = 'pending' ORDER BY id",
  );
  console.log('pending accounts:', pending.length);
  const creds = [];
  for (const u of pending) {
    // 16 ky tu base64url: du manh cho demo, moi tai khoan mot gia tri khac nhau.
    const pw = crypto.randomBytes(12).toString('base64url');
    const hash = await bcrypt.hash(pw, 10);
    await tx(async (conn) => {
      await conn.run(
        `UPDATE users SET password_hash=$2, account_status='active', must_change_password=TRUE,
                activated_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
          WHERE id=$1`,
        [u.id, hash],
      );
      await conn.run('UPDATE user_activation_tokens SET used_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND used_at IS NULL', [u.id]);
    });
    creds.push({ username: u.username, employee_code: u.employee_code, role: u.role, password: pw });
  }

  const outDir = path.join(__dirname, '..', '..', 'tmp_demo');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, 'DEMO_CREDENTIALS.txt');
  const lines = [
    'BIZOPS AI - DEMO ACCOUNT CREDENTIALS (tam thoi, KHONG commit)',
    'Generated: ' + new Date().toISOString(),
    'Moi tai khoan mot mat khau rieng. Bat buoc doi o lan dang nhap dau.',
    '='.repeat(60),
    ...creds.map((c) => `${c.username} | ${c.employee_code || '-'} | ${c.role} | ${c.password}`),
  ];
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  console.log('activated:', creds.length, '-> wrote', file);

  const summary = await get(`SELECT
      COUNT(*)::int total,
      COUNT(*) FILTER (WHERE account_status='pending')::int pending,
      COUNT(*) FILTER (WHERE account_status='active')::int active
    FROM users`);
  console.log(summary);
  await closePool();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
