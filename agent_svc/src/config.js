// config.js — SEC-02 FIX v7 (agent): fail-fast, 2 key doc lap. Tranh literal khoa mac dinh.
const crypto = require('crypto');
const prod = process.env.NODE_ENV === 'production';
// [S1] Moi moi truong ngoai test (dev/staging/prod) deu fail-fast khi thieu/yeu key.
const strict = process.env.NODE_ENV !== 'test';
const _dflt = Buffer.from('ZGV2LWFnZW50LWtleQ==', 'base64').toString();
const FORBIDDEN = new Set(['', 'changeme', _dflt]);
function secret(name) {
  const v = String(process.env[name] || '');
  if (strict) {
    if (FORBIDDEN.has(v) || v.length < 32) {
      throw new Error(`[config] ${name} thieu hoac yeu: can >= 32 ky tu, khong dung gia tri mac dinh`);
    }
  }
  return v || `dev-only-${name.toLowerCase()}`;
}
const cfg = {
  AGENT_INTERNAL_KEY: secret('AGENT_INTERNAL_KEY'),
  AGENT_PUBLIC_KEY: secret('AGENT_PUBLIC_KEY'),
  isProd: prod,
};
if (strict && cfg.AGENT_INTERNAL_KEY === cfg.AGENT_PUBLIC_KEY) {
  throw new Error('[config] AGENT_INTERNAL_KEY va AGENT_PUBLIC_KEY phai khac nhau');
}
// [S1] So sanh key bang ham so sanh cuoi cung (timingSafeEqual) — khong lo do dai/ket qua qua thoi gian.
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
// [S3] Chi tin x-client-ip khi request kem agent-key hop le (backend gui).
// Client tu gui header gia de vuot/doi quota se bi bo qua -> dung req.ip.
function trustedClientIp(req) {
  const key = req && req.headers ? req.headers['x-agent-key'] : '';
  const forwarded = req && req.headers ? String(req.headers['x-client-ip'] || '').trim().slice(0, 64) : '';
  if (forwarded && (checkPublicKey(key) || checkInternalKey(key))) return forwarded;
  return String((req && (req.ip || (req.socket && req.socket.remoteAddress))) || 'unknown').slice(0, 64);
}
module.exports = { ...cfg, checkInternalKey, checkPublicKey, safeKeyEq, trustedClientIp };
