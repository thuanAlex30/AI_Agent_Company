// B1 (P0) — Khóa tài khoản phụ thuộc múi giờ.
// Audit Phụ lục A: login() đặt locked_until = nowISO() (không cộng 15 phút),
// thông báo lại nói "thử lại sau 15 phút".
// Kỳ vọng ĐÚNG (sau Phase 2): locked_until ≈ now + 15 phút (giờ VN).
// Trên code hiện tại: locked_until == nowISO() => test ĐỎ.
const test = require('node:test');
const assert = require('node:assert/strict');
require('../setup');
const { get, run } = require('../../src/common/db');
const { login } = require('../../src/common/auth');

test('B1: sai 5 lần -> locked_until ≈ now+15 phút (sau fix: parse Date dung mui gio)', async () => {
  await run("UPDATE users SET failed_attempts=0, locked_until=NULL WHERE username='kho'");
  for (let i = 0; i < 5; i++) {
    try { await login('kho', 'sai-mat-khau-xyz'); } catch {}
  }
  const u = await get("SELECT failed_attempts, locked_until FROM users WHERE username='kho'");
  assert.ok(Number(u.failed_attempts) >= 5, 'phải đếm đủ 5 lần sai');
  assert.ok(u.locked_until, 'phải có locked_until');
  // Kỳ vọng ĐÚNG (sau Phase 2): locked_until ≈ now + 15 phút.
  // Code hiện tại đặt locked_until = nowISO() (ngay bây giờ) => ĐỎ.
  // So sanh theo epoch. `locked_until` la TIMESTAMPTZ tren PostgreSQL nen driver
  // tra ve JS Date (khong phai chuoi) — phai xu ly ca 2 dang, neu khong se ra NaN
  // va test do gia (do that trong probe: 14.9999 phut = DUNG).
  const parseVN = (s) => {
    if (s instanceof Date) return s.getTime();
    const str = String(s);
    // Chuoi 'YYYY-MM-DD HH:mm:ss' (khong kem mui gio) la gio VN.
    return /[Zz]|[+-]\d{2}:?\d{2}$/.test(str)
      ? new Date(str).getTime()
      : new Date(str.replace(' ', 'T') + '+07:00').getTime();
  };
  const lockedMs = parseVN(u.locked_until);
  const nowMs = Date.now();
  const diffMin = (lockedMs - nowMs) / 60000;
  assert.ok(diffMin >= 13 && diffMin <= 17, `locked_until phải ≈ now+15p (lệch ${diffMin.toFixed(1)} phút, locked_until=${u.locked_until})`);
  await run("UPDATE users SET failed_attempts=0, locked_until=NULL WHERE username='kho'");
});

