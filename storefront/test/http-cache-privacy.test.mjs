// test/http-cache-privacy.test.mjs — cache KHONG duoc ro ri giua khach hang.
//
// Loi cu: cacheKey = method + path, va moi GET deu duoc cache. Endpoint tra cuu
// don hang xac thuc bang HEADER (X-Contact / X-Lookup-Token) => hai khach hang
// goi cung path se nhan chung response cua nhau.
//
// Chay: node --test storefront/test
import test from 'node:test';
import assert from 'node:assert/strict';

// Gia lap fetch de dem so lan goi mang that su.
const calls = [];
let responder = () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, data: {} }) });
globalThis.fetch = async (url, init = {}) => {
  const headers = init.headers || {};
  calls.push({ url, method: init.method || 'GET', headers, cache: init.cache, credentials: init.credentials });
  return responder(url, init);
};

const { request, clearCache } = await import('../src/services/http.js');

const json = (data) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, data }) });

test.beforeEach(() => { calls.length = 0; clearCache(); });

test('CACHE-1: tra cuu don hang bang X-Contact KHONG bi cache', async () => {
  responder = (url, init) => json({ order: 'A', contact: init.headers.get('X-Contact') });
  const p = '/api/public/orders/VN001';
  const a1 = await request(p, { headers: { 'X-Contact': '0901234567' } });
  const a2 = await request(p, { headers: { 'X-Contact': '0901234567' } });
  assert.equal(calls.length, 2, 'moi lan tra cuu phai goi mang (khong cache)');
  assert.ok(calls.every(call => call.cache === 'no-store'));
  assert.equal(a1.contact, '0901234567');
  assert.equal(a2.contact, '0901234567');
});

test('CACHE-2: hai khach hang cung URL khac header KHONG chia se response', async () => {
  responder = (url, init) => json({ owner: init.headers.get('X-Contact') });
  const p = '/api/public/orders/VN002';
  const a = await request(p, { headers: { 'X-Contact': '0900000001' } });
  const b = await request(p, { headers: { 'X-Contact': '0900000002' } });
  assert.equal(a.owner, '0900000001');
  assert.equal(b.owner, '0900000002', 'khach B khong duoc nhan du lieu cua khach A');
});

test('CACHE-3: X-Lookup-Token khong bi cache', async () => {
  responder = (url, init) => json({ tokenSeen: init.headers.get('X-Lookup-Token') });
  const p = '/api/public/orders/VN003';
  await request(p, { headers: { 'X-Lookup-Token': 'tok-a' } });
  const r = await request(p, { headers: { 'X-Lookup-Token': 'tok-b' } });
  assert.equal(r.tokenSeen, 'tok-b');
});

test('CACHE-4: inflight KHONG gop request co header xac minh khac nhau', async () => {
  // Giu response de hai request chay dong thoi.
  let release;
  const gate = new Promise((r) => { release = r; });
  responder = async (url, init) => { await gate; return json({ owner: init.headers.get('X-Contact') }); };
  const p = '/api/public/orders/VN004';
  const pa = request(p, { headers: { 'X-Contact': '0900000011' } });
  const pb = request(p, { headers: { 'X-Contact': '0900000012' } });
  release();
  const [a, b] = await Promise.all([pa, pb]);
  assert.equal(calls.length, 2, 'khong duoc gop inflight khi credentials khac nhau');
  assert.equal(a.owner, '0900000011');
  assert.equal(b.owner, '0900000012');
});

test('CACHE-5: catalog CONG KHAI van duoc cache (khong giam hieu nang)', async () => {
  responder = () => json({ items: [{ sku: 'S1' }] });
  const p = '/api/public/products?limit=50';
  await request(p); await request(p);
  assert.equal(calls.length, 1, 'catalog cong khai phai duoc cache');
  assert.equal(calls[0].credentials, 'omit');
});

test('catalog requests with Headers or tuples stay out of the shared response cache', async () => {
  responder = (url, init) => json({ authorization: init.headers.get('Authorization') });
  const p = '/api/public/products?limit=10';
  assert.deepEqual(await request(p), { authorization: null });
  const [a, b] = await Promise.all([
    request(p, { headers: new Headers({ Authorization: 'Bearer first' }) }),
    request(p, { headers: [['authorization', 'Bearer second']] }),
  ]);
  assert.deepEqual([a.authorization, b.authorization], ['Bearer first', 'Bearer second']);
  assert.equal(calls.length, 3);
  assert.ok(calls.slice(1).every(call => call.cache === 'no-store' && call.credentials === 'same-origin'));
});

test('CACHE-6: endpoint ngoai allowlist KHONG cache', async () => {
  responder = () => json({});
  await request('/api/public/orders/VN005'); await request('/api/public/orders/VN005');
  assert.equal(calls.length, 2, 'mac dinh KHONG cache');
});

test('CACHE-7: cache key khong chua PII hay token', async () => {
  responder = () => json({});
  await request('/api/public/products');
  // Neu key chua header, goi lai voi header khac se tra cache cu; o day chi
  // kiem tra gian tiep: khong co string PII nao duoc gui trong URL/keys.
  const urls = calls.map((c) => c.url).join(' ');
  assert.ok(!/0901|@|token=/i.test(urls), 'khong duoc dua PII vao URL/query');
});
