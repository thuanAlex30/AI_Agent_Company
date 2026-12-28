// components/DeptConstellation.jsx — ERP · TRỰC QUAN HOÁ 3D CÓ CHỌN LỌC
//
// Đặt ở đâu và vì sao:
//   Chỉ dùng trong Tổng quan điều hành (CeoTab), nơi người dùng đang so sánh
//   nhiều phòng ban cùng lúc. KHÔNG dùng ở form/table/CRUD — những nơi cần tốc
//   độ và độ chính xác thao tác.
//
// Vì sao đây là biểu đồ chứ không phải trang trí:
//   • Kích thước node  = số việc đang mở của phòng ban (nếu có chỉ số đếm được).
//   • Độ sáng node     = phòng ban trong phạm vi quyền (sáng) / ngoài phạm vi (mờ).
//   • Vành hoạt động   = có dữ liệu thật đang chạy.
//   Legend bên dưới in ra SỐ LIỆU THẬT kèm nhãn, nên người dùng đọc được giá trị
//   chính xác; 3D chỉ giúp thấy tương quan tức thì.
//
// An toàn:
//   Component này KHÔNG quyết định phạm vi. Nó nhận đúng danh sách server trả về
//   (đã lọc theo RBAC) và chỉ đánh dấu mờ những phòng ban backend đặt cờ hidden.
//
// Truy cập:
//   Scene 3D là trang trí (aria-hidden). Toàn bộ thông tin nằm trong danh sách
//   ngữ nghĩa bên dưới, đọc được bằng screen reader và không cần WebGL.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { formatDecimal } from '../api.js';

const prefersReduced = () => typeof window !== 'undefined'
  && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Kiểm tra WebGL TRƯỚC khi import Three.js.
 * Vì sao: môi trường test (jsdom) hoặc trình duyệt tắt WebGL sẽ không có context.
 * Kiểm tra trước giúp ta không tải thư viện 3D vô ích và không làm hỏng test.
 * Hàm tự giải phóng context test để không chiếm slot của trình duyệt.
 */
function hasWebGL() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return false;
    const lose = gl.getExtension && gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   items: Array<{ key: string, label: string, value: number, unit?: string, hidden?: boolean }>,
 *   height?: number,
 *   title?: string,
 * }} props
 */
export default function DeptConstellation({ items, height = 300, title }) {
  const hostRef = useRef(null);
  const apiRef = useRef(null);
  const [status, setStatus] = useState('idle'); // idle | loading | ready | fallback | empty

  const safeItems = useMemo(() => (Array.isArray(items) ? items : []), [items]);

  // Dựng scene khi mount. Baodata thay đổi thì chỉ gọi setData, KHÔNG dựng lại
  // scene -> tránh cấp phát GPU lặp lại mỗi lần refetch API.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let cancelled = false;

    const boot = async () => {
      // Chặn sớm: không có WebGL thì không tải thư viện 3D (~150KB). Fallback
      // CSS hiển thị đúng thông tin nên trải nghiệm không bị mất gì.
      if (!hasWebGL()) { if (!cancelled) setStatus('fallback'); return; }
      setStatus('loading');
      try {
        const { createDeptGraph } = await import('../three/deptGraph.js');
        if (cancelled || !hostRef.current) return;
        const api = createDeptGraph(hostRef.current, {
          reducedMotion: prefersReduced(),
          lowQuality: window.innerWidth < 900 || (navigator.hardwareConcurrency || 8) <= 4,
        });
        if (!api.isWebGLAvailable) { setStatus('fallback'); return; }
        apiRef.current = api;
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('fallback');
      }
    };

    // Widget nằm trong dashboard, thường ở nửa dưới trang: chờ tới gần viewport.
    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver((es) => {
        if (es.some((e) => e.isIntersecting)) { io.disconnect(); boot(); }
      }, { rootMargin: '180px' });
      io.observe(host);
      return () => { cancelled = true; io.disconnect(); if (apiRef.current) { apiRef.current.dispose(); apiRef.current = null; } };
    }
    boot();
    return () => { cancelled = true; if (apiRef.current) { apiRef.current.dispose(); apiRef.current = null; } };
  }, []);

  // Đẩy dữ liệu vào scene mỗi khi API trả về bản mới.
  useEffect(() => {
    if (apiRef.current && safeItems.length > 0) {
      apiRef.current.setData(safeItems);
    }
  }, [safeItems, status]);

  if (safeItems.length === 0) return null;

  return (
    <div className={'dept-const' + (status === 'ready' ? ' is-ready' : '')}>
      {title ? <div className="dept-const-title">{title}</div> : null}

      <div className="dept-const-stage" style={{ height }}>
        <div ref={hostRef} className="dept-const-canvas" aria-hidden="true" />

        {/* Fallback 2D: thanh tỉ lệ thuần CSS — cùng thông tin, không cần WebGL. */}
        <div className={'dept-const-fb' + (status === 'ready' ? ' is-hidden' : '')} aria-hidden="true">
          {safeItems.slice(0, 12).map((it) => {
            const pct = Math.max(6, Math.min(100, Math.round((Number(it.value) || 0) / Math.max(1, ...safeItems.map((x) => Number(x.value) || 0)) * 100)));
            return (
              <span key={it.key} className={'dept-const-fb-bar' + (it.hidden ? ' is-locked' : '')}>
                <i style={{ height: pct + '%' }} />
              </span>
            );
          })}
        </div>

        {status === 'fallback' && (
          <span className="dept-const-note"><Icon name="info" size={12} /> Trình duyệt không hỗ trợ WebGL — hiển thị dạng thanh.</span>
        )}
      </div>

      {/* Legend: nguồn dữ liệu thật, đọc được không cần 3D. */}
      <ul className="dept-const-legend">
        {safeItems.map((it) => (
          <li key={it.key} className={it.hidden ? 'is-locked' : ''}>
            <span className="dcl-dot" aria-hidden="true" />
            <span className="dcl-name">{it.label}</span>
            <b className="dcl-val num">
              {it.hidden ? 'Trong phạm vi khác' : (it.value != null ? formatDecimal(it.value) + (it.unit ? ' ' + it.unit : '') : '—')}
            </b>
            {it.hidden ? <Icon name="lock" size={11} /> : null}
          </li>
        ))}
      </ul>
      <p className="dept-const-foot">
        Kích thước điểm thể hiện khối lượng đang mở của từng phòng ban; điểm mờ là phòng ban ngoài phạm vi quyền của bạn.
      </p>
    </div>
  );
}
