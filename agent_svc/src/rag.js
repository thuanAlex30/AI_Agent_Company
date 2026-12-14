// rag.js — TRUY XUAT kien thuc cho agent (hybrid: vector + keyword).
//
// Truoc day moi brain tu goi ham keyword rieng (cskh.rag / public.ragPublic):
// dem so tu trung giua cau hoi va chunk. Cach do khong hieu cau hoi dien dat
// khac chu ("giao cham" vs "van chuyen lau") va van ban dai lam loang diem.
//
// Nay: retrieve(query, { scope, topK })
//   - Neu co OPENAI_API_KEY va bang kb_chunks co du lieu (embedding):
//       score = 0.7 * cosine  +  0.3 * keyword-overlap (chuan hoa 0..1)
//     cosine do bang toan tu `<=>` cua pgvector (1 - distance = cosine).
//   - Neu thieu key / bang rong / bat ky loi DB-embedding nao: FALLBACK ve dung
//     ham keyword cu, va logger.warn MOT LAN cho moi ly do (khong spam log).
//
// BAT BIEN BAO MAT: scope='public' CHI duoc truy xuat chunk scope='public'.
// Khong duong nao (ke ca fallback) tra knowledge noi bo cho chat cong khai.

'use strict';

const db = require('./db');
const logger = require('./logger');

const EMBED_MODEL = process.env.OPENAI_EMBED_MODEL || 'text-embedding-3-small';
const warned = new Set();
function warnOnce(key, msg, meta) {
  if (warned.has(key)) return;
  warned.add(key);
  try { logger.warn(msg, meta); } catch { /* logger loi khong duoc lam hong retrieval */ }
}

/** Goi keyword cu theo scope (lazy require de tranh vong require luc khoi dong). */
function keywordSearch(query, scope, topK) {
  if (scope === 'public') return require('./brain/public').ragPublic(query, topK);
  return require('./brain/cskh').rag(query, topK);
}

let openaiClient = null;
function getOpenAI() {
  if (!process.env.OPENAI_API_KEY) return null;
  if (!openaiClient) {
    const OpenAI = require('openai').OpenAI;
    openaiClient = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 8000, maxRetries: 0 });
  }
  return openaiClient;
}

function vectorLiteral(vec) {
  return '[' + vec.map((x) => (Number.isFinite(Number(x)) ? Number(x) : 0)).join(',') + ']';
}

/** Do tuong dong tu khoa da chuan hoa ve 0..1 (dung chung cong thuc voi keyword cu). */
function keywordOverlap(query, text) {
  const qw = new Set(db.norm(query).split(' ').filter((w) => w.length > 1));
  if (!qw.size) return 0;
  const cw = new Set(db.norm(text).split(' ').filter((w) => w.length > 1));
  let hit = 0;
  for (const w of qw) if (cw.has(w)) hit++;
  return hit / qw.size;
}

/** Bang kb_chunks co du lieu embed cho scope nay khong (va cot dung la kieu vector). */
async function hasVectors(scope) {
  const col = await db.get("SELECT udt_name FROM information_schema.columns WHERE table_name='kb_chunks' AND column_name='embedding'");
  if (!col || col.udt_name !== 'vector') return false;
  const row = await db.get('SELECT 1 AS ok FROM kb_chunks WHERE scope=? AND embedding IS NOT NULL LIMIT 1', [scope]);
  return Boolean(row);
}

/**
 * Truy xuat chunk kien thuc.
 * @param {string} query cau hoi nguoi dung
 * @param {{scope?: 'internal'|'public', topK?: number}} [opts]
 * @returns {Promise<Array<{source: string, text: string, score: number}>>}
 */
async function retrieve(query, { scope = 'internal', topK = 3 } = {}) {
  const q = String(query || '');
  const k = Math.max(1, Number(topK) || 3);
  const safeScope = scope === 'public' ? 'public' : 'internal';
  if (!q.trim()) return [];

  const client = getOpenAI();
  if (!client) {
    warnOnce('no-key', 'rag: khong co OPENAI_API_KEY - dung keyword retrieval', { scope: safeScope });
    return keywordSearch(q, safeScope, k);
  }
  try {
    if (!(await hasVectors(safeScope))) {
      warnOnce('no-vectors-' + safeScope, 'rag: kb_chunks chua co embedding - dung keyword retrieval', { scope: safeScope });
      return keywordSearch(q, safeScope, k);
    }
    const emb = await client.embeddings.create({ model: EMBED_MODEL, input: q });
    const vec = emb.data?.[0]?.embedding;
    if (!Array.isArray(vec) || vec.length !== 1536) throw new Error('embedding khong hop le');
    const rows = await db.query(
      `SELECT source, title, body, 1 - (embedding <=> ?::vector) AS cosine
         FROM kb_chunks
        WHERE scope=? AND embedding IS NOT NULL
        ORDER BY embedding <=> ?::vector
        LIMIT 50`,
      [vectorLiteral(vec), safeScope, vectorLiteral(vec)]
    );
    if (!rows.length) return keywordSearch(q, safeScope, k);
    const scored = rows.map((r) => {
      const cos = Math.max(0, Math.min(1, Number(r.cosine) || 0));
      const kw = keywordOverlap(q, `${r.title || ''} ${r.body || ''}`);
      return { source: r.source, text: r.body, score: 0.7 * cos + 0.3 * kw };
    }).sort((a, b) => b.score - a.score);
    return scored.slice(0, k);
  } catch (e) {
    // Khong lo chi tiet DB/key ra ngoai; chi ma loi ngan gon.
    warnOnce('query-failed-' + safeScope, 'rag: truy xuat vector loi - dung keyword retrieval',
      { scope: safeScope, code: String((e && e.code) || 'ERR'), msg: String((e && e.message) || e).slice(0, 120) });
    return keywordSearch(q, safeScope, k);
  }
}

/** Dat lai co "da canh bao" (chi dung trong test). */
function _resetWarnings() { warned.clear(); openaiClient = null; }

module.exports = { retrieve, keywordOverlap, vectorLiteral, _resetWarnings, EMBED_MODEL };
