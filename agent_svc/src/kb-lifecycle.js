// kb-lifecycle.js — thu hoi chunk RAG & vong doi tai lieu (AI-02).
//
// NGUYEN TAC (bat buoc)
//   1. PostgreSQL (`kb_chunks.status`) la NGUON SU THAT BEN VUNG cho vong doi.
//      KHONG dung tombstone chi trong RAM: process thu hai / sau restart se van
//      tra tai lieu da thu hoi.
//   2. Thu hoi co hieu luc NGAY: `status` doi trong 1 cau UPDATE; retrieval
//      luon loc theo `status='active'` doc tu DB.
//   3. Loi DB KHONG duoc nuot: neu khong thu hoi duoc thi phai bao loi cho
//      caller biet (de caller fail-closed), khong duoc coi nhu thanh cong.
//   4. Moi thao tac idempotent.
//
// VONG DOI: active -> superseded -> revoked -> deleted

'use strict';

const db = require('./db');
const logger = require('./logger');

function normalizeSource(s) { return String(s || '').trim(); }

/**
 * Thu hoi 1 tap source: danh dau `revoked` trong kb_chunks. Idempotent.
 * KHONG bao gio xoa vat ly o day (giu lai de truy vet).
 *
 * @param {string[]} sources
 * @param {{reason?:string, scope?:string}} [opts]
 * @returns {Promise<{revoked:number, requested:number}>}
 * @throws khi DB loi (khong thu hoi duoc thi caller phai biet)
 */
async function revoke(sources, { reason = 'thu hoi tai lieu', scope = null } = {}) {
  const list = (sources || []).map(normalizeSource).filter(Boolean);
  if (!list.length) return { revoked: 0, requested: 0 };
  const at = db.nowISO();
  const r = scope
    ? await db.run(
      "UPDATE kb_chunks SET status='revoked', revoked_at=?, revoked_reason=? WHERE scope=? AND source = ANY(?) AND status <> 'revoked'",
      [at, String(reason).slice(0, 200), scope, list]
    )
    : await db.run(
      "UPDATE kb_chunks SET status='revoked', revoked_at=?, revoked_reason=? WHERE source = ANY(?) AND status <> 'revoked'",
      [at, String(reason).slice(0, 200), list]
    );
  const revoked = Number(r.changes || 0);
  logger.info('kb revoke', { sources: list.length, revoked, reason });
  return { revoked, requested: list.length };
}

/**
 * Thu hoi toan bo chunk cua 1 scope khong con trong danh sach `keep`
 * (sau ingest: muc bi xoa khoi file / ca file bi xoa).
 */
async function revokeMissing(scope, keep, { reason = 'khong con trong nguon knowledge' } = {}) {
  const keepSet = new Set((keep || []).map(normalizeSource));
  const rows = await db.query("SELECT source FROM kb_chunks WHERE scope=? AND status='active'", [scope]);
  const stale = rows.map((r) => r.source).filter((s) => !keepSet.has(s));
  if (!stale.length) return { revoked: 0, requested: 0 };
  return revoke(stale, { reason, scope });
}

/**
 * Source con hieu luc hay khong. DOC TU DB (nguon su that), khong tu RAM.
 * FAIL-CLOSED: loi DB => coi nhu bi thu hoi (false), va ghi log.
 * Dung cho duong keyword (doc file) de cung dieu kien voi duong vector.
 */
async function isRevoked(source) {
  const s = normalizeSource(source);
  if (!s) return true;
  try {
    const row = await db.get("SELECT status FROM kb_chunks WHERE source=? ORDER BY id DESC LIMIT 1", [s]);
    if (!row) return false;          // chua tung duoc ingest => khong co tombstone
    return String(row.status) !== 'active';
  } catch (e) {
    logger.warn('kb isRevoked: loi DB - coi nhu da thu hoi (fail-closed)', { msg: String(e.message).slice(0, 150) });
    return true;
  }
}

/**
 * Loc 1 danh sach chunk/file source: bo tat ca source khong con `active`.
 * 1 truy van duy nhat (khong N+1) va fail-closed khi loi DB.
 */
async function filterActive(sources) {
  const list = (sources || []).map(normalizeSource).filter(Boolean);
  if (!list.length) return [];
  try {
    const rows = await db.query("SELECT DISTINCT source FROM kb_chunks WHERE source = ANY(?) AND status='active'", [list]);
    const active = new Set(rows.map((r) => r.source));
    // Source chua tung ingest (khong co dong nao) van duoc giu: no den tu file.
    const known = await db.query('SELECT DISTINCT source FROM kb_chunks WHERE source = ANY(?)', [list]);
    const knownSet = new Set(known.map((r) => r.source));
    return list.filter((s) => active.has(s) || !knownSet.has(s));
  } catch (e) {
    logger.warn('kb filterActive: loi DB - tra rong (fail-closed)', { msg: String(e.message).slice(0, 150) });
    return [];
  }
}

/**
 * Don dep: chunk da thu hoi qua `retainDays` -> 'deleted'.
 * Khong bao gio dong toi 'active'.
 */
async function purge({ retainDays = 30 } = {}) {
  const cutoff = new Date(Date.now() - retainDays * 86400000).toISOString();
  const r = await db.run(
    "UPDATE kb_chunks SET status='deleted' WHERE status='revoked' AND revoked_at IS NOT NULL AND revoked_at <= ?",
    [cutoff]
  );
  return { deleted: Number(r.changes || 0) };
}

/** Thong ke monitoring (dung luong theo scope/trang thai). */
async function stats() {
  const rows = await db.query('SELECT scope, status, COUNT(*) c FROM kb_chunks GROUP BY scope, status ORDER BY scope, status');
  return { by_status: rows };
}

module.exports = { revoke, revokeMissing, isRevoked, filterActive, purge, stats };
