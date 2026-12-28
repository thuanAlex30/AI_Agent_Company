import { useLayoutEffect, useRef } from 'react';

// Measure the two mounted buttons after layout. This stays accurate after a
// resize, a sidebar collapse or a change in the number of unread items.
export function useActiveMarker(value, vertical = false) {
  const container = useRef(null);
  const previous = useRef(null);
  const travel = useRef(null);
  useLayoutEffect(() => {
    const root = container.current;
    const current = root?.querySelector(vertical ? '[aria-current="page"]' : '[aria-selected="true"]');
    const from = previous.current;
    const running = travel.current;
    travel.current = null;
    previous.current = current;
    if (!current) { running?.cancel(); return; }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const box = current.getBoundingClientRect();
    const bounds = root.getBoundingClientRect();
    if (!vertical && (box.left < bounds.left || box.right > bounds.right)) {
      root.scrollBy?.({ left: box.left + box.width / 2 - bounds.left - bounds.width / 2, behavior: reduced ? 'instant' : 'smooth' });
    }
    if (vertical && (box.top < bounds.top || box.bottom > bounds.bottom)) {
      root.scrollBy?.({ top: box.top + box.height / 2 - bounds.top - bounds.height / 2, behavior: reduced ? 'instant' : 'smooth' });
    }
    const elapsed = running?.effect?.getComputedTiming?.().progress;
    const remaining = elapsed == null ? 0 : 1 - elapsed;
    running?.cancel();
    if (reduced || !from?.isConnected || from === current || !box.width) return;
    const old = from.getBoundingClientRect();
    const dx = old.left - box.left + (running?.dx ?? 0) * remaining;
    const dy = old.top - box.top + (running?.dy ?? 0) * remaining;
    if (Math.abs(dy) > Math.min(340, bounds.height) || Math.abs(dx) > bounds.width) return;
    const marker = current.querySelector(vertical ? '.nav-active-rail' : '.tab-marker');
    const scale = vertical ? 1 : old.width / box.width;
    const motion = marker?.animate?.([
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scaleX(' + scale + ')' },
      { transform: 'none' },
    ], { duration: 235, easing: 'cubic-bezier(.2,.8,.2,1)' });
    if (motion) travel.current = { dx, dy, effect: motion.effect, cancel: () => motion.cancel() };
  }, [value, vertical]);
  return container;
}
