// test/http-client-contract.test.mjs — timeout / retry / Retry-After / cache invalidation.
// Khong mock API thanh cong that: day la unit test cho hop dong cua HTTP client.
import test from 'node:test';
import assert from 'node:assert/strict';

const originalFetch = globalThis.fetch;
const calls = [];
let responder = () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, data: {} }) });
globalThis.fetch = async (url, init = {}) => { calls.push({ url, init }); return responder(url, init); };

const { request, clearCache } = await import('../src/services/http.js');
const { pub } = await import('../src/services/api.js');
const json = (data, status = 200, hdr = {}) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: (k) => hdr[k] || null },
  json: async () => ({ ok: status < 400, data, error: status >= 400 ? { code: 'X', message: 'loi' } : undefined }),
});

test.beforeEach(() => { calls.length = 0; clearCache(); });
test.after(() => { globalThis.fetch = originalFetch; });

test('HC-1: GET retry toi da 2 lan roi moi that bai', async () => {
  let n = 0;
  responder = () => { n += 1; return json(null, 500); };
  await assert.rejects(() => request('/api/public/products'));
  assert.equal(n, 3, '1 lan dau + 2 lan retry');
});

test('HC-2: POST khong tu retry', async () => {
  let n = 0;
  responder = () => { n += 1; return json(null, 500); };
  await assert.rejects(() => request('/api/public/orders', { method: 'POST', body: '{}' }));
  assert.equal(n, 1, 'POST khong duoc retry');
});

test('HC-3: 429 -> RATE_LIMIT va retryAfter', async () => {
  responder = () => json(null, 429, { 'Retry-After': '7' });
  await assert.rejects(() => request('/api/public/products'), (e) => {
    assert.equal(e.code, 'RATE_LIMIT');
    assert.equal(e.retryAfter, 7);
    return true;
  });
});

test('HC-4: abort do nguoi dung -> ABORTED, khong retry', async () => {
  let n = 0;
  responder = () => { n += 1; return json(null, 500); };
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(() => request('/api/public/products', { signal: ctrl.signal }), (e) => e.code === 'ABORTED');
  assert.equal(n, 0, 'khong gui request neu signal da abort');
});

test('HC-5: mutation thanh cong -> clear cache catalog', async () => {
  responder = () => json({ items: ['cu'] });
  await request('/api/public/products');
  responder = () => json({ ok: true });
  await pub('/api/public/orders', { method: 'POST', body: '{}' });
  responder = () => json({ items: ['moi'] });
  const after = await request('/api/public/products');
  assert.deepEqual(after.items, ['moi'], 'catalog phai duoc lam moi sau mutation');
});

test('HC-6: response loi KHONG duoc luu vao cache', async () => {
  responder = () => json(null, 500);
  await assert.rejects(() => request('/api/public/services'));
  responder = () => json({ fresh: true });
  const r = await request('/api/public/services');
  assert.equal(r.fresh, true, 'khong duoc tra lai ket qua loi cu');
});

test('V193-7: timeout tra TIMEOUT (khong phai ABORTED)', async () => {
  responder = (url, init) => new Promise((resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    setTimeout(() => resolve(json({ ok: true })), 1000);
  });
  await assert.rejects(
    () => request('/api/public/products?timeout=1', { timeoutMs: 10 }),
    (e) => e.code === 'TIMEOUT'
  );
});

test('V193-8: huy trong luc backoff -> ABORTED, khong retry tiep', async () => {
  let n = 0;
  responder = () => { n += 1; return json(null, 500); };
  const ctrl = new AbortController();
  const p = request('/api/public/products', { signal: ctrl.signal });
  await new Promise((r) => setTimeout(r, 30));
  ctrl.abort();
  await assert.rejects(() => p, (e) => e.code === 'ABORTED');
  assert.equal(n, 1, 'khong gui them request sau khi huy trong backoff');
});

test('a shared catalog request aborts transport after the last consumer leaves', async () => {
  responder = (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const a = new AbortController();
  const b = new AbortController();
  const path = '/api/public/products?search=coffee';
  const first = request(path, { signal: a.signal });
  const second = request(path, { signal: b.signal });
  const transport = calls[0].init.signal;
  assert.equal(calls.length, 1);
  a.abort();
  await assert.rejects(first, { code: 'ABORTED' });
  assert.equal(transport.aborted, false);
  b.abort();
  await assert.rejects(second, { code: 'ABORTED' });
  assert.equal(transport.aborted, true);
  responder = () => json({ items: ['new'] });
  assert.deepEqual(await request(path), { items: ['new'] });
  assert.equal(calls.length, 2);
});

test('V193-9: GET cu khong restore cache sau mutation (generation-aware)', async () => {
  let resolveFirst;
  responder = () => new Promise((resolve) => { resolveFirst = resolve; });
  const old = request('/api/public/products?gen=1');
  await new Promise((r) => setTimeout(r, 10));
  clearCache();
  responder = () => json({ items: ['moi'] });
  const fresh = await request('/api/public/products?gen=1');
  assert.deepEqual(fresh.items, ['moi']);
  resolveFirst(json({ items: ['cu'] }));
  await old;
  const after = await request('/api/public/products?gen=1');
  assert.deepEqual(after.items, ['moi'], 'response cu khong duoc phuc hoi vao cache');
});
