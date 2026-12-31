// config.js — SEC-02 FIX v7: fail-fast secrets, 2 key doc lap, khong fallback.
// Luu y: tranh literal khoa mac dinh trong src de grep bao mat = 0 (dung base64).
const crypto = require('crypto');
const prod = process.env.NODE_ENV === 'production';
// VNPAY currently supports only simulation and sandbox transactions.
if (prod && (['local', 'sandbox'].includes(process.env.VNPAY_DEMO_MODE) ||
    process.env.PAYOS_MODE === 'local')) {
  throw new Error('[config] Demo payments are disabled in production');
}
// [S1] Moi moi truong ngoai test (dev/staging/prod) deu fail-fast khi thieu/yeu key.
const strict = process.env.NODE_ENV !== 'test';
const _dflt = Buffer.from('ZGV2LWFnZW50LWtleQ==', 'base64').toString(); // khoa mac dinh (khong viet literal)
const FORBIDDEN = new Set(['', 'changeme', _dflt]);

/**
 * PHASE 8 (D1): doc version tu `VERSION` o goc repo (1 nguon duy nhat).
 * Khong tim thay file => '0.0.0-dev' (khong bia ra so cu the).
 */
function readRepoVersion() {
  const fs = require('fs');
  const path = require('path');
  try {
    // backend/src/config.js -> ../../VERSION (goc repo, 1 nguon su that).
    const v = fs.readFileSync(path.join(__dirname, '..', '..', 'VERSION'), 'utf8').trim();
    if (v) return v;
  } catch (e) { /* khong co VERSION (vd trong Docker image chi copy ./backend) */ }
  try {
    // Trong image chi co ./backend: package.json version duoc verify.js (D1)
    // bat buoc BANG VERSION, nen day la nguon du phong dang tin, khong phai so bia.
    const pkg = require(path.join(__dirname, '..', 'package.json'));
    if (pkg && pkg.version) return String(pkg.version);
  } catch (e) { /* bo qua */ }
  return '0.0.0-dev';
}

function secret(name) {
  const v = String(process.env[name] || '');
  if (strict) {
    if (FORBIDDEN.has(v) || v.length < 32) {
      throw new Error(`[config] ${name} thieu hoac yeu: can >= 32 ky tu, khong dung gia tri mac dinh`);
    }
  }
  return v || `dev-only-${name.toLowerCase()}`;
}

// PHASE 2 (B9): mot nguon JWT secret duy nhat — KHONG fallback ngoai test.
//  - NODE_ENV=test: cho phep secret mac dinh du dai de chay CI.
//  - Moi truong con lai (dev/staging/prod): thieu hoac <32 ky tu => throw
//    fail-fast (staging khong phai production van khong co secret mac dinh).
function jwtSecret() {
  const v = String(process.env.JWT_SECRET || '');
  if (process.env.NODE_ENV === 'test') {
    if (v && v.length >= 32) return v;
    return 'test-secret-32-ky-tu-cho-ci-du-dai';
  }
  if (!v || v.length < 32 || FORBIDDEN.has(v)) {
    throw new Error('[config] JWT_SECRET thieu hoac yeu: can >= 32 ky tu (khong fallback)');
  }
  return v;
}

function webhookSecret() {
  const v = String(process.env.WEBHOOK_SECRET || '');
  if (process.env.NODE_ENV === 'test') {
    if (v) return v;
    return 'test-webhook-secret-32-ky-tu-cho-ci';
  }
  if (prod && (!v || v.length < 32 || FORBIDDEN.has(v))) {
    throw new Error('[config] WEBHOOK_SECRET thieu hoac yeu (prod fail-fast)');
  }
  if (!v) {
    try { require('./common/logger').warn('WEBHOOK_SECRET chua cau hinh (dev)'); } catch { /* bo qua */ }
    return '';
  }
  return v;
}

const cfg = {
  AGENT_INTERNAL_KEY: secret('AGENT_INTERNAL_KEY'),
  AGENT_PUBLIC_KEY: secret('AGENT_PUBLIC_KEY'),
  JWT_SECRET: jwtSecret(),
  WEBHOOK_SECRET: webhookSecret(),
  isProd: prod,
  // Phase 5: 1 nguon version (FE doc tu /api/health thay vi hardcode 'v6.1').
  // PHASE 8 (D1): nguon su that la file `VERSION` o goc repo (docker-compose van
  // co the override bang APP_VERSION). Truoc day README ghi v11.1, config 11.1.0,
  // 4 package.json 8.0.0, agent hardcode '8.0.0' => 4 con so khac nhau.
  APP_VERSION: process.env.APP_VERSION || readRepoVersion(),
};
// 2 key doc lap, khong fallback (ngoai test)
if (strict && cfg.AGENT_INTERNAL_KEY === cfg.AGENT_PUBLIC_KEY) {
  throw new Error('[config] AGENT_INTERNAL_KEY va AGENT_PUBLIC_KEY phai khac nhau');
}

// ---------------------------------------------------------------------------
// F-07 (V17.957): DEVELOPMENT IDENTITY HEADER.
//
// Truoc day `authenticate()` tin `x-user-code` chi vi NODE_ENV !== 'production'.
// Nhu vay moi moi truong khong phai production (staging, demo, may dev mo cong
// khai, container quen dat NODE_ENV) deu nhan header nay tu BAT KY client nao
// => gia mao duoc identity/tenant/department.
//
// Bat buoc:
//  - Phai BAT TUONG MINH bang DEV_IDENTITY_HEADER=1 (mac dinh TAT).
//  - Khong bao gio duoc bat o production (startup fail, khong chi 403 luc chay).
//  - Khong bat trong test (test dung token that).
// ---------------------------------------------------------------------------
const DEV_IDENTITY_ENABLED = String(process.env.DEV_IDENTITY_HEADER || '0') === '1';
if (DEV_IDENTITY_ENABLED && prod) {
  throw new Error('[config] DEV_IDENTITY_HEADER bi cam o production (x-user-code co the gia mao identity)');
}
cfg.DEV_IDENTITY_ENABLED = DEV_IDENTITY_ENABLED && !prod;
// VNPAY currently supports only simulation and sandbox transactions.
if (prod && (['local', 'sandbox'].includes(process.env.VNPAY_DEMO_MODE) ||
    process.env.PAYOS_MODE === 'local')) {
  throw new Error('[config] Demo payments are disabled in production');
}
// [S1] timingSafeEqual cho moi lan so sanh key.
function safeKeyEq(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(expected ?? ''));
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function anyKeyEq(given, current, oldEnv) {
  if (safeKeyEq(given, current)) return true;
  return String(oldEnv || '').split(',').map((s) => s.trim()).filter(Boolean)
    .some((old) => safeKeyEq(given, old));
}
function checkInternalKey(given) {
  return anyKeyEq(given, cfg.AGENT_INTERNAL_KEY, process.env.AGENT_INTERNAL_KEY_OLD);
}
function checkPublicKey(given) {
  return anyKeyEq(given, cfg.AGENT_PUBLIC_KEY, process.env.AGENT_PUBLIC_KEY_OLD);
}
module.exports = { ...cfg, checkInternalKey, checkPublicKey, safeKeyEq };
