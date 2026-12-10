import { vi } from 'vitest';

/**
 * Gia lap `fetch` theo route (path -> handler).
 * handler: (init) => { status?, body } | Promise<...>
 * Route khop theo prefix, dai nhat truoc (giong cach backend mount router).
 */
export function mockFetch(routes) {
  const keys = Object.keys(routes).sort((a, b) => b.length - a.length);
  const fn = vi.fn(async (input, init = {}) => {
    const url = String(input);
    const method = String(init.method || 'GET').toUpperCase();
    const key = keys.find((k) => url.startsWith(k));
    if (!key) {
      return jsonRes(404, { ok: false, error: { code: 'NOT_FOUND', message: 'no route ' + url } });
    }
    const r = await routes[key]({ url, method, init });
    return jsonRes(r.status ?? 200, r.body);
  });
  globalThis.fetch = fn;
  return fn;
}

export function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  };
}

/** Body thanh cong theo contract { ok: true, data }. */
export const okBody = (data) => ({ ok: true, data });
/** Body loi theo contract { ok: false, error: { code, message } }. */
export const errBody = (code, message) => ({ ok: false, error: { code, message } });
