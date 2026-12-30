// api.js — lớp gọi API cho ERP frontend.
//
// Phase 5 (P1-13 + bổ sung):
//   - Refresh token TỰ ĐỘNG: khi access token hết hạn (401) và backend
//     còn refresh cookie => refresh 1 lần rồi retry request gốc.
//   - HÀNG ĐỢI: nhiều request cùng lúc gặp 401 => CHỈ 1 lệnh refresh
//     được chạy, các request còn lại chờ cùng promise (`refreshing`).
//   - CSRF: đọc cookie `csrf_token` (KHÔNG httpOnly) và gửi kèm header
//     `X-CSRF-Token` cho mọi request.
//   - Idempotency-Key được GIỮ NGUYÊN qua vòng retry (không sinh lại).

/** Đọc cookie `csrf_token` (cookie KHÔNG httpOnly nên JS đọc được). */
export function readCsrf() {
  if (typeof document === 'undefined' || !document.cookie) return '';
  const m = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/);
  try { return m ? decodeURIComponent(m[1]) : ''; }
  catch { return ''; }
}

/** Ghi cookie `csrf_token` từ response body (sau login/refresh). */
export function writeCsrf(token) {
  if (!token || typeof document === 'undefined') return;
  const maxAge = 7 * 24 * 3600; // cùng TTL với refresh cookie
  const sameSite = cookieSameSite();
  const secure = sameSite === 'none' ? '; secure' : '';
  document.cookie = `csrf_token=${encodeURIComponent(token)}; path=/; max-age=${maxAge}; samesite=${sameSite}${secure}`;
}

function cookieSameSite() {
  const isProd = typeof location !== 'undefined' && location.protocol === 'https:';
  return isProd ? 'none' : 'lax';
}

// Only pending default GETs share a transport. Never retain completed responses.
const pending = new Map();
let generation = 0;
let session = new AbortController();
let refreshSerial = 0;
let refreshing = null;
export const sessionChangeKey = 'bizops-erp-auth-change';
const sessionMutations = new Set(['/api/auth/login', '/api/auth/logout', '/api/auth/logout-all', '/api/auth/change-password']);

function sessionMarker() {
  try { return localStorage.getItem(sessionChangeKey); } catch { return null; }
}

function checkSession(epoch, marker) {
  if (epoch !== generation || marker !== sessionMarker()) throw new DOMException('Phiên đã thay đổi.', 'AbortError');
}

export function resetSession() {
  generation++;
  const previous = session;
  session = new AbortController();
  previous.abort(new DOMException('Phiên đã thay đổi.', 'AbortError'));
  pending.clear();
  refreshing = null;
}

async function untilAborted(signal, operation) {
  signal.throwIfAborted();
  let cancel;
  try {
    return await Promise.race([new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    }), operation()]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function withSessionLock(operation) {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) return operation();

  const identity = session.signal;
  const queue = new AbortController();
  const cancel = () => queue.abort(identity.reason);
  identity.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => queue.abort(new DOMException('Quá thời gian chờ.', 'TimeoutError')), 15000);
  let entered = false;
  try {
    // Coordinate session mutations across tabs before sending a rotating cookie.
    return await locks.request('bizops-erp-session', { signal: queue.signal }, () => {
      entered = true;
      clearTimeout(timer);
      identity.throwIfAborted();
      return operation();
    });
  } catch (error) {
    if (queue.signal.reason?.name === 'TimeoutError') {
      throw Object.assign(new Error('Quá thời gian chờ làm mới phiên.'), { code: 'TIMEOUT' });
    }
    if (entered || queue.signal.aborted) throw error;
    return operation();
  } finally {
    clearTimeout(timer);
    identity.removeEventListener('abort', cancel);
  }
}

// Fetch combines case variants of the same header. A stale token must never
// be appended to the cookie token, even for Headers and tuple-array callers.
function requestHeaders(input, multipart) {
  const headers = new Headers(input);
  headers.delete('X-CSRF-Token');
  if (multipart) headers.delete('Content-Type'); // fetch adds the FormData boundary
  else if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const csrf = readCsrf();
  const result = Object.fromEntries(headers);
  for (const name of ['Idempotency-Key', 'Content-Type']) {
    if (headers.has(name)) {
      result[name] = headers.get(name);
      delete result[name.toLowerCase()];
    }
  }
  if (csrf) result['X-CSRF-Token'] = csrf;
  return result;
}

function retrySeconds(value) {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
}

async function request(path, opts, epoch, retry, multipart, marker = sessionMarker()) {
  const { timeoutMs, signal, ...init } = opts;
  const sessionSignal = session.signal;
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  const endSession = () => controller.abort(sessionSignal.reason);
  signal?.throwIfAborted();
  checkSession(epoch, marker);
  signal?.addEventListener('abort', cancel, { once: true });
  sessionSignal.addEventListener('abort', endSession, { once: true });
  const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 2147483647) : multipart ? 120000 : 30000;
  const timer = setTimeout(() => controller.abort(new DOMException('Quá thời gian chờ.', 'TimeoutError')), duration);
  const serial = refreshSerial;
  const sentCsrf = readCsrf();
  try {
    const res = await untilAborted(controller.signal, () => fetch(path, {
      ...init, signal: controller.signal, credentials: 'include', cache: 'no-store',
      headers: requestHeaders(opts.headers, multipart),
    }));
    controller.signal.throwIfAborted();
    checkSession(epoch, marker);
    if (res.status === 401 && (!path.startsWith('/api/auth/') || (path === '/api/auth/me' && sentCsrf))) {
      const renewed = retry && (serial !== refreshSerial || await untilAborted(controller.signal, () => tryRefresh(sentCsrf)));
      controller.signal.throwIfAborted();
      checkSession(epoch, marker);
      if (renewed) return await request(path, { ...opts, signal: controller.signal }, epoch, false, multipart, marker);
      if (epoch === generation) {
        resetSession();
        window.dispatchEvent(new CustomEvent('auth:expired'));
      }
      throw Object.assign(new Error('Phiên đăng nhập đã hết.'), { status: 401, code: 'AUTH_EXPIRED' });
    }
    let body;
    try { body = await untilAborted(controller.signal, () => res.json()); }
    catch (cause) {
      controller.signal.throwIfAborted();
      if (res.ok) throw Object.assign(new Error('Phản hồi JSON không hợp lệ.', { cause }), { code: 'INVALID_JSON', status: res.status });
    }
    controller.signal.throwIfAborted();
    checkSession(epoch, marker);
    if (!res.ok || body?.ok !== true) {
      const err = Object.assign(new Error(body?.error?.message || 'HTTP ' + res.status), {
        status: res.status, code: body?.error?.code || (res.ok ? 'INVALID_RESPONSE' : 'HTTP_ERROR'),
        retryAfter: retrySeconds(res.headers?.get('Retry-After')),
      });
      if (err.code === 'PASSWORD_CHANGE_REQUIRED') window.dispatchEvent(new CustomEvent('auth:password-change-required'));
      throw err;
    }
    if (init.method && init.method !== 'GET') pending.clear();
    return body.data;
  } catch (error) {
    if (error.code === 'AUTH_EXPIRED') throw error;
    checkSession(epoch, marker);
    if (controller.signal.reason?.name === 'TimeoutError') {
      throw Object.assign(new Error('Quá thời gian chờ phản hồi.'), { code: 'TIMEOUT' });
    }
    controller.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    sessionSignal.removeEventListener('abort', endSession);
  }
}

export async function tryRefresh(sentCsrf) {
  if (!refreshing) {
    const epoch = generation;
    const marker = sessionMarker();
    refreshing = withSessionLock(async () => {
      try {
        checkSession(epoch, marker);
        const currentCsrf = readCsrf();
        if (sentCsrf !== undefined && currentCsrf && currentCsrf !== sentCsrf) return true;
        const data = await request('/api/auth/refresh', { method: 'POST', body: '{}' }, epoch, false, false, marker);
        checkSession(epoch, marker);
        refreshSerial++;
        if (data?.csrf_token) writeCsrf(data.csrf_token);
        return true;
      } catch (error) {
        if ([401, 403].includes(error.status)) return false;
        throw error;
      }
    }).finally(() => { if (epoch === generation) refreshing = null; });
  }
  return refreshing;
}

export async function api(path, opts = {}) {
  const { signal, requestScope = '', _retry = false, ...init } = opts;
  signal?.throwIfAborted();
  if (_retry || Object.keys(init).length || typeof path !== 'string') {
    if (sessionMutations.has(path)) {
      const epoch = generation;
      const marker = sessionMarker();
      return withSessionLock(async () => {
        checkSession(epoch, marker);
        signal?.throwIfAborted();
        resetSession();
        const result = await request(path, { ...init, signal }, generation, false, false, marker);
        if (result?.csrf_token) writeCsrf(result.csrf_token);
        try { localStorage.setItem(sessionChangeKey, uuid()); } catch { /* Storage is optional. */ }
        return result;
      });
    }
    return request(path, { ...init, signal }, generation, !_retry);
  }
  const epoch = generation;
  const marker = sessionMarker();
  const key = JSON.stringify([marker, requestScope, path, readCsrf()]);
  let shared = pending.get(key);
  if (!shared) {
    const controller = new AbortController();
    shared = { controller, subscribers: 0 };
    shared.result = request(path, { signal: controller.signal }, epoch, true).finally(() => {
      if (pending.get(key) === shared) pending.delete(key);
    });
    if (pending.size < 64) pending.set(key, shared);
  }
  shared.subscribers++;
  try {
    const result = signal ? await untilAborted(signal, () => shared.result) : await shared.result;
    signal?.throwIfAborted();
    checkSession(epoch, marker);
    return result;
  } finally {
    // A cancelled subscriber owns the transport only when it is the last one.
    if (--shared.subscribers === 0 && signal?.aborted) {
      if (pending.get(key) === shared) pending.delete(key);
      shared.controller.abort();
    }
  }
}

export function apiUpload(path, formData, opts = {}) {
  return request(path, { ...opts, method: opts.method || 'POST', body: formData }, generation, true, true);
}

// PostgreSQL amounts are whole đồng. A missing or rounded input cannot be summed safely.
export function wholeVND(value) {
  if (typeof value === 'bigint') return value;
  if (Number.isSafeInteger(value) || (typeof value === 'string' && /^-?[0-9]+$/.test(value.trim()))) return BigInt(value);
  return null;
}
export function sumVND(rows, amount) {
  let total = 0n;
  for (const row of rows) {
    const value = wholeVND(amount(row));
    if (value == null) return null;
    total += value;
  }
  return total;
}

const numberFormat = new Intl.NumberFormat('vi-VN');

export function formatDecimal(value) {
  if (typeof value === 'bigint') return numberFormat.format(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? numberFormat.format(value) : '—';
  }
  const decimal = typeof value === 'string' && /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!decimal) return '—';
  const [, sign, whole, fraction] = decimal;
  return sign + numberFormat.format(BigInt(whole)) + (fraction ? ',' + fraction : '');
}

export function fmtVND(value) {
  const formatted = formatDecimal(value);
  return formatted === '—' ? formatted : formatted + 'đ';
}

export function timeLeft(due) {
  if (!due) return '';
  const diff = new Date(due) - new Date();
  const d = Math.ceil(diff / 86400000);
  if (d < 0) return 'quá hạn ' + Math.abs(d) + ' ngày';
  if (d === 0) return 'hết hạn hôm nay';
  return 'còn ' + d + ' ngày';
}

export function uuid() {
  return (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(16).slice(2));
}
