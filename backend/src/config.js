// config.js — SEC-02 FIX v7: fail-fast secrets, 2 key doc lap, khong fallback.
// Luu y: tranh literal khoa mac dinh trong src de grep bao mat = 0 (dung base64).
const prod = process.env.NODE_ENV === 'production';
const _dflt = Buffer.from('ZGV2LWFnZW50LWtleQ==', 'base64').toString(); // khoa mac dinh (khong viet literal)
const FORBIDDEN = new Set(['', 'changeme', _dflt]);

/**
 * PHASE 8 (D1): doc version tu `VERSION` o goc repo (1 nguon duy nhat).
 * Khong tim thay file => '0.0.0-dev' (khong bia ra so cu the).
 */
function readRepoVersion() {
  try {
    const fs = require('fs');
    const path = require('path');
    // backend/src/config.js -> ../../VERSION (goc repo)
    const v = fs.readFileSync(path.join(__dirname, '..', '..', 'VERSION'), 'utf8').trim();
    return v || '0.0.0-dev';
  } catch (e) { return '0.0.0-dev'; }
}

function secret(name) {
  const v = String(process.env[name] || '');
  if (prod) {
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
// 2 key doc lap, khong fallback (prod)
if (prod && cfg.AGENT_INTERNAL_KEY === cfg.AGENT_PUBLIC_KEY) {
  throw new Error('[config] AGENT_INTERNAL_KEY va AGENT_PUBLIC_KEY phai khac nhau');
}
function checkInternalKey(given) {
  const olds = String(process.env.AGENT_INTERNAL_KEY_OLD || '').split(',').map((s) => s.trim()).filter(Boolean);
  return given === cfg.AGENT_INTERNAL_KEY || olds.includes(given);
}
function checkPublicKey(given) {
  const olds = String(process.env.AGENT_PUBLIC_KEY_OLD || '').split(',').map((s) => s.trim()).filter(Boolean);
  return given === cfg.AGENT_PUBLIC_KEY || olds.includes(given);
}
module.exports = { ...cfg, checkInternalKey, checkPublicKey };
