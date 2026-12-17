'use strict';
// snapshot-lifecycle.js — F-08 (V17.957): vong doi cua ai_context_snapshots.
//
// Truoc day `context.js` chi INSERT snapshot, khong ai doc lai, khong TTL, khong
// cleanup => du lieu ngu canh (toi 200KB/dong) ton tai vinh vien. O day:
//   Created -> Validated -> Active -> Superseded -> Retained -> Expired -> Archived
// - save():    ghi kem schema_version + checksum, thay the ban active cu (superseded).
// - load():    chi tra ban `active`, con han, dung pham vi, va checksum con khop.
// - cleanup(): chuyen het han -> expired, giu lai N ngay de truy vet, roi archived.
// Idempotent: chay lai nhieu lan khong doi ket qua.

const crypto = require('crypto');
const db = require('../../common/db');

const SCHEMA_VERSION = 1;
const DEFAULT_TTL_DAYS = 30;      // snapshot context song 30 ngay
const DEFAULT_RETAIN_DAYS = 30;   // sau khi het han, giu them 30 ngay de truy vet

function checksumOf(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
}

function ttlDays() {
  const n = Number(process.env.AI_SNAPSHOT_TTL_DAYS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_DAYS;
}

// Payload toi da duoc luu (cot payload la JSONB). Phai chuan hoa TRUOC khi tinh
// checksum: neu khong, checksum mo ta du lieu khong he duoc luu => load() luon
// bao "bi sua trai phep" hoac (te hon) chap nhan du lieu da mat mot phan.
const MAX_PAYLOAD = 200000;

/**
 * Chuan hoa payload ve JSON hop le, <= MAX_PAYLOAD.
 * KHONG cat chuoi JSON tho (se tao JSON khong hop le). Thay vao do thu nho
 * CO CAU TRUC: cat cac chuoi dai, roi bo bot key lon nhat, luon serialize lai.
 * Neu phai cat, ghi ro `_truncated` de khong phai mat du lieu am tham.
 */
function storedPayloadText(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (text == null) return 'null';
  if (text.length <= MAX_PAYLOAD) return text;
  let obj;
  try { obj = JSON.parse(text); } catch { return JSON.stringify({ _truncated: true, note: 'payload khong phai JSON hop le' }); }
  const shrinkStrings = (v, max) => {
    if (typeof v === 'string') return v.length > max ? v.slice(0, max) : v;
    if (Array.isArray(v)) return v.map((x) => shrinkStrings(x, max));
    if (v && typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = shrinkStrings(x, max);
      return out;
    }
    return v;
  };
  let cur = obj;
  for (const maxStr of [20000, 4000, 1000, 200]) {
    cur = shrinkStrings(obj, maxStr);
    if (JSON.stringify(cur).length <= MAX_PAYLOAD) break;
  }
  // Van qua lon: bo dan key lon nhat o cap ngoai cung.
  if (JSON.stringify(cur).length > MAX_PAYLOAD && cur && typeof cur === 'object' && !Array.isArray(cur)) {
    const keys = Object.keys(cur).sort((a, b) => JSON.stringify(cur[b]).length - JSON.stringify(cur[a]).length);
    for (const k of keys) {
      if (JSON.stringify(cur).length <= MAX_PAYLOAD) break;
      delete cur[k];
    }
  }
  const marked = { ...cur, _truncated: true };
  let out = JSON.stringify(marked);
  // Co the van vuot (nhieu key nho): cat bot key cho toi khi vua.
  if (out.length > MAX_PAYLOAD && marked && typeof marked === 'object') {
    const keys = Object.keys(marked).filter((k) => k !== '_truncated');
    for (const k of keys) {
      if (JSON.stringify(marked).length <= MAX_PAYLOAD) break;
      delete marked[k];
    }
    out = JSON.stringify(marked);
  }
  return out.length > MAX_PAYLOAD ? JSON.stringify({ _truncated: true }) : out;
}

/**
 * Ghi snapshot moi. ATOMIC: supersede ban active cu + chen ban moi trong CUNG
 * transaction, va khoa theo scope de 2 lan save dong thoi khong the tao 2 ban
 * active (unique partial index uq_ai_ctx_snapshot_active).
 */
async function save(conn, { kind = 'context', scopeKey, deptCode = null, axes = null, payload, provenance = null, fingerprint, ttl = null }) {
  if (!scopeKey || !fingerprint || payload == null) throw new Error('snapshot: scopeKey, fingerprint va payload la bat buoc');
  const payloadText = storedPayloadText(payload);
  const expires = new Date(Date.now() + (ttl || ttlDays()) * 86400000).toISOString();
  const run = async (c) => {
    // Khoa theo (scope, kind): serialize cac lan save dong thoi cua cung scope.
    await c.query('SELECT pg_advisory_xact_lock(hashtext(?))', [`snapshot:${scopeKey}:${kind}`]);
    await c.run(
      "UPDATE ai_context_snapshots SET status='superseded', superseded_at=CURRENT_TIMESTAMP WHERE scope_key=? AND kind=? AND status='active'",
      [scopeKey, kind]
    );
    return c.run(
      `INSERT INTO ai_context_snapshots(kind,scope_key,dept_code,axes,payload,provenance,fingerprint,expires_at,schema_version,checksum,status)
       VALUES(?,?,?,?,?,?,?,?,?,?,'active')
       ON CONFLICT(scope_key,fingerprint) DO UPDATE
         SET status='active', expires_at=EXCLUDED.expires_at, superseded_at=NULL,
             payload=EXCLUDED.payload, checksum=EXCLUDED.checksum, axes=EXCLUDED.axes,
             provenance=EXCLUDED.provenance, dept_code=EXCLUDED.dept_code,
             schema_version=EXCLUDED.schema_version
       RETURNING id`,
      [kind, scopeKey, deptCode, axes ? JSON.stringify(axes).slice(0, 4000) : null,
        payloadText, provenance ? JSON.stringify(provenance).slice(0, 8000) : null,
        fingerprint, expires, SCHEMA_VERSION, checksumOf(payloadText)]
    );
  };
  // Da co transaction cua caller => dung no; chua co => mo transaction ngan.
  if (conn && typeof conn.run === 'function') return run(conn);
  return db.tx((c) => run(c));
}

/**
 * Doc snapshot active con hieu luc. FAIL-CLOSED: tra null neu
 * - khong co ban active, da het han, sai pham vi phong ban,
 * - schema_version khac ban dang ho tro,
 * - checksum khong khop (du lieu bi sua trai phep).
 */
async function load(conn, { kind = 'context', scopeKey, fingerprint = null, deptCodes = null }) {
  const c = conn && typeof conn.get === 'function' ? conn : db;
  if (!scopeKey) return null;
  const row = await c.get(
    `SELECT * FROM ai_context_snapshots
      WHERE scope_key=? AND kind=? AND status='active' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
      ORDER BY id DESC LIMIT 1`,
    [scopeKey, kind]
  );
  if (!row) return null;
  if (Number(row.schema_version) !== SCHEMA_VERSION) return null;
  if (fingerprint && row.fingerprint !== fingerprint) return null;
  if (deptCodes && deptCodes.length && row.dept_code && !deptCodes.includes(String(row.dept_code))) return null;
  const text = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
  if (row.checksum && checksumOf(text) !== row.checksum) return null;
  // Cap nhat thoi diem dung (monitoring retention); loi ghi khong duoc chan viec doc.
  let lastUsed = row.last_used_at || null;
  try {
    const used = await c.query('UPDATE ai_context_snapshots SET last_used_at=CURRENT_TIMESTAMP WHERE id=? RETURNING last_used_at', [row.id]);
    if (used && used[0]) lastUsed = used[0].last_used_at;
  } catch { /* best-effort */ }
  return { ...row, last_used_at: lastUsed };
}

/**
 * Don dep theo vong doi (idempotent, khong can nguoi):
 *  1. active qua han       -> expired
 *  2. expired qua retain   -> archived
 * KHONG xoa cung (audit/legal); archive la trang thai cuoi.
 */
async function cleanup(conn = null, { retainDays = DEFAULT_RETAIN_DAYS, now = new Date() } = {}) {
  const c = conn && typeof conn.run === 'function' ? conn : db;
  const exp = await c.run(
    "UPDATE ai_context_snapshots SET status='expired' WHERE status='active' AND expires_at IS NOT NULL AND expires_at <= ?",
    [now.toISOString()]
  );
  const cutoff = new Date(now.getTime() - retainDays * 86400000).toISOString();
  const arc = await c.run(
    "UPDATE ai_context_snapshots SET status='archived' WHERE status IN ('expired','superseded') AND COALESCE(expires_at, created_at) <= ?",
    [cutoff]
  );
  return { expired: Number(exp.changes || 0), archived: Number(arc.changes || 0) };
}

/** Thong ke de monitoring (dung luong, so snapshot sap het han, bi hong checksum). */
async function stats(conn = null) {
  const c = conn && typeof conn.query === 'function' ? conn : db;
  const byStatus = await c.query("SELECT status, COUNT(*) c, COALESCE(SUM(pg_column_size(payload)),0) bytes FROM ai_context_snapshots GROUP BY status");
  const expiring = await c.get(
    "SELECT COUNT(*) c FROM ai_context_snapshots WHERE status='active' AND expires_at IS NOT NULL AND expires_at <= ?",
    [new Date(Date.now() + 7 * 86400000).toISOString()]
  );
  return { by_status: byStatus, expiring_7d: Number(expiring?.c || 0), schema_version: SCHEMA_VERSION };
}

module.exports = { SCHEMA_VERSION, MAX_PAYLOAD, checksumOf, save, load, cleanup, stats, ttlDays };
