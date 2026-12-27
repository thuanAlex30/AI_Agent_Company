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
  if (e.status >= 500) return ERR_VI.INTERNAL;
  if (e.code === 'INVALID_RESPONSE') return 'Máy chủ trả về dữ liệu không hợp lệ.';
  const mapped = e.code && ERR_VI[e.code];
  if (mapped && !hasDiacritics(e.message)) return mapped;
  if (k === 'forbidden') return ERR_VI.FORBIDDEN;
  return e.message || 'Không tải được dữ liệu.';
}

/** Dùng cho toast ở các tab: luôn ra câu tiếng Việt thân thiện. */
export function friendlyErr(e) { return errText(e); }

// A failed section may keep its own previous value only for transient
// failures. An authorization failure always removes that section.
export async function readSections(requests, previous) {
  const keys = Object.keys(requests);
  const results = await Promise.allSettled(Object.values(requests));
  const values = {};
  const errors = [];
  const retained = [];
  results.forEach((r, i) => {
    const key = keys[i];
    if (r.status === 'fulfilled') values[key] = r.value;
    else {
      const e = r.reason;
      if (e.status === 401 || e.code === 'AUTH_EXPIRED') throw e;
      if (previous?.[key] != null && (!e.status || e.status >= 500 || e.status === 429)) {
        values[key] = previous[key];
        retained.push(key);
      }
    }
    errors.push(r.reason || null);
  });
  return { ...values, errors, retained };
}

export const RefreshContext = createContext(0);

// The active workspace owns the refresh revision. A new dataset, unlike a
// refresh, must never borrow the previous record's result.
export function useQuery(loader, deps = [], { pollMs = 0 } = {}) {
  const revision = useContext(RefreshContext);
  const [snapshot, setSnapshot] = useState({ data: null, loading: true, refreshing: false, error: null, lastUpdated: null, lastAttempt: null });
  const loaderRef = useRef(loader);
  const run = useRef(null);
  const version = useRef(revision);
  useEffect(() => { loaderRef.current = loader; });
  const reload = useCallback(() => run.current?.('manual'), []);
  const setData = useCallback(value => setSnapshot(old => ({ ...old, data: typeof value === 'function' ? value(old.data) : value })), []);

  useEffect(() => {
    let active = true, current, timer, previous, failures = 0, next = 0, updated = null, queued = false, denied = false;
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
    async function refresh(reason) {
      if (!active) return;
      if (reason === 'background' && (denied || !visible() || current || Date.now() < next)) {
        if (!denied) queued = true;
        schedule();
        return;
      }
      clearTimeout(timer);
      current?.abort();
      const controller = new AbortController();
      current = controller;
      queued = false;
      const lastAttempt = Date.now();
      setSnapshot(old => ({
        ...old, lastAttempt, lastUpdated: updated, loading: !updated, refreshing: !!updated,
        data: updated ? old.data : null, error: updated ? old.error : null,
      }));
      try {
        const data = await loaderRef.current({ signal: controller.signal, previous });
        if (!active || controller.signal.aborted) return;
        previous = data;
        if (!data?.retained?.length || !updated) updated = Date.now();
        denied = false;
        failures = 0;
        next = 0;
        setSnapshot({ data: data ?? null, loading: false, refreshing: false, lastUpdated: updated, lastAttempt, error: null });
      } catch (error) {
        if (!active || controller.signal.aborted) return;
        denied = [401, 403].includes(error.status) || error.code === 'AUTH_EXPIRED';
        if (denied) { updated = null; previous = undefined; }
        failures++;
        next = Date.now() + Math.max(Number(error.retryAfter || 0) * 1000, Math.min(300000, (pollMs || 1500) * 2 ** Math.min(failures, 5)));
        setSnapshot(old => ({ ...old, data: denied ? null : old.data, lastUpdated: updated, loading: false, refreshing: false, error }));
      } finally {
        if (current === controller && active) {
          current = null;
          if (!queued && !failures) next = updated + pollMs;
          schedule();
        }
      }
    }
    run.current = reason => {
      if (reason === 'invalidate') {
        if (!failures) next = 0;
        return refresh('background');
      }
      return refresh(reason);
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
    run.current?.(revision?.background ? 'invalidate' : 'manual');
  }, [revision]);
  return { ...snapshot, stale: !!snapshot.lastUpdated && (!!snapshot.error || !!snapshot.data?.retained?.length), reload, setData };
}
