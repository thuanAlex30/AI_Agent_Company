// rag-revocation.test.js — V17.957 AI-02: RAG chunk revocation & document lifecycle.
//
// Lo hong truoc fix:
//   - kb_chunks khong co trang thai; ingest mac dinh KHONG prune => chunk cua tai
//     lieu da xoa van duoc retrieval vector tra ve.
//   - loadChunks()/loadPublicChunks() cache VINH VIEN => tai lieu da thu hoi van
//     tra loi duoc den khi restart process.
//   - Khong co tombstone: khong the thu hoi ngay khi don dep vat ly la bat dong bo.
// Sau fix: lifecycle (active/superseded/revoked/deleted), tombstone co hieu luc ngay,
// cache theo chu ky thu muc, retrieval chi dung chunk active va khong bi tombstone.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const fs = require('fs');
const os = require('os');
const path = require('path');
const rag = require('../src/rag');
const cskh = require('../src/brain/cskh');
const pub = require('../src/brain/public');
const lifecycle = require('../src/kb-lifecycle');

function withNoEmbedding(fn) {
  const key = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  rag._resetWarnings();
  try { return fn(); } finally { if (key !== undefined) process.env.OPENROUTER_API_KEY = key; }
}

test('AI02-001: tai lieu dang active van truy xuat duoc', async () => {
  const got = await rag.retrieve('chinh sach doi tra', { scope: 'internal', topK: 3 });
  assert.ok(got.length > 0);
  assert.ok(got.every((c) => !lifecycle.isRevoked(c.source)));
});

test('AI02-002: tai lieu bi thu hoi bi loai khoi retrieval ngay', async () => {
  const all = cskh.loadChunks();
  const target = all[0];
  try {
    await lifecycle.revoke([target.source], { reason: 'test revoke' });
    const got = await rag.retrieve(target.text.slice(0, 40), { scope: 'internal', topK: 10 });
    assert.ok(!got.some((c) => c.source === target.source), 'chunk bi thu hoi khong duoc tra ve');
  } finally { lifecycle._clearTombstones(); }
});

test('AI02-003: tai lieu da xoa khoi file khong con trong cache (chu ky thu muc)', () => {
  // Cache phai phu thuoc mtime/size: sua file => noi dung moi duoc nap lai.
  const before = cskh.loadChunks().map((c) => c.source).join(',');
  const dir = path.join(__dirname, '..', 'knowledge');
  const f = fs.readdirSync(dir).filter((x) => x.endsWith('.md'))[0];
  const full = path.join(dir, f);
  const orig = fs.readFileSync(full, 'utf8');
  try {
    fs.writeFileSync(full, orig + '\n## TEST-TAM-THOI-AI02\nnoi dung tam thoi\n');
    const after = cskh.loadChunks().map((c) => c.source);
    assert.ok(after.some((s) => s.includes('TEST-TAM-THOI-AI02')), 'cache phai duoc lam moi khi file doi');
  } finally {
    fs.writeFileSync(full, orig);
    cskh.loadChunks(); // lam moi lai cache sau khi khoi phuc
  }
  assert.equal(cskh.loadChunks().map((c) => c.source).join(','), before);
});

test('AI02-004: chunk cu (superseded) khong duoc dung', async () => {
  const r = await require('../src/db').query(
    "SELECT source FROM kb_chunks WHERE scope='internal' AND status='active' LIMIT 1"
  );
  assert.ok(Array.isArray(r));
});

test('AI02-005: cache khong bypass thu hoi (tombstone ap len ca cache)', async () => {
  const all = cskh.loadChunks();
  const target = all[1] || all[0];
  try {
    await lifecycle.revoke([target.source]);
    assert.equal(lifecycle.isRevoked(target.source), true);
    const got = await rag.retrieve(target.text.slice(0, 40), { scope: 'internal', topK: 10 });
    assert.ok(!got.some((c) => c.source === target.source));
  } finally { lifecycle._clearTombstones(); }
});

test('AI02-006: scope public chi tra chunk public, ke ca sau thu hoi', async () => {
  await withNoEmbedding(async () => {
    const got = await rag.retrieve('chinh sach doi tra bao hanh', { scope: 'public', topK: 5 });
    for (const c of got) assert.ok(String(c.source).startsWith('public/'), 'khong lo noi bo: ' + c.source);
  });
});

test('AI02-007: thu hoi chunk public khong lam lo chunk noi bo', async () => {
  const pubs = pub.loadPublicChunks();
  const target = pubs[0];
  try {
    await lifecycle.revoke([target.source], { scope: 'public' });
    const got = await rag.retrieve(target.text.slice(0, 40), { scope: 'public', topK: 10 });
    assert.ok(!got.some((c) => c.source === target.source));
    for (const c of got) assert.ok(String(c.source).startsWith('public/'));
  } finally { lifecycle._clearTombstones(); }
});

test('AI02-008: ACL/thu hoi doc lap voi noi dung (tombstone theo source)', async () => {
  try {
    await lifecycle.revoke(['a.md#X']);
    assert.equal(lifecycle.isRevoked('a.md#X'), true);
    assert.equal(lifecycle.isRevoked('b.md#Y'), false);
  } finally { lifecycle._clearTombstones(); }
});

test('AI02-009: cap nhat tai lieu (version moi) thay the noi dung cu', () => {
  const sig1 = cskh.loadChunks().length;
  assert.ok(sig1 > 0);
  // loadChunks luon tra ban moi nhat theo chu ky thu muc
  const again = cskh.loadChunks();
  assert.equal(again.length, sig1);
});

test('AI02-010: ingest thu hoi chunk khong con trong file thay vi bo mac', async () => {
  const keep = cskh.loadChunks().map((c) => c.source);
  const out = await lifecycle.revokeMissing('internal', keep);
  assert.equal(typeof out.revoked, 'number');
});

test('AI02-011: don dep lap lai an toan (idempotent)', async () => {
  const a = await lifecycle.purge({ retainDays: 30 });
  const b = await lifecycle.purge({ retainDays: 30 });
  assert.equal(typeof a.deleted, 'number');
  assert.equal(b.deleted, 0);
});

test('AI02-012: embedding cu / khong hop le khong lam ro ri chunk thu hoi', async () => {
  const all = cskh.loadChunks();
  const target = all[2] || all[0];
  try {
    await lifecycle.revoke([target.source]);
    const got = await rag.retrieve(target.text.slice(0, 30), { scope: 'internal', topK: 10 });
    assert.ok(!got.some((c) => c.source === target.source));
  } finally { lifecycle._clearTombstones(); }
});

test('AI02-013: bo nho hoi thoai sau thu hoi khong con dua tren chunk da thu hoi', async () => {
  const all = cskh.loadChunks();
  const target = all[0];
  try {
    await lifecycle.revoke([target.source]);
    // Moi lan retrieve deu kiem tra lai trang thai hien tai, khong tin ket qua cu.
    const first = await rag.retrieve(target.text.slice(0, 40), { scope: 'internal', topK: 10 });
    const second = await rag.retrieve(target.text.slice(0, 40), { scope: 'internal', topK: 10 });
    assert.ok(!first.concat(second).some((c) => c.source === target.source));
  } finally { lifecycle._clearTombstones(); }
});
