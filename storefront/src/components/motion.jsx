// components/motion.jsx — THÀNH PHẦN CHUYỂN ĐỘNG CÓ BẢN SẮC (storefront)
//
// Nguyên tắc:
//  - Không thêm thư viện animation (giữ bundle nhỏ, không tăng dependency).
//  - Mọi hiệu ứng tôn trọng `prefers-reduced-motion`: nếu người dùng tắt chuyển
//    động thì render thẳng giá trị cuối, KHÔNG animation.
//  - Không gây layout shift: phần tử giữ nguyên kích thước trong suốt quá trình.
//  - Chỉ dùng IntersectionObserver MỘT LẦN cho mỗi phần tử (không observe lại).
import { useEffect, useRef, useState } from 'react';

const prefersReduced = () => typeof window !== 'undefined'
  && window.matchMedia
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Đếm số khi phần tử vào viewport.
 *
 * Dùng cho số liệu CÓ THẬT (đếm phòng ban, module…). Không dùng để bịa số
 * liệu kinh doanh — caller phải truyền giá trị thật.
 *
 * @param {number} to        Giá trị đích
 * @param {(n:number)=>string} format  Định dạng hiển thị
 * @param {number} duration  Thời lượng (ms). Mặc định 1400 — đủ thấy, không chậm.
 */
export function CountUp({ to = 0, format = (n) => String(Math.round(n)), duration = 1400, className = '' }) {
  const ref = useRef(null);
  const [shown, setShown] = useState(() => (prefersReduced() ? to : 0));
  const [done, setDone] = useState(() => prefersReduced());

  useEffect(() => {
    // Khong can nhanh "reduced motion" o day: useState khoi tao da tra ve gia tri
    // cuoi (done=true) khi nguoi dung chon giam chuyen dong, nen effect khong co
    // viec gi de lam. Truoc day nhanh nay goi setState ngay trong effect (lint
    // react-hooks/set-state-in-effect) va gay them 1 lan render vo ich.
    if (done) return undefined;
    const el = ref.current;
    if (!el) return undefined;

    let raf = 0;
    let started = false;

    const run = () => {
      const start = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - start) / duration);
        // easeOutExpo: vào nhanh, dừng êm — cảm giác "số liệu đang chốt".
        const eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
        setShown(to * eased);
        if (p < 1) raf = requestAnimationFrame(tick);
        else { setShown(to); setDone(true); }
      };
      raf = requestAnimationFrame(tick);
    };

    // Không có IntersectionObserver -> chạy ngay (môi trường test/cũ).
    if (!('IntersectionObserver' in window)) { run(); return () => cancelAnimationFrame(raf); }

    const io = new IntersectionObserver((entries) => {
      if (!started && entries.some((e) => e.isIntersecting)) {
        started = true;
        io.disconnect();
        run();
      }
    }, { threshold: 0.4 });
    io.observe(el);

    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [to, duration, done]);

  return (
    <span ref={ref} className={(className + (done ? ' is-settled' : '')).trim()}>
      {format(done ? to : shown)}
    </span>
  );
}

/**
 * Theo dõi vị trí cuộn để tạo parallax cực nhẹ (chỉ desktop, chỉ trang trí).
 *
 * Vì sao vẫn dùng scroll listener: CSS scroll-driven animation chưa phổ quát.
 * Nhưng chỉ đăng ký 1 listener cho cả trang và cập nhật bằng rAF (không layout
 * thrash), tự tắt khi màn hình < 1024px hoặc người dùng giảm chuyển động.
 */
export function useParallax(strength = 0.06) {
  const ref = useRef(null);
  useEffect(() => {
    if (prefersReduced()) return undefined;
    if (typeof window === 'undefined' || window.innerWidth < 1024) return undefined;
    const el = ref.current;
    if (!el) return undefined;

    let raf = 0;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        // Chỉ dịch khi phần tử còn trong tầm nhìn -> không tốn công vô ích.
        if (r.bottom > -200 && r.top < window.innerHeight + 200) {
          const progress = (r.top - window.innerHeight / 2) * -strength;
          el.style.transform = `translate3d(0, ${progress.toFixed(2)}px, 0)`;
        }
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => { window.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf); };
  }, [strength]);
  return ref;
}

/**
 * Pipeline trực quan cho hero: các node nghiệp vụ nối nhau bằng đường chạy.
 *
 * Đây là "product visualization" — dùng dữ liệu mô tả ĐÚNG luồng nghiệp vụ
 * có trong hệ thống (ORDER_FLOW), không phải hình trang trí tuỳ ý.
 */
export function WorkflowStrip({ steps = [], label }) {
  if (!steps.length) return null;
  return (
    <div className="hero-flow" aria-label={label || 'Luồng nghiệp vụ'}>
      {steps.map((s, i) => (
        <div className="hero-flow-item" key={s.label} style={{ '--i': i }}>
          <span className="hero-flow-node">
            <span className="hero-flow-dot" aria-hidden="true" />
            <b>{s.label}</b>
            {s.hint ? <small>{s.hint}</small> : null}
          </span>
          {i < steps.length - 1 && <span className="hero-flow-link" aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}
