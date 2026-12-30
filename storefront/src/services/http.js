// services/http.js — B1 lop HTTP dung chung (spec §7.3)
// - timeout 10s cho moi GET
// - retry TOI DA 2 lan cho GET (backoff 500ms, 1500ms) — POST KHONG tu thu lai
// - AbortController de huy request cu khi doi route/doi tu khoa
// - 429 doc Retry-After → thong bao thanhien; 5xx/mat mang → loi ro rang
// - khong bao gio ghi PII (SDT/email/lookup token) vao console

const BASE = '';
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_GET_RETRY = 2;
const BACKOFF_MS = [500, 1500];

const cache = new Map();
const CACHE_TTL = 10000;
const inflight = new Map();
// V19.3: moi lan invalidate tang generation. GET cu (bat dau truoc mutation)
// khong duoc phep ghi vao cache cua generation moi.
let cacheGeneration = 0;

// ---------------------------------------------------------------------------
// CACHE BY ALLOWLIST (khong mac dinh)
//
// LOI CU: `useCache = isGet` va `cacheKey = method + path`. Endpoint tra cuu don
// hang xac thuc bang HEADER (X-Contact / X-Lookup-Token), nen hai khach hang
// khac nhau goi CUNG path se chia se cung mot entry cache va cung mot inflight
// promise => khach B co the nhan don hang / trang thai thanh toan cua khach A.
// Header xac minh KHONG duoc phep dua vao cache key (se luu PII/token trong bo
// nho), nen cach duy nhat dung la KHONG CACHE cac endpoint do.
//
// Chi cac duong dan duoi day duoc cache: du lieu catalog CONG KHAI, khong phu
// thuoc nguoi dung, khong co header xac minh.
// ---------------------------------------------------------------------------
const CACHEABLE = [
  /^\/api\/public\/products(\?|$)/,
  /^\/api\/public\/products\/[^/]+$/,
  /^\/api\/public\/services(\?|$)/,
  /^\/api\/public\/banners(\?|$)/,
  /^\/api\/public\/promotions(\?|$)/,
];

function friendlyError(code, status, msg) {
  if (code === 'RATE_LIMIT') {
    return 'Bạn thao tác hơi nhanh, vui lòng thử lại sau ít phút.';
  }
  if (status === 0) return 'Mạng chậm hoặc mất kết nối. Kiểm tra mạng rồi thử lại.';
  if (status >= 500) return 'Hệ thống đang bận. Thử lại sau ít phút nhé.';
  return msg || 'Có lỗi xảy ra, vui lòng thử lại.';
}

function err(code, status, msg, extra) {
  return Object.assign(new Error(friendlyError(code, status, msg)), {
    code: code || 'UNKNOWN',
    status: status || 0,
    ...(extra || {}),
  });
}

async function consume(shared, key, signal) {
  shared.subscribers++;
  let abort;
  try {
    if (!signal) return await shared.run;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(err('ABORTED', 0));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    return await Promise.race([shared.run, cancelled]);
  } finally {
    signal?.removeEventListener('abort', abort);
    if (--shared.subscribers === 0 && signal?.aborted) {
      if (inflight.get(key) === shared) inflight.delete(key);
      shared.controller.abort();
    }
  }
}

/**
 * @param {string} path
 * @param {{method?:string, body?:any, headers?:HeadersInit, signal?:AbortSignal, cache?:boolean}} opts
 */
export async function request(path, opts = {}) {
  if (opts.signal?.aborted) throw err('ABORTED',0);
  const method = (opts.method || 'GET').toUpperCase();
  const timeoutMs = Number(opts.timeoutMs || DEFAULT_TIMEOUT_MS);
  const isGet = method === 'GET';
  const headers = new Headers(opts.headers);
  // Shared catalog responses are anonymous and independent of caller headers.
  const anonymous = isGet && headers.keys().next().done && CACHEABLE.some(re => re.test(path));
  const useCache = anonymous && opts.cache !== false;
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const consumer = useCache ? opts.signal : null;
  const cacheKey = method + ' ' + path;

  // 1. Cache in-memory (stale-while-revalidate don gian)
  if (useCache) {
    const hit = cache.get(cacheKey);
    if (hit && hit.gen === cacheGeneration && Date.now() - hit.at < CACHE_TTL) return hit.data;
  }
  // 2. Gop request trung lap (tranh N+1) — chi trong generation hien tai.
  if (useCache && inflight.has(cacheKey)) {
    const f = inflight.get(cacheKey);
    if (f.gen === cacheGeneration) return consume(f, cacheKey, consumer);
  }

  const shared = useCache ? { controller: new AbortController(), gen: cacheGeneration, subscribers: 0 } : null;
  if (shared) opts = { ...opts, signal: shared.controller.signal };
  const startedGen = cacheGeneration;
  const run = (async () => {
    const retries = isGet ? MAX_GET_RETRY : 0;
    let lastErr = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      // Neu caller da huy TRUOC khi bat dau (hoac trong luc backoff) => dung ngay.
      if (opts.signal && opts.signal.aborted) throw err('ABORTED', 0, 'Da huy');
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      // Ket noi signal ben ngoai (doi route / doi tu khoa)
      const onAbort = () => controller.abort();
      if (opts.signal) {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        const res = await fetch(BASE + path, {
          method,
          signal: controller.signal,
          credentials: anonymous ? 'omit' : 'same-origin',
          ...(isGet ? { cache: 'no-store' } : {}),
          headers,
          ...(opts.body !== undefined ? { body: opts.body } : {}),
        });

        const header = res.headers.get('Retry-After');
        const retryAfter = /^\d+$/.test(header) ? Number(header) : Math.max(0, Math.ceil((Date.parse(header)-Date.now())/1000));
        let body;
        try { body = await res.json(); }
        catch (e) {
          if (controller.signal.aborted) throw e;
          if (res.ok) throw err('INVALID_RESPONSE',res.status,'Phản hồi không hợp lệ.');
        }
        controller.signal.throwIfAborted();
        if (res.ok && (!body || typeof body !== 'object')) throw err('INVALID_RESPONSE',res.status);

        if (res.status === 429) {
          throw err('RATE_LIMIT', 429, body?.error?.message, { retryAfter: retryAfter || null });
        }
        if (!res.ok || body?.ok === false) {
          const code = body?.error?.code || 'HTTP_' + res.status;
          throw err(code, res.status, body?.error?.message);
        }

        const data = body?.data !== undefined ? body.data : body;
        // Chi ghi cache neu generation chua doi trong luc request chay.
        if (shared && startedGen === cacheGeneration && inflight.get(cacheKey) === shared) {
          if (cache.size >= 100) cache.delete(cache.keys().next().value);
          cache.set(cacheKey, { at: Date.now(), gen: startedGen, data });
        }
        return data;
      } catch (e) {
        // Phan biet HUY TU NGUOI DUNG vs TIMEOUT: cung la AbortError nhung y nghia khac.
        if (e.code === 'ABORTED') throw e;
        if (timedOut) throw err('TIMEOUT', 0, 'Mạng chậm, thử lại sau');
        if (opts.signal && opts.signal.aborted) throw err('ABORTED', 0, 'Da huy');
        if (e.name === 'AbortError') throw err('ABORTED', 0, 'Da huy');
        if (e.code === 'RATE_LIMIT' || (e.status >= 400 && e.status < 500)) throw e;
        if (e.code === 'INVALID_RESPONSE') throw e;
        lastErr = e.status >= 500 ? e : err('NETWORK', 0, 'Không kết nối được máy chủ');
        if (attempt < retries) {
          // Backoff co the bi huy: khong tiep tuc retry sau khi nguoi dung huy.
          const waitMs = BACKOFF_MS[attempt] || BACKOFF_MS[BACKOFF_MS.length - 1];
          await new Promise((resolve, reject) => {
            let done = false;
            const finish = (fn) => { if (done) return; done = true; opts.signal?.removeEventListener('abort', onAbortBackoff); fn(); };
            const t = setTimeout(() => finish(resolve), waitMs);
            function onAbortBackoff() { clearTimeout(t); finish(() => reject(err('ABORTED', 0, 'Da huy'))); }
            if (opts.signal) {
              if (opts.signal.aborted) onAbortBackoff();
              else opts.signal.addEventListener('abort', onAbortBackoff, { once: true });
            }
          });
        }
      } finally {
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      }
    }
    throw lastErr || err('UNKNOWN', 0, 'Lỗi không xác định');
  })();

  if (shared) {
    if (inflight.size >= 100) inflight.delete(inflight.keys().next().value);
    inflight.set(cacheKey, shared);
    shared.run = run.finally(() => {
      if (inflight.get(cacheKey) === shared) inflight.delete(cacheKey);
    });
    return consume(shared, cacheKey, consumer);
  }
  return run;
}

export function clearCache() {
  cacheGeneration += 1;
  cache.clear();
  inflight.clear(); // GET cu khong duoc ghi lai sau invalidation
}
