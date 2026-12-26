import {useLayoutEffect, useRef, useState} from 'react';

export default function useStickyCta(active) {
  const target = useRef(null);
  const bar = useRef(null);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    if (!active || !target.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!entry.isIntersecting),
      {rootMargin:'0px 0px 12px 0px'});
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [active]);
  useLayoutEffect(() => {
    const node = bar.current;
    if (!node) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--purchase-height', node.offsetHeight + 'px');
    measure();
    if (!window.ResizeObserver) return () => root.style.removeProperty('--purchase-height');
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {observer.disconnect(); root.style.removeProperty('--purchase-height');};
  }, [visible, active]);
  return {target, bar, visible:active && visible};
}
