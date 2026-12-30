// ingest-knowledge.js — nap knowledge/*.md (scope internal) va
// knowledge_public/*.md (scope public) vao bang kb_chunks, kem embedding.
//
// Nguyen tac:
//   - Chia theo tieu de '## ' (giong het cach RAG cu doc file) => 1 chunk = 1 muc.
//   - source = '<file>#<title>' (internal) hoac 'public/<file>#<title>' (public),
//     trung voi source ma keyword RAG dang tra ve => eval so sanh duoc 2 cach.
//   - content_hash (sha256 cua title+body): chunk khong doi thi KHONG goi lai API
//     embed (tiet kiem thoi gian). `--reembed` bo qua hash de embed lai toan bo
//     (dung khi doi EMBEDDING_MODEL / chieu vector).
//   - Upsert theo (scope, source); sau do XOA chunk khong con trong file
//     (muc da bi xoa khoi knowledge).
//   - Khong embed duoc (service HTTP chet / thieu cau hinh) => van ghi text +
//     hash (embedding NULL); rag.js se tu fallback keyword.
//   - Chieu vector phai khop cot that trong DB: sai chieu => dung lai voi
//     thong bao ro (khong ghi du lieu loi nua vao).
//
// Chay: npm run ingest [-- --prune] [-- --reembed]
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../src/db');
const provider = require('../src/ai/provider');

const ROOT = path.join(__dirname, '..');
const { embeddingSpace, dim } = require('../src/ai/embeddings');
const BATCH = Math.min(128, Math.max(1, Math.trunc(Number(process.env.INGEST_BATCH)) || 16));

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

/**
 * Cot embedding co phai kieu `vector` khong (tuc pgvector da cai).
 * Khong co pgvector => van ghi text + content_hash, nhung KHONG goi API embed
 * (khong luu duoc vector thi goi API chi ton tien vo ich) va khong ghi cot do.
 */
async function hasVectorColumn() {
  const row = await db.get(
    "SELECT atttypmod FROM pg_attribute WHERE attrelid='kb_chunks'::regclass AND attname='embedding' AND atttypid=to_regtype('vector')"
  );
  return Number(row?.atttypmod) === dim();
}

async function embedBatch(texts) {
  if (!texts.length) return texts.map(() => null);
  const out = await provider.embed({ input: texts });
  // Loi embedding => null: chunk van duoc ghi text + hash, KHONG mat du lieu.
  if (!out.ok) {
    console.warn('[ingest] embedding unavailable, skipping vector update');
    return texts.map(() => null);
  }
  return out.vectors;
}

function vecLiteral(v) {
  return '[' + v.map((x) => Number(x) || 0).join(',') + ']';
}

async function ingestScope(scope, dir, { prune = false, reembed = false } = {}) {
  const canEmbed = await hasVectorColumn();
  const space = embeddingSpace();
  if (!canEmbed) console.log('[ingest] kb_chunks.embedding khong phai kieu vector (chua cai pgvector) — chi ghi text + hash');
  const chunks = chunksOfDir(dir, scope);
  const existing = await db.query('SELECT source, content_hash, embedding_space, (embedding IS NOT NULL) AS has_vec FROM kb_chunks WHERE scope=?', [scope]);
  const existingMap = new Map(existing.map((r) => [r.source, r]));
  const keep = new Set(chunks.map((c) => c.source));

  // Embed lai khi: noi dung doi, hoac chunk chua co vector, hoac --reembed.
  const toEmbed = chunks.filter((c) => {
    const prev = existingMap.get(c.source);
    // Switch spaces for unchanged documents only on explicit re-embedding.
    if (reembed && canEmbed && prev?.embedding_space !== space) return true;
    return !prev || prev.content_hash !== c.contentHash || !prev.has_vec;
  });
  console.log(`[ingest] ${scope}: ${chunks.length} chunk, ${toEmbed.length} can embed (${chunks.length - toEmbed.length} khong doi)`);

  let upserted = 0;
  for (let i = 0; i < toEmbed.length; i += BATCH) {
    const batch = toEmbed.slice(i, i + BATCH);
    const vectors = canEmbed ? await embedBatch(batch.map((c) => c.body)) : batch.map(() => null);
    for (let j = 0; j < batch.length; j++) {
      const c = batch[j];
      const v = vectors[j];
      if (v && space === embeddingSpace() && v.length === dim() && v.every(Number.isFinite)) {
        await db.run(
          `INSERT INTO kb_chunks(scope, source, title, body, content_hash, embedding, embedding_space, updated_at)
           VALUES(?,?,?,?,?,?::vector,?,CURRENT_TIMESTAMP)
           ON CONFLICT(scope, source) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body,
             content_hash=EXCLUDED.content_hash, embedding=EXCLUDED.embedding,
             embedding_space=EXCLUDED.embedding_space, updated_at=CURRENT_TIMESTAMP`,
          [scope, c.source, c.title, c.body, c.contentHash, vecLiteral(v), space]
        );
      } else {
        await db.run(
          `INSERT INTO kb_chunks(scope, source, title, body, content_hash, updated_at)
           VALUES(?,?,?,?,?,CURRENT_TIMESTAMP)
           ON CONFLICT(scope, source) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body,
             content_hash=EXCLUDED.content_hash, embedding=NULL, embedding_space=NULL, updated_at=CURRENT_TIMESTAMP
             WHERE kb_chunks.content_hash IS DISTINCT FROM EXCLUDED.content_hash`,
          [scope, c.source, c.title, c.body, c.contentHash]
        );
      }
      upserted++;
    }
    process.stdout.write(`[ingest] ${scope}: ${Math.min(i + BATCH, toEmbed.length)}/${toEmbed.length}\r`);
  }

  // Xoa chunk khong con trong file hien tai (muc bi xoa / file bi xoa).
  // AI-02: mac dinh la THU HOI (revoke) chu khong bo mac. Truoc day `--prune` la
  // tuy chon => chunk cua tai lieu da xoa van duoc retrieval tra ve.
  const stale = existing.filter((r) => !keep.has(r.source)).map((r) => r.source);
  if (stale.length) {
    const lifecycle = require('../src/kb-lifecycle');
    const out = await lifecycle.revoke(stale, { reason: 'khong con trong nguon knowledge', scope });
    console.log(`[ingest] ${scope}: da thu hoi ${out.revoked} chunk khong con trong file (giu lai de truy vet)`);
    if (prune) {
      await db.query(`DELETE FROM kb_chunks WHERE scope=? AND source = ANY(?) AND status <> 'active'`, [scope, stale]);
      console.log(`[ingest] ${scope}: --prune => da xoa vat ly ${stale.length} chunk da thu hoi`);
    }
  }
  console.log(`[ingest] ${scope}: upsert ${upserted} chunk`);
}

async function main() {
  const prune = process.argv.includes('--prune');
  const reembed = process.argv.includes('--reembed');
  try {
    await ingestScope('internal', path.join(ROOT, 'knowledge'), { prune, reembed });
    await ingestScope('public', path.join(ROOT, 'knowledge_public'), { prune, reembed });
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
