// embeddings.js — EMBEDDING doc lap voi LLM (khong dung OpenAI, khong dung Gemma).
//
// Vi sao tach rieng: embedding va text generation la 2 bai toan khac nhau.
// Dung model sinh van ban de "gia lam" embedding la sai ve ban chat (vector
// khong do duoc do tuong dong ngu nghia) va rat ton kem.
//
// 2 backend, chon bang env EMBEDDING_PROVIDER:
//
//   'local' (mac dinh) — mo hinh hash n-gram da ngu, chay trong process:
//       - Chuan hoa chuoi con/ky tu (n-gram 3..5) => hieu tieng Viet co dau/khong
//         dau, sai chinh ta nhe, va tu ghep ("giao cham" ~ "van chuyen lau" nho
//         trung "giao"/"chuyen").
//       - Hash ve EMBEDDING_DIM chieu, co dau (sign hashing), L2-normalize.
//       - Uu diem: khong mang, khong key, deterministic, khong bao gio chet.
//       - HAN CHE (noi that): day la embedding TU VUNG-con, KHONG phai semantic
//         sâu nhu model neural. Do chinh xac ngu nghia kem hon; hybrid van
//         cong keyword nen truy xuat khong te di. Muon semantic that thi cau
//         hinh EMBEDDING_PROVIDER=http voi 1 model da ngu (vd BAAI/bge-m3).
//
//   'http' — dich vu embedding TUONG THICH OpenAI (/v1/embeddings), thuong la
//     1 model da ngu tu host (bge-m3, multilingual-e5, ...) qua TEI / vLLM /
//     Ollama / LM Studio. Cau hinh:
//       EMBEDDING_BASE_URL=http://localhost:8080/v1
//       EMBEDDING_MODEL=BAAI/bge-m3
//       EMBEDDING_DIM=1024      (phai khop cot vector trong DB)
//       EMBEDDING_API_KEY=      (tuy chon)
//
// Neu service HTTP loi => nem loi; rag.js bat loi do va fallback keyword
// (khong bao gio lam hong cau tra loi cua khach).

'use strict';

const DEFAULT_DIM = 1536; // khop cot kb_chunks.embedding vector(1536) hien tai

const providerKind = () => String(process.env.EMBEDDING_PROVIDER || 'local').toLowerCase();
const dim = () => {
  const n = Number(process.env.EMBEDDING_DIM || DEFAULT_DIM);
  return Number.isInteger(n) && n > 0 && n <= 8192 ? n : DEFAULT_DIM;
};
const modelName = () => (providerKind() === 'http'
  ? String(process.env.EMBEDDING_MODEL || 'multilingual-embedding')
  : `local-hash-ngram-${dim()}`);
const baseUrl = () => String(process.env.EMBEDDING_BASE_URL || '').replace(/\/+$/, '');
const batchSize = () => Math.min(128, Math.max(1, Math.trunc(Number(process.env.EMBEDDING_BATCH)) || 32));

/** Co dung duoc khong: local luon duoc; http can base_url. */
function isAvailable() {
  return providerKind() === 'local' || (providerKind() === 'http' && Boolean(baseUrl()));
}

function embeddingSpace() {
  return JSON.stringify([providerKind(), modelName(), dim(), process.env.EMBEDDING_VERSION || '1']);
}

// ---------------------------------------------------------------------------
// LOCAL: hash n-gram da ngu
// ---------------------------------------------------------------------------
/** Bo dau tieng Viet + lowercase + gon khoang trang (giu chu so). */
function normalize(text) {
  return String(text || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 32-bit hash cua 1 n-gram (FNV-1a: nhanh, on dinh giua cac phien ban). */
function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Vector hash n-gram cho 1 doan van ban.
 * - unigram tu (co trong so), bigram tu, va n-gram ky tu 3..5 (hieu tu ghep/sai chinh ta).
 * - sign hashing: 1 n-gram dong gop +1/-1 => 2 n-gram khac nhau triet tieu bot nhieu.
 */
function localEmbedOne(text, D = dim()) {
  const v = new Float64Array(D);
  const n = normalize(text);
  if (!n) return new Array(D).fill(0);
  const words = n.split(' ').filter(Boolean);
  const add = (gram, w) => {
    const h = hash32(gram);
    const idx = h % D;
    const sign = (h >>> 31) & 1 ? -1 : 1;
    v[idx] += sign * w;
  };
  for (let i = 0; i < words.length; i++) {
    add('w:' + words[i], 1);
    if (i + 1 < words.length) add('b:' + words[i] + ' ' + words[i + 1], 0.7);
  }
  // N-gram ky tu tren chuoi da bo dau (chia theo tu de khong tron ranh gioi tu).
  for (const w of words) {
    const padded = ' ' + w + ' ';
    for (let len = 3; len <= 5; len++) {
      for (let i = 0; i + len <= padded.length; i++) add(`c${len}:` + padded.slice(i, i + len), 0.35 / (len - 2));
    }
  }
  // L2 normalize: cosine = dot product, on dinh khi so sanh.
  let norm = 0;
  for (let i = 0; i < D; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  const out = new Array(D);
  for (let i = 0; i < D; i++) out[i] = Math.round((v[i] / norm) * 1e6) / 1e6;
  return out;
}

// ---------------------------------------------------------------------------
// HTTP: dich vu embedding tuong thich OpenAI
// ---------------------------------------------------------------------------
async function httpEmbedBatch(texts) {
  const url = baseUrl() + '/embeddings';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('embedding timeout')), Math.max(1, Math.min(120000, Number(process.env.EMBEDDING_TIMEOUT_MS) || 20000)));
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.EMBEDDING_API_KEY) headers.Authorization = `Bearer ${process.env.EMBEDDING_API_KEY}`;
    const res = await fetch(url, { method: 'POST', redirect: 'error', headers, body: JSON.stringify({ model: modelName(), input: texts }), signal: ctrl.signal });
    if (!res.ok) throw Object.assign(new Error(`embedding HTTP ${res.status}`), { status: res.status });
    let bytes = 0;
    const chunks = [];
    for await (const chunk of res.body) {
      bytes += chunk.byteLength;
      if (bytes > 16 * 1024 * 1024) throw Object.assign(new Error('Embedding response too large'), { code: 'RESPONSE_TOO_LARGE' });
      chunks.push(chunk);
    }
    let j;
    try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Object.assign(new Error('Malformed embedding response'), { code: 'BAD_JSON' }); }
    const rows = Array.isArray(j?.data) ? j.data : [];
    if (j?.model != null && j.model !== modelName()) throw new Error('Embedding model mismatch');
    if (rows.length !== texts.length) throw new Error('embedding tra ve sai so luong');
    return rows.sort((a, b) => a.index - b.index).map((row, index) => {
      if (row.index !== index || !Array.isArray(row.embedding) || row.embedding.length !== dim() ||
          !row.embedding.every(Number.isFinite)) throw Object.assign(new Error('Invalid embedding vector'), {code:'BAD_JSON'});
      return row.embedding;
    });
  } finally { clearTimeout(timer); ctrl.abort(); }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Embed 1 lo van ban. Tra { vectors, model, dim }.
 * Loi cau hinh (dim sai, service chet) => nem de caller fallback keyword.
 */
async function embedBatch(texts = []) {
  if (!isAvailable()) throw Object.assign(new Error('Embedding unavailable'), { code: 'NOT_CONFIGURED' });
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t ?? ''));
  if (!list.length) return { vectors: [], model: modelName(), dim: dim() };
  if (providerKind() === 'http') {
    if (!baseUrl()) throw Object.assign(new Error('EMBEDDING_BASE_URL chua cau hinh'), { code: 'NOT_CONFIGURED' });
    const out = [];
    for (let i = 0; i < list.length; i += batchSize()) out.push(...await httpEmbedBatch(list.slice(i, i + batchSize())));
    return { vectors: out, model: modelName(), dim: dim() };
  }
  return { vectors: list.map((t) => localEmbedOne(t)), model: modelName(), dim: dim() };
}

/** Embed 1 van ban (query luc truy van). */
async function embedOne(text) {
  const { vectors } = await embedBatch([text]);
  return vectors[0];
}

/** Mo ta cau hinh hien tai (khong co key). */
function info() {
  return {
    provider: providerKind(),
    model: modelName(),
    dim: dim(),
    available: isAvailable(),
    base_url: null,
  };
}

module.exports = { embedBatch, embedOne, embeddingSpace, isAvailable, info, normalize, localEmbedOne, dim, modelName, DEFAULT_DIM };
