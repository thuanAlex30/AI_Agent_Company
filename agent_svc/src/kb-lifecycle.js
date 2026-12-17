// kb-lifecycle.js — AI-02 (V17.957): thu hoi chunk RAG & vong doi tai lieu.
//
// LO HONG TRUOC FIX
//   - `kb_chunks` khong co trang thai. Ingest mac dinh KHONG prune (`--prune` la
//     tuy chon) => chunk cua muc da bi xoa khoi file knowledge van nam lai va
//     van duoc retrieval vector tra ve.
//   - Duong keyword doc thang file va CACHE VINH VIEN (`chunkCache`/`pubCache`):
//     tai lieu da xoa van tra loi duoc den khi restart process.
//   - Khong co tombstone: khong the "thu hoi ngay" trong khi don dep vat ly la
//     bat dong bo.
//
// NGUYEN TAC
//   1. Nguon su that ve noi dung = file knowledge (ingest) VA bang `kb_chunks`
//      (vector). Ca hai phai cung thay doi trang thai khi tai lieu bi thu hoi.
//   2. Retrieval phai kiem tra quyen/trang thai HIEN TAI, khong dua vao cache.
//   3. Thu hoi co hieu luc NGAY (tombstone), don dep vat ly sau.
//   4. Moi thu deu idempotent.

'use strict';

const db = require('./db');
const logger = require('./logger');

// Tombstone trong process: source => { at, reason }. Duong keyword (doc file)
// dung tap nay de loai tru NGAY, khong cho ingest/don dep.
const tombstones = new Map();

function normalizeSource(s) { return String(s || '').trim(); }

/**
 * Thu hoi 1 tap source: tombstone NGAY trong process + danh dau `revoked`
 * trong kb_chunks (neu bang da co cot status). Idempotent.
 *
 * @param {string[]} sources
 * @param {{reason?:string, scope?:string}} [opts]
 * @returns {Promise<{revoked:number, tombstoned:number}>}
 */
async function revoke(sources, { reason = 'thu hoi tai lieu', scope = null } = {}) {
  const list = (sources || []).map(normalizeSource).filter(Boolean);
  if (!list.length) return { revoked: 0, tombstoned: 0 };
  for (const s of list) if (!tombstones.has(s)) tombstones.set(s, { at: new Date().toISOString(), reason });
  let revoked = 0;
  const at = db.nowISO();
  try {
    const r = scope
      ? await db.run(
        "UPDATE kb_chunks SET status='revoked', revoked_at=?, revoked_reason=? WHERE scope=? AND source = ANY(?) AND status <> 'revoked'",
        [at, String(reason).slice(0, 200), scope, list]
      )
      : await db.run(
        "UPDATE kb_chunks SET status='revoked', revoked_at=?, revoked_reason=? WHERE source = ANY(?) AND status <> 'revoked'",
        [at, String(reason).slice(0, 200), list]
      );
    revoked = Number(r.changes || 0);
  } catch (e) {
    // Bang chua migrate: tombstone trong process van co hieu luc, ghi log de khong im lang.
    logger.warn('kb revoke: chua ghi duoc vao kb_chunks', { msg: String(e.message).slice(0, 150) });
  }
  logger.info('kb revoke', { sources: list.length, revoked, reason });
  return { revoked, tombstoned: list.length };
}

/**
 * Thu hoi toan bo chunk cua 1 scope khong con trong danh sach `keep`
 * (dung sau ingest: muc bi xoa khoi file / ca file bi xoa).
 * KHONG xoa vat ly: chi danh dau revoked de truy vet va de retrieval loai tru.
 */
async function revokeMissing(scope, keep, { reason = 'khong con trong nguon knowledge' } = {}) {
  const keepSet = new Set((keep || []).map(normalizeSource));
  let rows;
  try {
    rows = await db.all("SELECT source FROM kb_chunks WHERE scope=? AND status='active'", [scope]);
  } catch { return { revoked: 0, tombstoned: 0 }; }
  const stale = rows.map((r) => r.source).filter((s) => !keepSet.has(s));
  if (!stale.length) return { revoked: 0, tombstoned: 0 };
  return revoke(stale, { reason, scope });
}

/** Source co bi tombstone khong (dung boi duong keyword). */
function isRevoked(source) {
  return tombstones.has(normalizeSource(source));
}

/** Xoa tombstone (chi dung trong test hoac khi tai lieu duoc phep hoi sinh). */
function _clearTombstones() { tombstones.clear(); }

/** Danh sach tombstone dang giu (monitoring/debug). */
function listTombstones() { return Array.from(tombstones.entries()).map(([source, v]) => ({ source, ...v })); }

/**
 * Don dep vat ly chunk da thu hoi qua `retainDays` (mac dinh giu lai de truy vet).
 * Chi xoa khi da 'revoked'/'deleted' qua han, khong bao gio xoa 'active'.
 */
async function purge({ retainDays = 30 } = {}) {
  const cutoff = new Date(Date.now() - retainDays * 86400000).toISOString();
  const r = await db.run(
    "UPDATE kb_chunks SET status='deleted' WHERE status='revoked' AND revoked_at IS NOT NULL AND revoked_at <= ?",
    [cutoff]
  );
  return { deleted: Number(r.changes || 0) };
}

/** Thong ke de monitoring (bao nhieu chunk active/revoked moi scope). */
async function stats() {
  const rows = await db.query('SELECT scope, status, COUNT(*) c FROM kb_chunks GROUP BY scope, status ORDER BY scope, status');
  return { by_status: rows, tombstones: tombstones.size };
}

module.exports = { revoke, revokeMissing, isRevoked, purge, stats, listTombstones, _clearTombstones };
