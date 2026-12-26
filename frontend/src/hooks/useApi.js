import { useCallback, useEffect, useRef, useState } from 'react';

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

/**
 * Chuẩn hoá trạng thái tải dữ liệu cho mọi tab ERP (U5).
 * - stale-while-revalidate: reload giữ dữ liệu cũ, chỉ `refreshing=true` (không skeleton toàn tab).
 * - chặn race bằng request id: phản hồi cũ bị bỏ qua.
 */
export function useQuery(loader, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const reqIdRef = useRef(0);
  const hasDataRef = useRef(false);
  const aliveRef = useRef(true);
  // `loader` mới nhất cho `reload` ổn định: ghi ref trong effect (không ghi lúc render).
  const loaderRef = useRef(loader);
  useEffect(() => { loaderRef.current = loader; });

  const reload = useCallback(async () => {
    const myId = ++reqIdRef.current;
    const firstLoad = !hasDataRef.current;
    if (firstLoad) setLoading(true); else setRefreshing(true);
    setError(null);
    try {
      const out = await loaderRef.current();
      if (!aliveRef.current || reqIdRef.current !== myId) return;
      hasDataRef.current = true;
      setData(out ?? null);
    } catch (e) {
      if (!aliveRef.current || reqIdRef.current !== myId) return;
      if ([401, 403].includes(e.status)) {
        hasDataRef.current = false;
        setData(null);
      }
      setError(e);
    } finally {
      if (aliveRef.current && reqIdRef.current === myId) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  // `deps` giữ nguyên chữ ký cũ cho các tab: đổi deps -> nạp lại.
  useEffect(() => {
    aliveRef.current = true;
    // Nạp dữ liệu trong effect là mẫu được React khuyến nghị cho dữ liệu ngoài React;
    // `reload` đặt loading/refreshing trước khi await nên rule set-state-in-effect báo.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload();
    return () => { aliveRef.current = false; reqIdRef.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, loading, refreshing, error, reload, setData };
}
