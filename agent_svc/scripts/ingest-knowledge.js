// ingest-knowledge.js — nap knowledge/*.md (scope internal) va
// knowledge_public/*.md (scope public) vao bang kb_chunks, kem embedding.
//
// Nguyen tac:
//   - Chia theo tieu de '## ' (giong het cach RAG cu doc file) => 1 chunk = 1 muc.
//   - source = '<file>#<title>' (internal) hoac 'public/<file>#<title>' (public),
//     trung voi source ma keyword RAG dang tra ve => eval so sanh duoc 2 cach.
//   - content_hash (sha256 cua title+body): chunk khong doi thi KHONG goi lai API
//     embed (tiet kiem tien va thoi gian).
//   - Upsert theo (scope, source); sau do XOA chunk khong con trong file
//     (muc da bi xoa khoi knowledge).
//   - Khong co OPENAI_API_KEY => van ghi text + hash (embedding NULL); rag.js se
//     tu fallback keyword cho toi khi co embedding.
//
// Chay: npm run ingest [-- --prune] (prune: xoa ca chunk cua file da bi xoa han).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../src/db');

const ROOT = path.join(__dirname, '..');
const BATCH = Number(process.env.INGEST_BATCH || 16);
const EMBED_MODEL = process.env.OPENAI_EMBED_MODEL || 'text-embedding-3-small';

/** Doc 1 thu muc .md => [{source, title, body, contentHash}] */
function chunksOfDir(dir, scope) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    const parts = raw.split(/^## /m).filter((s) => s.trim());
    for (const p of parts) {
      const title = p.split('\n')[0].trim();
      const body = p.trim();
      const prefix = scope === 'public' ? 'public/' : '';
      out.push({
        source: `${prefix}${f}#${title}`,
        title,
        body,
        contentHash: crypto.createHash('sha256').update(title + '\n' + body).digest('hex'),
      });
    }
  }
  return out;
}

let client = null;
function getOpenAI() {
  if (!process.env.OPENAI_API_KEY) return null;
  if (!client) {
    const OpenAI = require('openai').OpenAI;
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 30000, maxRetries: 2 });
  }
  return client;
}

/**
 * Cot embedding co phai kieu `vector` khong (tuc pgvector da cai).
 * Khong co pgvector => van ghi text + content_hash, nhung KHONG goi API embed
 * (khong luu duoc vector thi goi API chi ton tien vo ich) va khong ghi cot do.
 */
async function hasVectorColumn() {
  const row = await db.get(
    "SELECT udt_name FROM information_schema.columns WHERE table_name='kb_chunks' AND column_name='embedding'"
  );
  return Boolean(row && row.udt_name === 'vector');
}

async function embedBatch(texts) {
  const c = getOpenAI();
  if (!c || !texts.length) return texts.map(() => null);
  const r = await c.embeddings.create({ model: EMBED_MODEL, input: texts });
  return r.data.map((d) => d.embedding);
}

function vecLiteral(v) {
  return '[' + v.map((x) => Number(x) || 0).join(',') + ']';
}

async function ingestScope(scope, dir, { prune = false } = {}) {
  const canEmbed = await hasVectorColumn();
  if (!canEmbed) console.log('[ingest] kb_chunks.embedding khong phai kieu vector (chua cai pgvector) — chi ghi text + hash');
  const chunks = chunksOfDir(dir, scope);
  const existing = await db.query('SELECT source, content_hash FROM kb_chunks WHERE scope=?', [scope]);
  const existingMap = new Map(existing.map((r) => [r.source, r.content_hash]));
  const keep = new Set(chunks.map((c) => c.source));

  const toEmbed = chunks.filter((c) => existingMap.get(c.source) !== c.contentHash);
  console.log(`[ingest] ${scope}: ${chunks.length} chunk, ${toEmbed.length} can embed (${chunks.length - toEmbed.length} khong doi)`);

  let upserted = 0;
  for (let i = 0; i < toEmbed.length; i += BATCH) {
    const batch = toEmbed.slice(i, i + BATCH);
    const vectors = canEmbed ? await embedBatch(batch.map((c) => c.body)) : batch.map(() => null);
    for (let j = 0; j < batch.length; j++) {
      const c = batch[j];
      const v = vectors[j];
      if (v) {
        await db.run(
          `INSERT INTO kb_chunks(scope, source, title, body, content_hash, embedding, updated_at)
           VALUES(?,?,?,?,?,?::vector,CURRENT_TIMESTAMP)
           ON CONFLICT(scope, source) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body,
             content_hash=EXCLUDED.content_hash, embedding=EXCLUDED.embedding, updated_at=CURRENT_TIMESTAMP`,
          [scope, c.source, c.title, c.body, c.contentHash, vecLiteral(v)]
        );
      } else {
        await db.run(
          `INSERT INTO kb_chunks(scope, source, title, body, content_hash, updated_at)
           VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)
           ON CONFLICT(scope, source) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body,
             content_hash=EXCLUDED.content_hash, updated_at=CURRENT_TIMESTAMP`,
          [scope, c.source, c.title, c.body, c.contentHash]
        );
      }
      upserted++;
    }
    process.stdout.write(`[ingest] ${scope}: ${Math.min(i + BATCH, toEmbed.length)}/${toEmbed.length}\r`);
  }

  // Xoa chunk khong con trong file hien tai (muc bi xoa / file bi xoa).
  const stale = existing.filter((r) => !keep.has(r.source)).map((r) => r.source);
  if (stale.length) {
    if (prune) {
      await db.query(`DELETE FROM kb_chunks WHERE scope=? AND source = ANY(?)`, [scope, stale]);
      console.log(`[ingest] ${scope}: da xoa ${stale.length} chunk khong con trong file`);
    } else {
      console.log(`[ingest] ${scope}: ${stale.length} chunk khong con trong file (chay lai voi --prune de xoa)`);
    }
  }
  console.log(`[ingest] ${scope}: upsert ${upserted} chunk`);
}

async function main() {
  const prune = process.argv.includes('--prune');
  try {
    await ingestScope('internal', path.join(ROOT, 'knowledge'), { prune });
    await ingestScope('public', path.join(ROOT, 'knowledge_public'), { prune });
  } finally {
    await db.closePool();
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => {
    console.error('[ingest] FAIL:', (e && e.message) || e);
    process.exit(1);
  });
}

module.exports = { chunksOfDir, ingestScope };
