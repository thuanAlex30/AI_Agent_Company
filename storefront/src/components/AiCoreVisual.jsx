// components/AiCoreVisual.jsx — BỌC scene Three.js "AI Core" cho React.
//
// Trách nhiệm của component này (và lý do nó tồn tại thay vì gọi Three trực tiếp):
//  1. LAZY-LOAD thư viện: chỉ import('three') khi phần tử sắp vào viewport.
//     -> Người dùng không cuộn tới đây thì KHÔNG tải ~150KB Three.js.
//  2. FALLBACK 2D: khi WebGL không có / tải lỗi / giảm chuyển động, hiển thị
//     visual CSS tĩnh (không trống trơn, không layout shift).
//  3. QUẢN LÝ VÒNG ĐỜI: tạo/dispose scene theo mount/unmount (đổi route).
//  4. UỐN THEO THIẾT BỊ: quality 'low' trên mobile / máy yếu.
import { useEffect, useRef, useState } from 'react';

const prefersReduced = () => typeof window !== 'undefined'
  && window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Máy yếu / mobile: giảm số node, bỏ antialias, bỏ bụi nền. */
function pickQuality() {
  if (typeof window === 'undefined') return 'low';
  const smallScreen = window.innerWidth < 820;
  const lowCores = (navigator.hardwareConcurrency || 8) <= 4;
  // deviceMemory không có trên Safari -> chỉ dùng khi có.
  const lowMem = typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 4;
  return (smallScreen || lowCores || lowMem) ? 'low' : 'high';
}

/**
 * @param {{ className?: string, label?: string, height?: string }} props
 */
export default function AiCoreVisual({ className = '', label = 'Mô hình 3D: lõi AI kết nối 12 khối nghiệp vụ', height }) {
  const hostRef = useRef(null);
  const [status, setStatus] = useState('idle'); // idle | loading | ready | fallback

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    if (navigator.connection?.saveData || (navigator.deviceMemory && navigator.deviceMemory <= 2)) {
      setStatus('fallback'); return;
    }

    let cleanup = null;
    let cancelled = false;
    let io = null;

    const boot = async () => {
      if (cancelled) return;
      setStatus('loading');
      try {
        // Lazy import: Three.js chỉ vào bundle của chunk này, không phải bundle đầu.
        const { createAiCoreScene } = await import('../three/aiCore.js');
        if (cancelled || !hostRef.current) return;
        const result = createAiCoreScene(hostRef.current, {
          reducedMotion: prefersReduced(),
          quality: pickQuality(),
        });
        if (!result.isWebGLAvailable) { setStatus('fallback'); return; }
        cleanup = result.dispose;
        setStatus('ready');
      } catch {
        // Bất kỳ lỗi nào (WebGL, import, GPU) -> fallback CSS. Không crash hero.
        if (!cancelled) setStatus('fallback');
      }
    };

    // Chỉ tải khi sắp vào viewport (rootMargin 200px: tải sớm để không thấy trống).
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          io = null;
          boot();
        }
      }, { rootMargin: '200px' });
      io.observe(host);
    } else {
      boot();
    }

    return () => {
      cancelled = true;
      if (io) io.disconnect();
      if (cleanup) cleanup();
    };
  }, []);

  return (
    <div
      className={'ai-core-visual ' + className + (status === 'ready' ? ' is-ready' : '')}
      style={height ? { height } : undefined}
    >
      {/* Host cho canvas Three.js — luôn tồn tại để kích thước ổn định */}
      <div ref={hostRef} className="ai-core-canvas-host" aria-hidden="true" />

      {/* Fallback 2D: hiển thị khi chưa ready hoặc WebGL không dùng được.
          Dùng CSS thuần (conic/radial gradient) -> 0 request, 0 layout shift. */}
      <div className={'ai-core-fallback' + (status === 'ready' ? ' is-hidden' : '')} aria-hidden="true">
        <span className="acf-ring acf-ring-1" />
        <span className="acf-ring acf-ring-2" />
        <span className="acf-ring acf-ring-3" />
        <span className="acf-core" />
        <span className="acf-orbit">
          {Array.from({ length: 12 }).map((_, i) => (
            <i key={i} style={{ '--a': (i * 30) + 'deg' }} />
          ))}
        </span>
      </div>

      {/* Mô tả cho screen reader: canvas là trang trí, nội dung ý nghĩa ở đây. */}
      <span className="sr-only">{label}</span>
    </div>
  );
}
