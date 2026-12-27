import {useLayoutEffect, useRef} from 'react';
import {useLocation, useNavigationType} from 'react-router-dom';

export default function usePagePosition() {
  const loc = useLocation();
  const action = useNavigationType();
  const previous = useRef(null);
  const positions = useRef(new Map());
  useLayoutEffect(() => {
    const original = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const nav = document.querySelector('.mobile-nav');
    let lastWidth = window.innerWidth;
    let restingHeight = Math.max(window.innerHeight, viewport?.height || 0);
    const measure = () => {
      root.style.setProperty('--nav-h', (nav?.offsetHeight || 0) + 'px');
      const visibleHeight = viewport?.height || window.innerHeight;
      root.style.setProperty('--visual-h', visibleHeight + 'px');
      root.style.setProperty('--visual-top', (viewport?.offsetTop || 0) + 'px');
      const editing = document.activeElement?.matches('input, textarea, [contenteditable="true"]');
      // With interactive-widget=resizes-content, innerHeight may shrink as well.
      // Remember the resting height while editing; reset on orientation/width change.
      if (!editing || Math.abs(window.innerWidth - lastWidth) > 80) {
        restingHeight = Math.max(window.innerHeight, visibleHeight);
      } else {
        restingHeight = Math.max(restingHeight, window.innerHeight, visibleHeight);
      }
      lastWidth = window.innerWidth;
      const coarse = window.matchMedia?.('(pointer: coarse)').matches;
      root.toggleAttribute('data-keyboard', Boolean(editing && coarse && (viewport?.scale ?? 1) === 1 && restingHeight - visibleHeight > Math.max(120, restingHeight * .18)));
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (nav) observer?.observe(nav);
    measure();
    window.addEventListener('resize', measure);
    document.addEventListener('focusin', measure);
    document.addEventListener('focusout', measure);
    viewport?.addEventListener('resize',measure);
    viewport?.addEventListener('scroll',measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      document.removeEventListener('focusin', measure);
      document.removeEventListener('focusout', measure);
      viewport?.removeEventListener('resize',measure);
      viewport?.removeEventListener('scroll',measure);
      history.scrollRestoration = original;
    };
  }, [loc.pathname]);
  useLayoutEffect(() => {
    const saved = positions.current;
    const pathChanged = previous.current !== loc.pathname;
    previous.current = loc.pathname;
    const y = action === 'POP' ? saved.get(loc.key) : undefined;
    const anchor = loc.hash.slice(1);
    const main = document.getElementById('main');
    if (pathChanged) main?.focus({preventScroll:true});
    let observer;
    function restore() {
      if (y !== undefined) {
        window.scrollTo({top:y,behavior:'instant'});
        return Math.abs(scrollY-y) < 2;
      }
      if (anchor) {
        const element = document.getElementById(anchor);
        element?.scrollIntoView({block:'start'});
        return Boolean(element);
      }
      if (pathChanged) window.scrollTo({top:0,behavior:'instant'});
      return true;
    }
    const stop = () => observer?.disconnect();
    if (!restore() && main && typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => { if (restore()) stop(); });
      observer.observe(main);
    }
    const timeout = setTimeout(stop,4000);
    const save = () => saved.set(loc.key, scrollY);
    if (saved.size > 100) saved.delete(saved.keys().next().value);
    save();
    window.addEventListener('scroll',save,{passive:true});
    window.addEventListener('wheel',stop,{passive:true});
    window.addEventListener('touchstart',stop,{passive:true});
    return () => {
      stop(); clearTimeout(timeout);
      window.removeEventListener('scroll',save);
      window.removeEventListener('wheel',stop);
      window.removeEventListener('touchstart',stop);
    };
  }, [loc,action]);
}
