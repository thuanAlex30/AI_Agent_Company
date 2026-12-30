import { createContext, useContext, useCallback, useEffect, useRef, useState } from 'react';

/** Thông điệp tiếng Việt theo mã lỗi backend (U5-text): không lộ jargon, giữ mã gốc khi cần. */
export const ERR_VI = {
  VALIDATION: 'Dữ liệu chưa hợp lệ. Vui lòng kiểm tra lại các trường đã nhập.',
  NOT_FOUND: 'Không tìm thấy dữ liệu yêu cầu.',
  FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
  CONFLICT: 'Dữ liệu vừa thay đổi bởi người khác. Vui lòng tải lại rồi thử lại.',
  STOCK_SHORTAGE: 'Không đủ tồn kho cho đơn này.',
  AUTH_EXPIRED: 'Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.',
  AUTH: 'Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.',
  RATE_LIMITED: 'Có quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.',
  INTERNAL: 'Hệ thống gặp lỗi khi xử lý. Vui lòng thử lại sau.',
  UNAUTHORIZED: 'Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.',
};
const hasDiacritics = (s) => /[àáảãạăâđèéẻẽẹêìíỉĩịòóỏõọôơùúủũụưỳýỷỹỵÀÁÂĐÈÉÊÌÍÒÓÔƠÙÚŨƯỲÝ]/.test(String(s || ''));

export function errKind(e) {
  if (!e) return 'unknown';
  if (e.status === 401 || e.code === 'AUTH_EXPIRED') return 'unauthorized';
  if (e.status === 403) return 'forbidden';
  return 'error';
}

export function errText(e) {
  if (!e) return 'Đã xảy ra lỗi. Vui lòng thử lại.';
  const k = errKind(e);
  if (k === 'unauthorized') return ERR_VI.AUTH_EXPIRED;
  if (e.status === 429) return e.retryAfter != null ? `Có quá nhiều yêu cầu. Thử lại sau ${e.retryAfter} giây.` : ERR_VI.RATE_LIMITED;
  if (e.code === 'COMMIT_UNKNOWN' || e.code === 'UNKNOWN_COMMIT') {
    return 'Chưa xác định kết quả giao dịch. Kiểm tra giao dịch cũ trước khi tiếp tục.';
  }
  if (e.code === 'INVALID_RESPONSE') return 'Máy chủ trả về dữ liệu không hợp lệ.';
  if (e.code === 'APPROVAL_REQUIRED') return 'Cần phê duyệt trước khi thực hiện thao tác này.';
  if (e.status === 503) return 'Dịch vụ tạm thời không khả dụng. Kiểm tra trạng thái giao dịch trước khi thử lại.';
  if (e.status >= 500) return ERR_VI.INTERNAL;
  const mapped = e.code && ERR_VI[e.code];
  if (mapped && !hasDiacritics(e.message)) return mapped;
  if (k === 'forbidden') return ERR_VI.FORBIDDEN;
  return e.message || 'Không tải được dữ liệu.';
}

/** Dùng cho toast ở các tab: luôn ra câu tiếng Việt thân thiện. */
export function friendlyErr(e) { return errText(e); }

// A failed section may keep its own previous value only for transient
// failures. An authorization failure always removes that section.
export async function readSections(requests, previous, events, sources = {}, source) {
  const keys = Object.keys(requests);
  const skipped = new Set();
  const synced = { ...previous?.synced };
  const results = await Promise.allSettled(keys.map(key => {
    const request = requests[key];
    if (typeof request !== 'function') return request;
    const affected = source ? key === source
      : !events || !sources[key] || [...events].some(type => sources[key].includes(type.split('.')[0]));
    if (previous && !affected) {
      skipped.add(key);
      return previous[key];
    }
    return Promise.resolve().then(request);
  }));
  const values = {};
  const errors = [];
  const retained = [];
  results.forEach((r, i) => {
    const key = keys[i];
    if (skipped.has(key)) {
      values[key] = previous[key];
      errors.push(previous.errors?.[i] ?? null);
      if (previous.retained?.includes(key)) retained.push(key);
      return;
    }
    if (r.status === 'fulfilled') {
      values[key] = r.value;
      synced[key] = Date.now();
    }
    else {
      const e = r.reason;
      if (e?.status === 401 || e?.code === 'AUTH_EXPIRED') throw e;
      if (previous?.[key] != null && (!e?.status || e.status >= 500 || e.status === 429)) {
        values[key] = previous[key];
        retained.push(key);
      } else delete synced[key];
    }
    errors.push(r.reason || null);
  });
  return { ...values, errors, retained, synced };
}

function retryDelay(errors, failures, pollMs) {
  const header = Math.max(0, ...errors.map(e => Number(e?.retryAfter) || 0)) * 1000;
  const backoff = Math.min(300000, (pollMs || 1500) * 2 ** Math.min(failures, 5));
  return Math.max(header, backoff);
}

export const RefreshContext = createContext(0);

// The active workspace owns the refresh revision. A new dataset, unlike a
// refresh, must never borrow the previous record's result.
export function useQuery(loader, deps = [], { pollMs = 0, topics } = {}) {
  const revision = useContext(RefreshContext);
  const empty = { data: null, loading: true, refreshing: false, error: null, lastUpdated: null, lastAttempt: null };
  const [stored, setSnapshot] = useState(empty);
  // An effect starts the next request after render. Do not expose the previous
  // customer's data, date range or page even for that intermediate render.
  const snapshot = stored.keys && (deps.length !== stored.keys.length || deps.some((v, i) => !Object.is(v, stored.keys[i])))
    ? empty : stored;
  const loaderRef = useRef(loader);
  const run = useRef(null);
  const version = useRef(revision);
  useEffect(() => { loaderRef.current = loader; });
  const reload = useCallback(source => run.current?.('manual', typeof source === 'string' ? source : null), []);
  const setData = useCallback(value => setSnapshot(old => ({ ...old, data: typeof value === 'function' ? value(old.data) : value })), []);

  useEffect(() => {
    let active = true, current, timer, previous, failures = 0, next = 0, updated = null, queued = false, denied = false;
    let pendingEvents = new Set(), runningEvents, runningInvalidation = false, rateLimitUntil = 0;
    const visible = () => !document.hidden && navigator.onLine !== false;
    function schedule() {
      clearTimeout(timer);
      if (!active || current || !visible() || denied || (!pollMs && !queued)) return;
      timer = setTimeout(() => refresh('background'), Math.max(0, next - Date.now()));
    }
    function wake() {
      if (!visible()) clearTimeout(timer);
      else schedule();
    }
    async function refresh(reason, source) {
      if (!active) return;
      if (Date.now() < rateLimitUntil || (reason === 'background' && (denied || !visible() || current || Date.now() < next))) {
        if (!denied) queued = true;
        if (reason !== 'background' && !source) pendingEvents = null;
        schedule();
        return;
      }
      clearTimeout(timer);
      if (source && current) {
        // A scoped reload cannot satisfy invalidations already taken by the
        // request it supersedes. Replay their union after the reload.
        queued = true;
        if (runningEvents === null) pendingEvents = null;
        else for (const event of runningEvents) pendingEvents?.add(event);
      }
      current?.abort();
      const controller = new AbortController();
      current = controller;
      const events = reason === 'background' && pendingEvents?.size ? pendingEvents : null;
      runningEvents = source ? new Set() : events;
      const retryInvalidation = !source && (queued || runningInvalidation);
      runningInvalidation = retryInvalidation;
      if (!source) {
        queued = false;
        pendingEvents = new Set();
      }
      const lastAttempt = Date.now();
      setSnapshot(old => ({
        ...old, keys: deps, lastAttempt, lastUpdated: updated, loading: previous === undefined, refreshing: previous !== undefined,
        data: previous === undefined ? null : old.data, error: previous === undefined ? null : old.error,
      }));
      try {
        const data = await loaderRef.current({ signal: controller.signal, previous, events, source });
        if (!active || controller.signal.aborted) return;
        previous = data;
        const sectionErrors = Object.values(data?.errors ?? {});
        const errors = sectionErrors.filter(Boolean);
        const transient = errors.filter(e => !e.status || e.status === 429 || e.status >= 500);
        if (!data?.retained?.length && (errors.length === 0 || Number(data?.loadedAt) >= lastAttempt
          || Object.values(data?.synced ?? {}).some(stamp => stamp >= lastAttempt))) {
          updated = data?.loadedAt ? Number(data.loadedAt) : Date.now();
        }
        denied = errors.length > 0 && Array.isArray(data.errors) && sectionErrors.every(e => e?.status === 403);
        failures = transient.length ? failures + 1 : 0;
        next = Date.now() + (failures ? retryDelay(transient, failures, pollMs) : pollMs);
        rateLimitUntil = Date.now() + 1000 * Math.max(0, ...errors.map(e => Number(e.retryAfter) || 0));
        if (failures) {
          pendingEvents = null;
          queued ||= retryInvalidation;
        }
        setSnapshot({ keys: deps, data: data ?? null, loading: false, refreshing: false, lastUpdated: updated, lastAttempt, error: null });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        denied = [401, 403].includes(error.status) || error.code === 'AUTH_EXPIRED';
        if (denied) { updated = null; previous = undefined; }
        failures++;
        pendingEvents = null;
        if (!error.status || error.status === 429 || error.status >= 500) queued ||= retryInvalidation;
        next = Date.now() + retryDelay([error], failures, pollMs);
        rateLimitUntil = Date.now() + 1000 * (Number(error.retryAfter) || 0);
        setSnapshot(old => ({ ...old, data: denied ? null : old.data, lastUpdated: updated, loading: false, refreshing: false, error }));
      } finally {
        if (current === controller && active) {
          current = null;
          runningInvalidation = false;
          if (queued && !failures) next = 0;
          schedule();
        }
      }
    }
    run.current = (reason, events) => {
      if (reason === 'invalidate') {
        queued = true;
        if (!events) pendingEvents = null;
        else for (const event of events) pendingEvents?.add(event);
        if (!failures) next = 0;
        return refresh('background');
      }
      return refresh(reason, events);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    refresh('initial');
    return () => {
      active = false;
      run.current = null;
      clearTimeout(timer);
      current?.abort();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
    };
    // Dataset dependencies are explicitly supplied by the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollMs, ...deps]);
  useEffect(() => {
    if (version.current === revision) return;
    version.current = revision;
    if (revision?.background && revision.events && topics &&
        ![...revision.events].some(event => topics.includes(event.split('.')[0]))) return;
    run.current?.(revision?.background ? 'invalidate' : 'manual', revision?.events);
  }, [revision, topics]);
  return { ...snapshot, stale: !!snapshot.lastUpdated && (!!snapshot.error || !!snapshot.data?.retained?.length), reload, setData };
}
