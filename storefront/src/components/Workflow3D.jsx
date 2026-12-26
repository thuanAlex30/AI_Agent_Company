// components/Workflow3D.jsx — WORKFLOW 3D TƯƠNG TÁC cho storefront.
//
// Cách tiếp cận (quan trọng):
//   Điều khiển 3D bằng DOM, không dùng raycasting.
//   Lý do: mỗi giai đoạn có button thật -> truy cập được bằng Tab/bàn phím,
//   screen reader đọc được, hit area lớn và chính xác trên mobile. 3D chỉ phản
//   ánh trạng thái. Đây là cách đúng để "3D có ích" chứ không phải đồ chơi.
//
//   Hover/focus/click vào một giai đoạn -> gate 3D tương ứng sáng lên và luồng
//   hạt tăng tốc qua gate đó.
import { useEffect, useRef, useState, useCallback } from 'react';
import Icon from './ui/Icon.jsx';

const STAGES = [
  { id: 'input', n: '01', icon: 'user', t: 'Input', d: 'Câu hỏi, đơn hàng hoặc ticket đi vào hệ thống từ web công khai hay ERP nội bộ.' },
  { id: 'process', n: '02', icon: 'sparkle', t: 'Processing', d: 'Rule engine chuẩn hóa tiếng Việt, khớp từ có dấu trước khi tra cứu.' },
  { id: 'analysis', n: '03', icon: 'search', t: 'AI Analysis', d: 'RAG trích top-3 đoạn tài liệu kèm nguồn; skill phòng ban đọc KPI tổng hợp.' },
  { id: 'decision', n: '04', icon: 'shield', t: 'Decision', d: 'Kiểm soát phạm vi: số ngoài ngữ cảnh bị che và gắn cờ [CẦN-DUYỆT].' },
  { id: 'action', n: '05', icon: 'workflow', t: 'Action', d: 'Hệ thống kiểm tra quy trình bán hàng hoặc xử lý sự cố trước khi thực hiện.' },
  { id: 'result', n: '06', icon: 'check', t: 'Result', d: 'Kết quả kèm nguồn, mọi thay đổi ghi audit append-only trong cùng transaction.' },
];

const prefersReduced = () => typeof window !== 'undefined'
  && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function Workflow3D() {
  const hostRef = useRef(null);
  const apiRef = useRef(null);
  const [status, setStatus] = useState('idle');
  const [active, setActive] = useState(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    if (navigator.connection?.saveData || (navigator.deviceMemory && navigator.deviceMemory <= 2)) {
      setStatus('fallback'); return;
    }
    let cancelled = false;
    let io = null;

    const boot = async () => {
      if (cancelled) return;
      setStatus('loading');
      try {
        const { createWorkflowScene } = await import('../three/workflow3d.js');
        if (cancelled || !hostRef.current) return;
        const small = window.innerWidth < 820 || (navigator.hardwareConcurrency || 8) <= 4;
        const api = createWorkflowScene(hostRef.current, {
          reducedMotion: prefersReduced(),
          quality: small ? 'low' : 'high',
          stageCount: STAGES.length,
        });
        if (!api.isWebGLAvailable) { setStatus('fallback'); return; }
        apiRef.current = api;
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('fallback');
      }
    };

    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((es) => {
        if (es.some((e) => e.isIntersecting)) { io.disconnect(); io = null; boot(); }
      }, { rootMargin: '240px' });
      io.observe(host);
    } else boot();

    return () => {
      cancelled = true;
      if (io) io.disconnect();
      if (apiRef.current) { apiRef.current.dispose(); apiRef.current = null; }
    };
  }, []);

  // Đồng bộ trạng thái DOM -> 3D.
  useEffect(() => {
    if (apiRef.current) apiRef.current.setActiveStage(active);
  }, [active, status]);

  const activate = useCallback((i) => setActive(i), []);
  const clear = useCallback(() => setActive(null), []);

  const detail = active === null ? null : STAGES[active];

  return (
    <div className={'wf3d' + (status === 'ready' ? ' is-ready' : '')}>
      {/* ---- Sân khấu 3D ---- */}
      <div className="wf3d-stage">
        <div ref={hostRef} className="wf3d-canvas" aria-hidden="true" />
        {/* Fallback 2D: pipeline ngang thuần CSS khi WebGL không có. */}
        <div className={'wf3d-fallback' + (status === 'ready' ? ' is-hidden' : '')} aria-hidden="true">
          <div className="wf3d-fb-line" />
          {STAGES.map((s, i) => (
            <span
              key={s.id}
              className="wf3d-fb-gate"
              style={{ '--i': i, '--n': STAGES.length }}
            />
          ))}
        </div>

        {/* Bảng chọn giai đoạn — đây là control THẬT, 3D chỉ phản ánh. */}
        <ol className="wf3d-steps" aria-label="Sáu giai đoạn xử lý của BizOps AI">
          {STAGES.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className={'wf3d-step' + (active === i ? ' is-active' : '')}
                onMouseEnter={() => activate(i)}
                onMouseLeave={clear}
                onFocus={() => activate(i)}
                onBlur={clear}
                onClick={() => activate(active === i ? null : i)}
                aria-pressed={active === i}
                aria-describedby={active === i ? 'wf3d-detail' : undefined}
              >
                <span className="wf3d-step-ico"><Icon name={s.icon} size={15} /></span>
                <span className="wf3d-step-body">
                  <b>{s.t}</b>
                  <small>{s.n}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>

      {/* ---- Mô tả giai đoạn đang chọn ---- */}
      <div className="wf3d-detail" id="wf3d-detail" aria-live="polite">
        {detail ? (
          <>
            <span className="wf3d-detail-n">{detail.n}</span>
            <div>
              <b>{detail.t}</b>
              <p>{detail.d}</p>
            </div>
          </>
        ) : (
          <p className="wf3d-hint">Chọn một giai đoạn để xem dữ liệu đi qua hệ thống như thế nào.</p>
        )}
      </div>
    </div>
  );
}
