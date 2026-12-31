import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import CartDrawer from './CartDrawer.jsx';
import CafeHeader, { CafeFooter, CafeMobileNav } from './CafeHeader.jsx';
import usePagePosition from '../hooks/usePagePosition.js';

const DISCOVERY_PATHS = ['/', '/san-pham', '/tim-kiem', '/khuyen-mai'];

export default function Layout({ children }) {
  usePagePosition();
  const [cartLocation, setCartLocation] = useState(null);
  const { key, pathname } = useLocation();
  const path = pathname.replace(/\/+$/, '') || '/';
  const openCart = () => setCartLocation(key);

  if (cartLocation !== null && cartLocation !== key) setCartLocation(null);

  return (
    <div className="commerce-shell">
      <a className="skip-link" href="#main">Bỏ qua tới nội dung</a>
      <CafeHeader onOpenCart={openCart} />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      <CartDrawer open={cartLocation === key} onClose={() => setCartLocation(null)} />
      <CafeFooter />
      {DISCOVERY_PATHS.includes(path) && <CafeMobileNav onOpenCart={openCart} />}
    </div>
  );
}
