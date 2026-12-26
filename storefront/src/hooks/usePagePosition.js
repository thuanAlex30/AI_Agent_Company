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
    const measure = () => {
      root.style.setProperty('--nav-h', (nav?.offsetHeight || 0) + 'px');
      if (!viewport) return;
      root.style.setProperty('--visual-h', viewport.height + 'px');
      root.style.setProperty('--visual-top', viewport.offsetTop + 'px');
      root.toggleAttribute('data-keyboard',viewport.height < innerHeight * .8 && viewport.scale === 1);
    };
    const observer = new ResizeObserver(measure);
    if (nav) observer.observe(nav);
    measure();
    viewport?.addEventListener('resize',measure);
    viewport?.addEventListener('scroll',measure);
    return () => {
      observer.disconnect();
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
    if (!restore() && main) {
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
