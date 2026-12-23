// test/customer-refresh.test.mjs — single-flight refresh khi access token het han.
//
// Loi cu: moi request 401 tu goi refresh rieng. Backend XOAY VONG refresh token
// va coi token da rotate bi dung lai la REUSE => thu hoi TOAN BO phien. Vi vay
// 3 request cung 401 phai chi dung CHUNG mot lan refresh.
import test from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let accessValid = false;      // access token "het han" ban dau
let refreshCount = 0;
let refreshShouldFail = false;

globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '');
  calls.push({ path, method: init.method || 'GET' });
  const json = (data, status = 200) => ({
    ok: status < 400, status, headers: { get: () => null },
    json: async () => ({ ok: status < 400, data, error: status >= 400 ? { code: 'AUTH', message: 'het han' } : undefined }),
  });
  if (path === '/api/public/customer/refresh') {
    refreshCount += 1;
    // Do tre de cac request khac 401 trong luc refresh dang chay.
    await new Promise((r) => setTimeout(r, 30));
    if (refreshShouldFail) return json(null, 401);
    accessValid = true;
    return json({ account: { id: 1, email: 'a@b.c' } });
  }
  if (path === '/api/public/customer/me') return accessValid ? json({ account: { id: 1 } }) : json(null, 401);
  if (path === '/api/public/customer/addresses') return accessValid ? json({ items: [] }) : json(null, 401);
  if (path === '/api/public/customer/orders') return accessValid ? json({ items: [] }) : json(null, 401);
  return json({});
};

const { customerApi, setSessionExpiredHandler } = await import('../src/services/customer.js');

test.beforeEach(() => {
  calls.length = 0; accessValid = false; refreshCount = 0; refreshShouldFail = false;
  setSessionExpiredHandler(() => {});
});

test('R-1: nhieu request cung 401 chi dung MOT lan refresh (khong bi coi la reuse)', async () => {
  const out = await Promise.all([customerApi.me(), customerApi.addresses(), customerApi.orders()]);
  assert.equal(refreshCount, 1, 'chi duoc refresh 1 lan, thuc te: ' + refreshCount);
  assert.ok(out[0].account && Array.isArray(out[1].items) && Array.isArray(out[2].items));
});

test('R-2: refresh that bai => bao session expired + khong retry vo han', async () => {
  refreshShouldFail = true;
  let expired = 0;
  setSessionExpiredHandler(() => { expired += 1; });
  await assert.rejects(() => customerApi.me(), (e) => e.status === 401);
  assert.equal(expired, 1, 'phai clear trang thai auth 1 lan');
  assert.equal(refreshCount, 1);
  assert.equal(calls.filter((c) => c.path === '/api/public/customer/me').length, 1, 'khong retry khi refresh that bai');
});

test('R-3: 401 tu chinh /refresh khong kich hoat refresh lan nua', async () => {
  refreshShouldFail = true;
  await assert.rejects(() => customerApi.refresh());
  assert.equal(refreshCount, 1, 'refresh khong tu goi lai chinh no');
});

test('R-4: loi khong phai 401 thi khong refresh', async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({ ok: false, error: { code: 'BOOM', message: 'loi' } }) });
  try {
    // GET 500 duoc retry toi da 2 lan o lop http roi moi that bai (khong phai 401).
    await assert.rejects(() => customerApi.me());
    assert.equal(refreshCount, 0, 'khong duoc refresh khi loi khong phai 401');
  } finally { globalThis.fetch = saved; }
});
