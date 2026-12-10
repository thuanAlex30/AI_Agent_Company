import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Moi test bat dau tu DOM sach.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom khong co matchMedia / scrollTo / CustomEvent dispatch len window
// theo cach Chrome lam -> bo sung toi thieu de component render duoc.
if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    window.matchMedia = (q) => ({
      matches: false,
      media: q,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false; },
    });
  }
  if (!window.scrollTo) window.scrollTo = () => {};
}
