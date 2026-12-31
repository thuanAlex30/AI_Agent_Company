import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

const SITE = 'BizOps Café';
const PUBLIC = new Set(['/', '/san-pham', '/khuyen-mai', '/dich-vu', '/ho-tro']);
const DEFAULT_DESCRIPTION = 'Xem thực đơn cà phê, trà, bánh và các gói teabreak của BizOps Café.';

function setMeta(attr, key, content) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

export default function usePageMeta(title, description = '', options = {}) {
  const {pathname} = useLocation();
  const noIndex = options.noIndex;
  useEffect(() => {
    const path = pathname.replace(/\/+$/, '') || '/';
    const index = !noIndex && (PUBLIC.has(path) || /^\/san-pham\/[^/]+$/.test(path));
    const full = !title || title === SITE ? SITE : title.startsWith(`${SITE} — `) ? title : `${title} — ${SITE}`;
    const summary = description || DEFAULT_DESCRIPTION;
    document.title = full;
    setMeta('name', 'description', summary);
    setMeta('name', 'robots', index ? 'index,follow' : 'noindex,follow');
    setMeta('property', 'og:title', full);
    setMeta('property', 'og:description', summary);
    setMeta('property', 'og:type', 'website');

    let canonical = document.head.querySelector('link[rel="canonical"]');
    if (!index) {
      canonical?.remove();
      document.head.querySelector('meta[property="og:url"]')?.remove();
      return;
    }
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
    canonical.href = window.location.origin + path;
    setMeta('property', 'og:url', canonical.href);
  }, [pathname, title, description, noIndex]);
}
