// rag-revocation.test.js — AI-02: RAG chunk revocation & document lifecycle.
//
// Bat bien: PostgreSQL (`kb_chunks.status`) la nguon su that ben vung. Thu hoi
// phai co hieu luc voi MOI process (khong chi process da goi revoke), ca duong
// vector lan keyword, va ca cache file trong RAM.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const fs = require('fs');
const path = require('path');
const db = require('../src/db');
const rag = require('../src/rag');
const cskh = require('../src/brain/cskh');
const pub = require('../src/brain/public');
const lifecycle = require('../src/kb-lifecycle');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 6)}`;

/** Chen 1 chunk gia de kiem tra vong doi ma khong phu thuoc file that. */
async function insertChunk({ scope = 'internal', source, body = 'noi dung thu nghiem', status = 'active' }) {
  await db.run(
    `INSERT INTO kb_chunks(scope, source, title, body, content_hash, status)
     VALUES(?,?,?,?,?,?) ON CONFLICT(scope, source) DO UPDATE SET status=EXCLUDED.status, body=EXCLUDED.body`,
    [scope, source, 'tieu de', body, 'hash', status]
  );
  return source;
}

async function dropChunk(source) {
  await db.run('DELETE FROM kb_chunks WHERE source=?', [source]);
}

async function statusOf(source) {
  const r = await db.get('SELECT status FROM kb_chunks WHERE source=? ORDER BY id DESC LIMIT 1', [source]);
  return r ? r.status : null;
}

test('AI02-001: tai lieu active van truy xuat duoc', async () => {
  const got = await rag.retrieve('chinh sach doi tra', { scope: 'internal', topK: 3 });
  assert.ok(got.length > 0);
});

test('AI02-002: thu hoi ghi trang thai vao PostgreSQL (khong chi RAM)', async () => {
  const src = await insertChunk({ source: uniq('test-doc') });
  try {
    const out = await lifecycle.revoke([src], { reason: 'test revoke' });
    assert.equal(out.revoked, 1);
    // Doc lai tu DB bang ket noi khac: trang thai phai ben vung.
    assert.equal(await statusOf(src), 'revoked');
  } finally { await dropChunk(src); }
});

test('AI02-003: thu hoi co hieu luc voi process khac (khong co tombstone RAM)', async () => {
  const src = await insertChunk({ source: uniq('test-doc') });
  try {
    await lifecycle.revoke([src]);
    // isRevoked doc tu DB, khong dua vao Map trong bo nho.
    assert.equal(await lifecycle.isRevoked(src), true);
  } finally { await dropChunk(src); }
});

test('AI02-004: chunk active khong bi coi la thu hoi', async () => {
  const src = await insertChunk({ source: uniq('test-doc') });
  try {
    assert.equal(await lifecycle.isRevoked(src), false);
  } finally { await dropChunk(src); }
});

test('AI02-005: source chua tung ingest khong bi chan (den tu file)', async () => {
  assert.equal(await lifecycle.isRevoked(uniq('chua-ingest')), false);
});

test('AI02-006: filterActive loai chunk bi thu hoi, giu chunk active', async () => {
  const a = await insertChunk({ source: uniq('test-doc') });
  const b = await insertChunk({ source: uniq('test-doc') });
  try {
    await lifecycle.revoke([b]);
    const kept = await lifecycle.filterActive([a, b]);
    assert.deepEqual(kept, [a]);
  } finally { await dropChunk(a); await dropChunk(b); }
});

test('AI02-007: scope public chi tra chunk public, khong lo noi bo', async () => {
  const got = await rag.retrieve('chinh sach doi tra bao hanh', { scope: 'public', topK: 5 });
  for (const c of got) assert.ok(String(c.source).startsWith('public/'), 'khong lo noi bo: ' + c.source);
});

test('AI02-008: chunk bi thu hoi khong duoc retrieval tra ve (duong vector)', async () => {
  const src = await insertChunk({ source: uniq('public/test'), scope: 'public', body: 'chinh sach thu hoi dac biet zzz' });
  try {
    await lifecycle.revoke([src], { scope: 'public' });
    const got = await rag.retrieve('chinh sach thu hoi dac biet zzz', { scope: 'public', topK: 10 });
    assert.ok(!got.some((c) => c.source === src));
  } finally { await dropChunk(src); }
});

test('AI02-009: cache file trong RAM tu lam moi khi file thay doi', () => {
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
    cskh.loadChunks();
  }
  assert.equal(cskh.loadChunks().map((c) => c.source).join(','), before);
});

test('AI02-010: ingest thu hoi chunk khong con trong file (va khoi phuc sau test)', async () => {
  const keep = cskh.loadChunks().map((c) => c.source);
  const out = await lifecycle.revokeMissing('internal', keep);
  assert.equal(typeof out.revoked, 'number');
  // Test KHONG duoc de lai trang thai revoked tren du lieu that cua DB dung chung.
  await db.run("UPDATE kb_chunks SET status='active', revoked_at=NULL, revoked_reason=NULL WHERE scope='internal' AND status='revoked'");
});

test('AI02-011: don dep lap lai an toan (idempotent)', async () => {
  const a = await lifecycle.purge({ retainDays: 30 });
  const b = await lifecycle.purge({ retainDays: 30 });
  assert.equal(typeof a.deleted, 'number');
  assert.equal(b.deleted, 0);
});

test('AI02-012: purge khong bao gio dong toi chunk active', async () => {
  const src = await insertChunk({ source: uniq('test-doc') });
  try {
    await lifecycle.purge({ retainDays: 30 });
    assert.equal(await statusOf(src), 'active');
  } finally { await dropChunk(src); }
});

test('AI02-013: revoke idempotent (chay 2 lan khong doi ket qua)', async () => {
  const src = await insertChunk({ source: uniq('test-doc') });
  try {
    const first = await lifecycle.revoke([src]);
    const second = await lifecycle.revoke([src]);
    assert.equal(first.revoked, 1);
    assert.equal(second.revoked, 0, 'lan 2 khong con dong nao doi');
    assert.equal(await statusOf(src), 'revoked');
  } finally { await dropChunk(src); }
});

test('AI02-014: stats bao cao dung theo scope/status', async () => {
  const out = await lifecycle.stats();
  assert.ok(Array.isArray(out.by_status));
  assert.ok(out.by_status.every((r) => r.scope && r.status && Number(r.c) >= 0));
});
