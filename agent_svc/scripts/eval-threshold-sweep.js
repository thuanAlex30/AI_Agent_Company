// eval-threshold-sweep.js (L5) — quet RAG_MIN_SCORE tren bo cau hoi that, in
// recall@K / wrong@K cho tung nguong de chon bang so lieu, khong bang cam tinh.
// Chay: node scripts/eval-threshold-sweep.js
'use strict';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
require('dotenv').config();
const rag = require('../src/rag');
const { loadCases, accept, fileOf } = require('./eval-retrieval');

const K = Number(process.env.EVAL_K || 3);
const GRID = (process.env.SWEEP || '0.15,0.20,0.25,0.30,0.35,0.40,0.45,0.50').split(',').map(Number);

(async () => {
  const cases = loadCases();
  const db = require('../src/db');
  console.log('nguong | recall@K | MRR   | wrong@K (ngoai pham vi)');
  for (const t of GRID) {
    process.env.RAG_MIN_SCORE = String(t);
    let hit = 0, scoped = 0, wrong = 0, oos = 0, rr = 0;
    for (const c of cases) {
      let got = [];
      try { got = await rag.retrieve(c.q, { scope: c.scope, topK: K }); } catch { got = []; }
      const files = got.map((x) => fileOf(x.source));
      if (c.expect_source) {
        scoped++;
        const rank = files.findIndex((f) => accept(c.expect_source, f));
        if (rank >= 0) { hit++; rr += 1 / (rank + 1); }
      } else {
        oos++;
        if (files.length) wrong++;
      }
    }
    const pct = (x) => (x * 100).toFixed(1) + '%';
    console.log(`${t.toFixed(2)}   | ${pct(hit / scoped)}    | ${(rr / scoped).toFixed(3)} | ${pct(wrong / oos)} (${wrong}/${oos})`);
  }
  await db.closePool().catch(() => {});
  process.exit(0);
})().catch((e) => { console.error('SWEEP FAIL:', (e && e.message) || e); process.exit(1); });
