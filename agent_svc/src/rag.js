// rag.js — TRUY XUAT kien thuc cho agent (hybrid: vector + keyword).
//
// Truoc day moi brain tu goi ham keyword rieng (cskh.rag / public.ragPublic):
// dem so tu trung giua cau hoi va chunk. Cach do khong hieu cau hoi dien dat
// khac chu ("giao cham" vs "van chuyen lau") va van ban dai lam loang diem.
//
// Nay: retrieve(query, { scope, topK })
//   - Neu embedding service san sang va bang kb_chunks co du lieu (embedding):
//       score = 0.7 * cosine  +  0.3 * keyword-overlap (chuan hoa 0..1)
//     cosine do bang toan tu `<=>` cua pgvector (1 - distance = cosine).
//   - Neu khong embed duoc / bang rong / bat ky loi DB-embedding nao: FALLBACK ve
//     dung ham keyword cu, va logger.warn MOT LAN cho moi ly do (khong spam log).
//
// Embedding KHONG phai OpenAI: xem src/ai/embeddings.js. Chieu vector DOC TU
// cot that trong DB (khong hardcode) de doi model chi can migration + re-embed.
//
// BAT BIEN BAO MAT: scope='public' CHI duoc truy xuat chunk scope='public'.
// Khong duong nao (ke ca fallback) tra knowledge noi bo cho chat cong khai.

'use strict';

const db = require('./db');
const logger = require('./logger');
const provider = require('./ai/provider');
const { embeddingSpace } = require('./ai/embeddings');

const warned = new Set();
function warnOnce(key, msg, meta) {
  if (warned.has(key)) return;
  warned.add(key);
  try { logger.warn(msg, meta); } catch { /* logger loi khong duoc lam hong retrieval */ }
}

/** Goi keyword cu theo scope (lazy require de tranh vong require luc khoi dong). */
// POOL: so ung vien lay tu ranker keyword truoc khi tu xep hang lai theo overlap.
// Ly do: ranker keyword xep theo SO TU TRUNG, khong phai theo do dac thu (IDF).
// Voi topK=3 no co the bo sot chunk dung nam hang 4..N, roi nguong MIN_SCORE loai
// ca cau hoi (vd "Dat mon nhu the nao?" -> chunk menu.md dat 0.327 nhung ranker
// chi tra ve 3 chunk khac, tot nhat 0.228 < 0.30 => rong). Lay rong hon roi tu
// xep hang lai theo overlap thi chunk dung moi duoc xet.
const KW_POOL = () => {
  const v = Number(process.env.RAG_KW_POOL);
  return Number.isInteger(v) && v >= 1 && v <= 50 ? v : 8;
};

async function keywordSearch(query, scope, topK) {
  const pool = Math.max(topK, topK * KW_POOL());
  const rows = scope === 'public' ? require('./brain/public').ragPublic(query, pool) : require('./brain/cskh').rag(query, pool);
  // Nguong dung chung cho MOI duong truy xuat (vector va keyword), tren cung
  // mot tin hieu chuan hoa 0..1. Hai ranker keyword co thang diem khac nhau
  // (IDF vs so tu trung) nen khong the so nguong truc tiep vao score cua chung;
  // thu tu cua chung duoc giu nguyen, chi LOC theo overlap chuan hoa.
  //
  // CUA AI: nguong ap len DIEM TOT NHAT, khong ap tung chunk. Truoc day loc tung
  // chunk nen chunk hang 1 bi loai con chunk hang 2/3 van duoc giu => vua tra loi
  // dua tren bang chung yeu hon, vua danh roi ngu canh tot nhat. Do lai tren
  // eval/questions.vi.jsonl (40 cau): giu top-3 khi best>=0.30 cho recall 97.1%
  // va wrong 0% (so voi 94.3%/20% khi loc tung chunk, 88.6%/0% khi loc chat hon).
  const min = MIN_SCORE();
  // IDF tren dung tap chunk cua scope nay: tu chung ("gia", "bao nhieu") bi ha
  // trong so, tu dac thu cua cau hoi quyet dinh ket qua.
  const stats = corpusStats(scope === 'public' ? require('./brain/public').loadPublicChunks() : require('./brain/cskh').loadChunks());
  const scored = rows.map((c) => ({ c, s: keywordOverlap(query, `${c.source || ''} ${c.text || ''}`, stats) }));
  // Thu tu cua `rows` do ranker keyword quyet dinh (thang diem rieng), khong phai
  // thu tu cua overlap nay => "diem tot nhat" phai la max, khong duoc lay rows[0].
  // Do tren eval/questions.vi.jsonl: max cho recall@3 97.1% / MRR 0.924
  // (rows[0]: 94.3% / 0.895), wrong@3 giu 0% ca hai cach.
  const best = scored.reduce((m, x) => Math.max(m, x.s), 0);
  // Xep hang lai theo overlap (IDF-weighted) va chi giu topK: neu khong sap xep,
  // topK dau tien van la thu tu cua ranker cu nen chunk dung nhat co the bi cat.
  const kept = scored.length && best >= min
    ? scored.slice().sort((a, b) => b.s - a.s).slice(0, topK)
    : [];
  // AI-02: loc theo vong doi DOC TU POSTGRES (nguon su that), khong dua vao RAM.
  // Cung dieu kien cho ca duong keyword va vector.
  const filtered = await require('./kb-lifecycle').filterActive(kept.map((x) => x.c.source), scope);
  const allowed = new Set(filtered);
  if (!kept.length && rows.length) {
    warnOnce('kw-below-threshold-' + scope, 'rag: keyword retrieval duoi nguong (ngoai pham vi?)', { scope });
  }
  // score phai cung thang voi duong vector (0..1, da chuan hoa) vi caller dung no
  // de so nguong / hien thi. Truoc day cho nay tra thang diem tho cua ranker
  // keyword cu (vd 4.47) — khac han contract va khong so sanh duoc voi MIN_SCORE.
  return kept.filter((x) => allowed.has(x.c.source)).map((x) => ({ ...x.c, score: x.s }));
}

function vectorLiteral(vec) {
  return '[' + vec.map((x) => (Number.isFinite(Number(x)) ? Number(x) : 0)).join(',') + ']';
}

/**
 * Do tuong dong tu khoa da chuan hoa ve 0..1.
 *
 * Truoc day dem MOI tu ngang nhau: cau ngoai pham vi "Gia co phieu hom nay bao
 * nhieu?" van dat 0.43 chi vi trung cac tu chung ("gia", "hom nay", "bao nhieu")
 * — tu dac thu "co phieu" khong khop gi ca van bi pha loang. Nay moi tu duoc
 * trong so theo IDF tren corpus (tu cang hiem cang quan trong), va tu khong
 * xuat hien trong corpus bi coi la DAC THU NHAT (no chinh la dau hieu ngoai
 * pham vi). Nho vay cau hoi khong co bang chung tra loi tut xuong duoi nguong.
 *
 * @param {string} query
 * @param {string} text
 * @param {{df?:Map<string,number>, n?:number}} [idf] thong ke corpus (tuy chon)
 */
function keywordOverlap(query, text, idf = null) {
  const qw = [...new Set(db.norm(query).split(' ').filter((w) => w.length > 1))];
  if (!qw.length) return 0;
  const cw = new Set(db.norm(text).split(' ').filter((w) => w.length > 1));
  const weight = (w) => {
    if (!idf || !idf.n) return 1;
    const df = idf.df ? (idf.df.get(w) || 0) : 0;
    // df=0 (khong co trong corpus) => trong so cao nhat: day la tin hieu manh
    // nhat cho thay cau hoi KHONG thuoc mien du lieu.
    return Math.log(1 + (idf.n + 1) / (df + 0.5));
  };
  let hit = 0;
  let total = 0;
  for (const w of qw) {
    const wt = weight(w);
    total += wt;
    if (cw.has(w)) hit += wt;
  }
  return total ? hit / total : 0;
}

/** Thong ke tan suat tu tren toan bo chunk (de tinh IDF). */
function corpusStats(chunks) {
  const df = new Map();
  let n = 0;
  for (const c of chunks || []) {
    n++;
    for (const w of new Set(db.norm(`${c.source || ''} ${c.text || ''} ${c.title || ''} ${c.body || ''}`).split(' ').filter((x) => x.length > 1))) {
      df.set(w, (df.get(w) || 0) + 1);
    }
  }
  return { df, n };
}

// Trong so hybrid: doi duoc bang env de eval so sanh cau hinh (khong giu cung
// 0.7/0.3 neu thuc nghiem chung minh cau hinh khac tot hon).
const W_VECTOR = () => {
  const v = Number(process.env.RAG_W_VECTOR);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.7;
};
// Nguong diem toi thieu: duoi nguong => coi la NGOAI PHAM VI (tra []), de caller
// tu choi thay vi tra loi dua tren chunk khong lien quan.
const MIN_SCORE = () => {
  const v = Number(process.env.RAG_MIN_SCORE);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.30;
};

/** Bang kb_chunks co du lieu embed cho scope nay khong (va cot dung la kieu vector). */
async function embeddingColumnDim() {
  const col = await db.get(
    "SELECT udt_name, atttypmod FROM information_schema.columns c JOIN pg_attribute a ON a.attname=c.column_name AND a.attrelid=c.table_name::regclass WHERE c.table_name='kb_chunks' AND c.column_name='embedding'"
  );
  if (col && col.udt_name === 'vector' && Number(col.atttypmod) > 0) {
    // pgvector luu so chieu o atttypmod (khong can doan tu du lieu).
    return Number(col.atttypmod);
  }
  return null;
}

async function hasVectors(scope, space) {
  const col = await db.get("SELECT udt_name FROM information_schema.columns WHERE table_name='kb_chunks' AND column_name='embedding'");
  if (!col || col.udt_name !== 'vector') return false;
  const row = await db.get("SELECT 1 AS ok FROM kb_chunks WHERE scope=? AND embedding_space=? AND embedding IS NOT NULL AND status='active' LIMIT 1", [scope, space]);
  return Boolean(row);
}

/**
 * Truy xuat chunk kien thuc.
 * @param {string} query cau hoi nguoi dung
 * @param {{scope?: 'internal'|'public', topK?: number}} [opts]
 * @returns {Promise<Array<{source: string, text: string, score: number}>>}
 */
async function retrieve(query, { scope = 'internal', topK = 3 } = {}) {
  const q = String(query || '').slice(0, 8192);
  const k = Math.min(20, Math.max(1, Math.trunc(Number(topK)) || 3));
  if (!['public', 'internal'].includes(scope)) return [];
  const safeScope = scope;
  if (!q.trim()) return [];

  if (require('./brain/guard').localOnly(q)) return keywordSearch(q, safeScope, k);
  if (!provider.canEmbed()) {
    warnOnce('no-embed', 'rag: embedding chua cau hinh - dung keyword retrieval', { scope: safeScope });
    return keywordSearch(q, safeScope, k);
  }
  try {
    const space = embeddingSpace();
    if (!(await hasVectors(safeScope, space))) {
      warnOnce('no-vectors-' + safeScope, 'rag: kb_chunks chua co embedding - dung keyword retrieval', { scope: safeScope });
      return keywordSearch(q, safeScope, k);
    }
    const emb = await provider.embed({ input: q });
    const vec = emb.ok ? emb.vectors?.[0] : null;
    if (!Array.isArray(vec) || !vec.length || !vec.every(Number.isFinite) || space !== embeddingSpace()) throw new Error('embedding khong hop le');
    // Chieu vector phai khop cot that: sai chieu => pgvector bao loi, ta fallback.
    const colDim = await embeddingColumnDim();
    if (colDim && vec.length !== colDim) throw new Error(`embedding sai chieu (${vec.length} != ${colDim})`);
    const rows = await db.query(
      `SELECT source, title, LEFT(body, 8192) AS body, 1 - (embedding <=> ?::vector) AS cosine
         FROM kb_chunks
        WHERE scope=? AND embedding_space=? AND embedding IS NOT NULL AND status='active'
        ORDER BY embedding <=> ?::vector
        LIMIT 50`,
      [vectorLiteral(vec), safeScope, space, vectorLiteral(vec)]
    );
    if (!rows.length) return keywordSearch(q, safeScope, k);
    const w = W_VECTOR();
    // AI-02: status da duoc loc trong SQL (nguon su that o PostgreSQL).
    const scored = rows.map((r) => {
      const cos = Math.max(0, Math.min(1, Number(r.cosine) || 0));
      const kw = keywordOverlap(q, `${r.title || ''} ${r.body || ''}`);
      return { source: r.source, text: r.body, score: w * cos + (1 - w) * kw };
    }).sort((a, b) => b.score - a.score);
    const min = MIN_SCORE();
    const top = scored.slice(0, k);
    // Cung quy tac voi duong keyword: nguong ap len DIEM TOT NHAT. Neu chunk
    // hang 1 khong du bang chung thi ca cau hoi la ngoai pham vi - khong giu
    // cac chunk hang sau chi vi chung "van qua nguong".
    const kept = top.length && top[0].score >= min ? top : [];
    // Duoi nguong => khong tra gi: caller coi la ngoai pham vi va tu choi,
    // thay vi tra loi dua tren chunk khong lien quan.
    if (!kept.length) warnOnce('below-threshold-' + safeScope, 'rag: khong chunk nao dat nguong (ngoai pham vi?)', { scope: safeScope, min, best: scored[0]?.score ?? null });
    return kept;
  } catch (e) {
    // Khong lo chi tiet DB/key ra ngoai; chi ma loi ngan gon.
    warnOnce('query-failed-' + safeScope, 'rag: truy xuat vector loi - dung keyword retrieval',
      { scope: safeScope, code: String((e && e.code) || 'ERR'), msg: String((e && e.message) || e).slice(0, 120) });
    return keywordSearch(q, safeScope, k);
  }
}

/** Dat lai co "da canh bao" (chi dung trong test). */
function _resetWarnings() { warned.clear(); provider._reset(); }

module.exports = { retrieve, keywordOverlap, corpusStats, vectorLiteral, _resetWarnings, W_VECTOR, MIN_SCORE, embeddingColumnDim };
