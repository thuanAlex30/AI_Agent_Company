import { describe, it, expect, beforeEach } from 'vitest';
import { api, tryRefresh, readCsrf, writeCsrf } from './api.js';
import { mockFetch, okBody } from './test/mockFetch.js';

// api(): refresh token xoay vong khi 401, chi 1 lan refresh cho nhieu request
// dong thoi, giu nguyen Idempotency-Key qua vong retry, gui CSRF header.

describe('api client (ERP)', () => {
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
});
