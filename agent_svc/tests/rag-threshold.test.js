// rag-threshold.test.js — nguong lien quan: cau hoi ngoai pham vi PHAI tra []
// (de caller tu choi) thay vi tra chunk khong lien quan.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const rag = require('../src/rag');

test('rt1: nguong mac dinh 0.30, doi duoc bang env, gia tri la bi bo qua', () => {
  const saved = process.env.RAG_MIN_SCORE;
  try {
    delete process.env.RAG_MIN_SCORE;
    assert.equal(rag.MIN_SCORE(), 0.30);
    process.env.RAG_MIN_SCORE = '0.45';
    assert.equal(rag.MIN_SCORE(), 0.45);
    process.env.RAG_MIN_SCORE = '0';
    assert.equal(rag.MIN_SCORE(), 0);
    process.env.RAG_MIN_SCORE = 'abc';
    assert.equal(rag.MIN_SCORE(), 0.30, 'gia tri la => mac dinh');
    process.env.RAG_MIN_SCORE = '5';
    assert.equal(rag.MIN_SCORE(), 0.30, 'ngoai 0..1 => mac dinh');
  } finally { if (saved === undefined) delete process.env.RAG_MIN_SCORE; else process.env.RAG_MIN_SCORE = saved; }
});

test('rt2: trong so hybrid mac dinh 0.7 va bi chan trong 0..1', () => {
  const saved = process.env.RAG_W_VECTOR;
  try {
    delete process.env.RAG_W_VECTOR;
    assert.equal(rag.W_VECTOR(), 0.7);
    process.env.RAG_W_VECTOR = '0.5';
    assert.equal(rag.W_VECTOR(), 0.5);
    process.env.RAG_W_VECTOR = '2';
    assert.equal(rag.W_VECTOR(), 0.7);
  } finally { if (saved === undefined) delete process.env.RAG_W_VECTOR; else process.env.RAG_W_VECTOR = saved; }
});

test('rt3: keywordOverlap chuan hoa 0..1, cau hoi rong => 0', () => {
  assert.equal(rag.keywordOverlap('', 'abc'), 0);
  assert.equal(rag.keywordOverlap('chinh sach giao hang', 'chinh sach giao hang'), 1);
  const partial = rag.keywordOverlap('chinh sach giao hang', 'chinh sach');
  assert.ok(partial > 0 && partial < 1, 'mot phan => giua 0 va 1');
});

test('rt4: MOI chunk tra ve deu dat nguong (nguong duoc ap dung, khong chi trang tri)', async () => {
  const saved = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY; // duong keyword
  try {
    for (const q of ['cong thuc nau pho bo gia truyen mien nam', 'chinh sach giao hang', 'thoi tiet ha noi ngay mai']) {
      const out = await rag.retrieve(q, { scope: 'public', topK: 3 });
      for (const c of out) {
        assert.ok(rag.keywordOverlap(q, `${c.source} ${c.text}`) >= rag.MIN_SCORE(), `${q} -> ${c.source} phai dat nguong`);
      }
    }
  } finally { if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved; }
});

test('rt5: nguong cao => cau hoi ngoai pham vi bi tu choi ([])', async () => {
  const saved = { k: process.env.OPENROUTER_API_KEY, t: process.env.RAG_MIN_SCORE };
  delete process.env.OPENROUTER_API_KEY;
  process.env.RAG_MIN_SCORE = '0.8';
  try {
    const out = await rag.retrieve('cong thuc nau pho bo gia truyen mien nam', { scope: 'public', topK: 3 });
    assert.deepEqual(out, [], 'duoi nguong => khong tra gi de caller tu choi');
  } finally {
    if (saved.k !== undefined) process.env.OPENROUTER_API_KEY = saved.k;
    if (saved.t === undefined) delete process.env.RAG_MIN_SCORE; else process.env.RAG_MIN_SCORE = saved.t;
  }
});

test('rt6: cau hoi trong pham vi => van tra ket qua co source attribution', async () => {
  const saved = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    const out = await rag.retrieve('chinh sach giao hang', { scope: 'public', topK: 3 });
    assert.ok(out.length > 0, 'phai tim thay');
    assert.ok(out.every((c) => c.source && typeof c.score === 'number'), 'co source attribution');
  } finally { if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved; }
});

test('rt7: public va internal khong tron nguon (scope isolation)', async () => {
  const saved = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    const pub = await rag.retrieve('chinh sach giao hang', { scope: 'public', topK: 5 });
    assert.ok(pub.every((c) => String(c.source).startsWith('public/')), 'public chi tra tai lieu public');
  } finally { if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved; }
});

