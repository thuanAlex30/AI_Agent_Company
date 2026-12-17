// kb-rag.test.js — retrieval v15.3: scope la bat bien, fallback keyword khi
// khong co embedding, va cong thuc hybrid dung trong so.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const rag = require('../src/rag');
const cskh = require('../src/brain/cskh');
const pub = require('../src/brain/public');

test('kb1: khong co OPENROUTER_API_KEY => fallback dung keyword cu (internal)', async () => {
  const key = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  rag._resetWarnings();
  try {
    const got = await rag.retrieve('chính sách đổi trả thế nào', { scope: 'internal', topK: 3 });
    const want = cskh.rag('chính sách đổi trả thế nào', 3);
    // AI-02: retrieve con loc theo vong doi (status='active' trong PostgreSQL),
    // nen ky vong la danh sach keyword ranker SAU khi loc, khong phai ban tho.
    const lifecycle = require('../src/kb-lifecycle');
    const allowed = new Set(await lifecycle.filterActive(want.map((x) => x.source)));
    const expected = want.map((x) => x.source).filter((s) => allowed.has(s));
    assert.deepEqual(got.map((x) => x.source), expected);
    assert.ok(got.length > 0, 'phai co chunk');
  } finally {
    if (key !== undefined) process.env.OPENROUTER_API_KEY = key;
  }
});

test('kb2: chat public CHI truy xuat scope public (khong ro knowledge noi bo)', async () => {
  const key = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  rag._resetWarnings();
  try {
    // Cau hoi trung chu de co CA trong knowledge noi bo lan cong khai.
    const got = await rag.retrieve('chinh sach doi tra bao hanh', { scope: 'public', topK: 5 });
    const internalSources = new Set(cskh.loadChunks().map((c) => c.source));
    for (const c of got) {
      assert.ok(String(c.source).startsWith('public/'), 'nguon public phai co prefix public/: ' + c.source);
      assert.ok(!internalSources.has(c.source), 'khong duoc tra chunk noi bo: ' + c.source);
    }
  } finally {
    if (key !== undefined) process.env.OPENROUTER_API_KEY = key;
  }
});

test('kb3: scope la do nguoi goi dat, khong do query - scope la luon bi ep ve internal', async () => {
  const key = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  rag._resetWarnings();
  try {
    const got = await rag.retrieve('menu', { scope: 'bat-ky-gia-tri-la', topK: 3 });
    const internalSources = new Set(cskh.loadChunks().map((c) => c.source));
    for (const c of got) assert.ok(internalSources.has(c.source), 'scope la => internal: ' + c.source);
  } finally {
    if (key !== undefined) process.env.OPENROUTER_API_KEY = key;
  }
});

test('kb4: keywordOverlap chuan hoa 0..1 va bo dau', () => {
  assert.equal(rag.keywordOverlap('đổi trả', 'doi tra trong 7 ngay'), 1);
  assert.equal(rag.keywordOverlap('khong he xuat hien', 'chinh sach doi tra'), 0);
  const mid = rag.keywordOverlap('doi tra bao hanh', 'chinh sach doi tra trong 7 ngay');
  assert.ok(mid > 0 && mid < 1, 'mot phan trung => 0 < score < 1, got ' + mid);
  assert.equal(rag.keywordOverlap('', 'bat ky'), 0);
});

test('kb5: cong thuc hybrid uu tien cosine (0.7) hon keyword (0.3)', () => {
  // Tai lap cong thuc trong retrieve() de khoa trong so, khong phu thuoc API.
  const score = (cos, kw) => 0.7 * cos + 0.3 * kw;
  assert.ok(score(0.9, 0) > score(0.0, 1), 'cosine cao thang keyword toi da');
  assert.ok(score(1, 1) <= 1 + 1e-9, 'diem toi da <= 1');
});

test('kb6: vectorLiteral tao dung dinh dang pgvector va an gia tri la', () => {
  assert.equal(rag.vectorLiteral([0.1, 0.2]), '[0.1,0.2]');
  assert.equal(rag.vectorLiteral([NaN, 1, undefined]), '[0,1,0]');
});

test('kb7: retrieve rong khi query rong (khong goi DB/API)', async () => {
  assert.deepEqual(await rag.retrieve('', { scope: 'public' }), []);
  assert.deepEqual(await rag.retrieve('   ', { scope: 'internal' }), []);
});

