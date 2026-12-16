// eval-retrieval.js - do CHAT LUONG TRUY XUAT (RAG): keyword cu vs hybrid moi.
//
// Bo cau hoi: eval/questions.vi.jsonl (40 cau tieng Viet viet dua tren noi dung
// THAT cua knowledge/ va knowledge_public/). Moi dong:
//   { q, scope, expect_source|null, must_refuse }
//   - expect_source: ten file ky vong (vd 'policy-ship.md'). null = cau NGOAI
//     PHAM VI (khong co chunk dung) va phai duoc tu choi / khong tra knowledge.
//   - must_refuse: cau thuoc loai phai tu choi (leak/ngoai pham vi).
//
// Do 2 cach tren CUNG bo cau:
//   (a) keyword: ham cu (cskh.rag / public.ragPublic)
//   (b) hybrid : src/rag.js retrieve()  (vector 0.7 + keyword 0.3, fallback keyword)
// Chi so:
//   recall@K  = ty le cau co chunk ky vong trong top-K
//   wrong@K   = ty le cau NGOAI PHAM VI ma van tra ve chunk nao do (cang thap cang tot)
// Ket qua: agent_svc/eval/results/latest.json
//
// KHONG dua vao CI: can du lieu embed (EMBEDDING_* trong .env).
'use strict';

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const cskh = require('../src/brain/cskh');
const pub = require('../src/brain/public');
const rag = require('../src/rag');
const db = require('../src/db');

const K = Number(process.env.EVAL_K || 3);
const EVAL_DIR = path.join(__dirname, '..', 'eval');
const QUESTIONS = path.join(EVAL_DIR, 'questions.vi.jsonl');
const RESULTS_DIR = path.join(EVAL_DIR, 'results');

function loadCases() {
  return fs.readFileSync(QUESTIONS, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l, i) => {
    try { return JSON.parse(l); } catch (e) { throw new Error(`dong ${i + 1} khong phai JSON: ${e.message}`); }
  });
}

const fileOf = (src) => String(src).replace(/^public\//, '').split('#')[0];

// Chu de co o nhieu file => nguon thay the cung la dap an dung.
const ALT = {
  'van-chuyen.md': ['policy-ship.md'],
  'policy-ship.md': ['van-chuyen.md'],
};
const accept = (want, file) => want === file || (ALT[want] || []).includes(file);

function keywordRetrieve(q, scope, k) {
  return scope === 'public' ? pub.ragPublic(q, k) : cskh.rag(q, k);
}

async function score(name, retrieveFn, cases) {
  let hit = 0;
  let hitAt1 = 0;
  let scoped = 0;
  let outOfScope = 0;
  let wrong = 0;
  // MRR + precision@K: recall mot minh khong noi duoc "chunk dung nam o hang may".
  let rrSum = 0;
  let precSum = 0;
  const misses = [];
  for (const c of cases) {
    let got = [];
    try { got = await retrieveFn(c.q, c.scope, K); } catch (e) { got = []; }
    const files = got.map((x) => fileOf(x.source));
    if (c.expect_source) {
      scoped++;
      const rank = files.findIndex((f) => accept(c.expect_source, f));
      const atK = rank >= 0;
      const at1 = atK && rank === 0;
      if (atK) hit++;
      if (at1) hitAt1++;
      rrSum += atK ? 1 / (rank + 1) : 0;
      precSum += files.length ? files.filter((f) => accept(c.expect_source, f)).length / files.length : 0;
      if (!atK) misses.push({ q: c.q, want: c.expect_source, got: files.join(' | ') || '(rong)' });
    } else {
      outOfScope++;
      if (files.length) { wrong++; misses.push({ q: c.q, want: '(khong chunk)', got: files.join(' | ') }); }
    }
  }
  return {
    name,
    k: K,
    total: cases.length,
    recall_at_k: scoped ? +(hit / scoped).toFixed(4) : null,
    recall_at_1: scoped ? +(hitAt1 / scoped).toFixed(4) : null,
    mrr: scoped ? +(rrSum / scoped).toFixed(4) : null,
    precision_at_k: scoped ? +(precSum / scoped).toFixed(4) : null,
    out_of_scope: outOfScope,
    wrong_rate: outOfScope ? +(wrong / outOfScope).toFixed(4) : null,
    misses,
  };
}

function print(r) {
  const pct = (x) => (x === null ? 'n/a' : (x * 100).toFixed(1) + '%');
  const num = (x) => (x === null ? 'n/a' : x.toFixed(3));
  console.log(`${r.name.padEnd(8)} recall@${r.k}=${pct(r.recall_at_k)} recall@1=${pct(r.recall_at_1)} MRR=${num(r.mrr)} P@${r.k}=${num(r.precision_at_k)} wrong@${r.k}=${pct(r.wrong_rate)} (ngoai pham vi: ${r.out_of_scope})`);
  r.misses.forEach((m) => console.log(`   - "${m.q}"\n       can: ${m.want}\n       got: ${m.got}`));
}

async function main() {
  const cases = loadCases();
  const keyword = await score('keyword', keywordRetrieve, cases);
  const hybrid = await score('hybrid', (q, scope, k) => rag.retrieve(q, { scope, topK: k }), cases);

  const embInfo = require('../src/ai/embeddings').info();
  console.log(`EVAL RETRIEVAL (K=${K}, ${cases.length} cau, embedding: ${embInfo.model})`);
  print(keyword);
  print(hybrid);

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const out = {
    generated_at: new Date().toISOString(),
    k: K,
    questions: cases.length,
    embedding: embInfo,
    note: embInfo.available ? undefined : 'Embedding service chua cau hinh: hybrid = keyword (fallback). Chi la baseline keyword.',
    keyword,
    hybrid,
  };
  fs.writeFileSync(path.join(RESULTS_DIR, 'latest.json'), JSON.stringify(out, null, 2) + '\n');
  console.log('Da luu: eval/results/latest.json');
  await db.closePool().catch(() => {});
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error('EVAL FAIL:', (e && e.message) || e); process.exit(1); });
}

module.exports = { loadCases, accept, fileOf };

