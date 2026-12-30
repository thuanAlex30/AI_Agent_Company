import { describe, it, expect, beforeEach, vi } from 'vitest';
import { api, apiUpload, fmtVND, formatDecimal, resetSession, tryRefresh, readCsrf, writeCsrf } from './api.js';
import { mockFetch, okBody } from './test/mockFetch.js';

// api(): refresh token xoay vong khi 401, chi 1 lan refresh cho nhieu request
// dong thoi, giu nguyen Idempotency-Key qua vong retry, gui CSRF header.

describe('api client (ERP)', () => {
  it('renders exact database amounts and decimal strings without a Number conversion', () => {
    expect(fmtVND('9007199254740993')).toBe('9.007.199.254.740.993đ');
    expect(formatDecimal('-9007199254740993.01234')).toBe('-9.007.199.254.740.993,01234');
    expect(fmtVND(null)).toBe('—');
    expect(fmtVND(0)).toBe('0đ');
  });
  it('hủy GET khi người cuối rời trang và không dùng lại kết nối đã hủy', async () => {
    const calls = mockFetch({ '/api/read': () => ({ body: okBody(2) }) });
    const controller = new AbortController();
    const first = api('/api/read', { signal: controller.signal });
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.mock.calls[0][1].signal.aborted).toBe(true);
    await expect(api('/api/read')).resolves.toBe(2);
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it('thay phiên chặn kết quả cũ và không refresh 401 cũ', async () => {
    const calls = mockFetch({ '/api/old': () => ({ status: 401, body: {} }) });
    const old = api('/api/old');
    resetSession();
    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('không lặp refresh sau lần thử lại và không truyền cờ nội bộ vào fetch', async () => {
    const calls = mockFetch({
      '/api/auth/refresh': () => ({ body: okBody({ csrf_token: 'fresh' }) }),
      '/api/locked': () => ({ status: 401, body: {} }),
    });
    await expect(api('/api/locked')).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(calls.mock.calls.map(([url]) => url)).toEqual(['/api/locked', '/api/auth/refresh', '/api/locked']);
    await expect(api('/api/locked', { _retry: true })).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(calls).toHaveBeenCalledTimes(4);
    expect(calls.mock.calls[3][1]).not.toHaveProperty('_retry');
  });

  it('giữ FormData, khóa và CSRF mới nhất qua refresh, để trình duyệt đặt boundary', async () => {
    writeCsrf('before');
    const form = new FormData();
    form.append('csv', 'a,b');
    let attempts = 0;
    const calls = mockFetch({
      '/api/auth/refresh': () => ({ body: okBody({ csrf_token: 'after' }) }),
      '/api/upload': () => ++attempts === 1 ? { status: 401, body: {} } : { body: okBody(1) },
    });
    await expect(apiUpload('/api/upload', form, { credentials: 'omit', headers: new Headers({
      'x-csrf-token': 'stale', 'content-type': 'multipart/form-data', 'idempotency-key': 'k',
    }) })).resolves.toBe(1);
    const uploads = calls.mock.calls.filter(([url]) => url === '/api/upload');
    expect(uploads).toHaveLength(2);
    uploads.forEach(([, init], index) => {
      expect(init.body).toBe(form);
      expect(init.credentials).toBe('include');
      expect(new Headers(init.headers).get('x-csrf-token')).toBe(index ? 'after' : 'before');
      expect(new Headers(init.headers).has('content-type')).toBe(false);
      expect(init.headers['Idempotency-Key']).toBe('k');
    });
  });

  it('huỷ một người dùng chung GET vẫn giữ kết quả cho người còn lại', async () => {
    const transport = mockFetch({ '/api/shared': () => ({ body: okBody(42) }) });
    const controller = new AbortController();
    const first = api('/api/shared', { signal: controller.signal });
    const second = api('/api/shared');
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await expect(second).resolves.toBe(42);
    expect(transport).toHaveBeenCalledTimes(1);
    await api('/api/shared');
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls.every(([, init]) => init.cache === 'no-store')).toBe(true);
  });

  it('settles a hung request at its deadline and cancels custom requests on identity change', async () => {
    const signals = [];
    globalThis.fetch = (_, { signal }) => {
      signals.push(signal);
      return new Promise(() => {});
    };
    await expect(api('/api/hung', { timeoutMs: 5 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(signals[0].aborted).toBe(true);
    const old = api('/api/hung', { headers: { Accept: 'application/json' } });
    resetSession();
    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals[1].aborted).toBe(true);
  });

  it('giữ mã 503 khi refresh gián đoạn', async () => {
    mockFetch({
      '/api/auth/refresh': () => ({ status: 503, body: {} }),
      '/api/orders': () => ({ status: 401, body: {} }),
    });
    await expect(api('/api/orders')).rejects.toMatchObject({ status: 503 });
  });

  it('phân biệt JSON hỏng và lỗi HTTP kèm Retry-After', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const date = new Date(Date.now() + 60000).toUTCString();
    try {
    for (const [status, value, expected] of [[200, '', { code: 'INVALID_JSON' }], [429, '12', { retryAfter: 12 }], [503, date, { retryAfter: 60 }]]) {
      globalThis.fetch = async () => new Response('<html>', { status, headers: { 'Retry-After': value } });
      await expect(api('/api/down')).rejects.toMatchObject({ status, ...expected });
    }
    } finally { now.mockRestore(); }
  });

  beforeEach(() => {
    document.cookie = 'csrf_token=; max-age=0; path=/';
  });

  it('doc/ghi cookie csrf_token', () => {
    writeCsrf('tok-1');
    expect(readCsrf()).toBe('tok-1');
  });

  it('401 -> refresh 1 lan -> retry thanh cong va gui kem X-CSRF-Token', async () => {
    let meCalls = 0;
    writeCsrf('csrf-x');
    const fetchFn = mockFetch({
      '/api/auth/refresh': () => ({ body: okBody({ csrf_token: 'csrf-y' }) }),
      '/api/orders': () => {
        meCalls += 1;
        if (meCalls === 1) return { status: 401, body: { ok: false, error: { code: 'AUTH', message: 'het han' } } };
        return { body: okBody({ id: 1 }) };
      },
    });
    const out = await api('/api/orders');
    expect(out).toEqual({ id: 1 });
    const orderCalls = fetchFn.mock.calls.filter(([u]) => String(u) === '/api/orders');
    expect(orderCalls.length).toBe(2);
    // Retry mang CSRF moi (refresh xoay vong token)
    expect(orderCalls[1][1].headers['X-CSRF-Token']).toBe('csrf-y');
    expect(document.cookie).toContain('csrf_token=csrf-y');
  });

  it('nhieu request 401 dong thoi -> CHI 1 lan refresh', async () => {
    let refreshCalls = 0;
    let hits = 0;
    const fetchFn = mockFetch({
      '/api/auth/refresh': () => { refreshCalls += 1; return { body: okBody({ csrf_token: 'c' }) }; },
      '/api/a': () => { hits += 1; return hits <= 2 ? { status: 401, body: { ok: false, error: { code: 'AUTH' } } } : { body: okBody('a') }; },
      '/api/b': () => { hits += 1; return hits <= 2 ? { status: 401, body: { ok: false, error: { code: 'AUTH' } } } : { body: okBody('b') }; },
    });
    const [ra, rb] = await Promise.all([api('/api/a'), api('/api/b')]);
    expect([ra, rb]).toEqual(['a', 'b']);
    expect(refreshCalls).toBe(1);
    expect(fetchFn).toHaveBeenCalled();
  });

  it('serializes token rotations between tabs and sends the current cookie', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    let tail = Promise.resolve();
    const lock = vi.fn((name, { signal }, callback) => {
      const result = tail.then(() => { signal.throwIfAborted(); return callback({ name }); });
      tail = result.catch(() => {});
      return result;
    });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: lock } });
    let finishFirst;
    let firstSent;
    const sending = new Promise(resolve => { firstSent = resolve; });
    const response = token => new Response(JSON.stringify(okBody({ csrf_token: token })));
    const original = globalThis.fetch;
    const fetch = vi.fn().mockImplementationOnce(() => new Promise(resolve => {
      finishFirst = () => resolve(response('tab-one'));
      firstSent();
    })).mockImplementationOnce(async () => response('tab-two'));
    globalThis.fetch = fetch;
    try {
      vi.resetModules();
      const otherTab = await import('./api.js');
      writeCsrf('initial');
      const first = tryRefresh();
      await sending;
      const second = otherTab.tryRefresh();
      expect(lock).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenCalledTimes(1);
      finishFirst();
      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      expect(fetch.mock.calls[1][1].headers['X-CSRF-Token']).toBe('tab-one');
      expect(readCsrf()).toBe('tab-two');
    } finally {
      finishFirst?.();
      globalThis.fetch = original;
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else delete navigator.locks;
    }
  });

  it('refresh that bai -> nem AUTH_EXPIRED va phat su kien auth:expired', async () => {
    mockFetch({
      '/api/auth/refresh': () => ({ status: 401, body: { ok: false, error: { code: 'AUTH' } } }),
      '/api/orders': () => ({ status: 401, body: { ok: false, error: { code: 'AUTH', message: 'het han' } } }),
    });
    let expired = 0;
    const onExpired = () => { expired += 1; };
    window.addEventListener('auth:expired', onExpired);
    await expect(api('/api/orders')).rejects.toMatchObject({ code: 'AUTH_EXPIRED', status: 401 });
    window.removeEventListener('auth:expired', onExpired);
    expect(expired).toBe(1);
  });

  it('403 tu backend -> nem loi kem status/code, KHONG retry', async () => {
    const fetchFn = mockFetch({
      '/api/finance/kpis': () => ({ status: 403, body: { ok: false, error: { code: 'FORBIDDEN', message: 'khong du quyen' } } }),
    });
    await expect(api('/api/finance/kpis')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(fetchFn.mock.calls.filter(([u]) => String(u) === '/api/finance/kpis').length).toBe(1);
  });

  it('tryRefresh khong co phien -> tra false (khong nem)', async () => {
    mockFetch({ '/api/auth/refresh': () => ({ status: 401, body: { ok: false, error: { code: 'AUTH' } } }) });
    await expect(tryRefresh()).resolves.toBe(false);
  });

  it('Idempotency-Key duoc GIU NGUYEN qua vong retry sau refresh', async () => {
    let hits = 0;
    const fetchFn = mockFetch({
      '/api/auth/refresh': () => ({ body: okBody({ csrf_token: 'fresh' }) }),
      '/api/orders': () => {
        hits += 1;
        if (hits === 1) return { status: 401, body: { ok: false, error: { code: 'AUTH' } } };
        return { body: okBody({ id: 9 }) };
      },
    });
    await api('/api/orders', { method: 'POST', headers: { 'Idempotency-Key': 'fixed-key-123' }, body: '{}' });
    const calls = fetchFn.mock.calls.filter(([u]) => String(u) === '/api/orders');
    expect(calls).toHaveLength(2);
    expect(calls[0][1].headers['Idempotency-Key']).toBe('fixed-key-123');
    expect(calls[1][1].headers['Idempotency-Key']).toBe('fixed-key-123', 'retry khong duoc sinh key moi');
  });

  it('CSRF khong bi opts.headers ghi de thanh gia tri cu', async () => {
    writeCsrf('csrf-current');
    const fetchFn = mockFetch({ '/api/x': () => ({ body: okBody(1) }) });
    // caller truyen header CSRF cu (stale) -> phai dung cookie moi nhat.
    await api('/api/x', { headers: { 'X-CSRF-Token': 'stale' } });
    expect(fetchFn.mock.calls[0][1].headers['X-CSRF-Token']).toBe('csrf-current',
      'CSRF tu cookie phai thang caller de khong gui token cu');
  });

  it('phan biet 429 (kem retryAfter) va 500/409/422', async () => {
    mockFetch({ '/api/rate': () => ({ status: 429, body: { ok: false, error: { code: 'RATE_LIMIT', message: 'qua nhanh' } } }) });
    await expect(api('/api/rate')).rejects.toMatchObject({ status: 429, code: 'RATE_LIMIT' });
    mockFetch({ '/api/conflict': () => ({ status: 409, body: { ok: false, error: { code: 'CONFLICT', message: 'da thay doi' } } }) });
    await expect(api('/api/conflict')).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    mockFetch({ '/api/val': () => ({ status: 422, body: { ok: false, error: { code: 'VALIDATION', message: 'sai' } } }) });
    await expect(api('/api/val')).rejects.toMatchObject({ status: 422, code: 'VALIDATION' });
    mockFetch({ '/api/down': () => ({ status: 500, body: { ok: false, error: { code: 'SERVER', message: 'loi he thong' } } }) });
    await expect(api('/api/down')).rejects.toMatchObject({ status: 500, code: 'SERVER' });
  });
});
