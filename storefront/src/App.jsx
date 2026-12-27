// App.jsx — Shell + routing.
//
// B2 chia ma theo route (React.lazy + Suspense) — JS ban dau giam, cac trang tai ve sau
import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import { bootAuth } from './store/auth.js';
import Layout, {isCommercePath} from './components/Layout.jsx';
import RequireAuth from './components/RequireAuth.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import { ToastProvider, useToast } from './components/ui/Toast.jsx';
import { SkeletonCard, Skeleton } from './components/ui/Skeleton.jsx';
import { OfflineBanner } from './components/ui/States.jsx';
import usePageMeta from './hooks/usePageMeta.js';
const Landing = lazy(() => import('./pages/Landing.jsx'));

const DemoFb = lazy(() => import('./pages/DemoFb.jsx'));
const NenTang = lazy(() => import('./pages/NenTang.jsx'));
const AiAgent = lazy(() => import('./pages/AiAgent.jsx'));

const Catalog = lazy(() => import('./pages/Catalog.jsx'));
const Detail = lazy(() => import('./pages/Detail.jsx'));
const Services = lazy(() => import('./pages/Services.jsx'));
const Cart = lazy(() => import('./pages/Cart.jsx'));
const Checkout = lazy(() => import('./pages/Checkout.jsx'));
const Confirm = lazy(() => import('./pages/Confirm.jsx'));
const Lookup = lazy(() => import('./pages/Lookup.jsx'));
const SearchPage = lazy(() => import('./pages/SearchPage.jsx'));
const Promos = lazy(() => import('./pages/Promos.jsx'));
const Support = lazy(() => import('./pages/Support.jsx'));
// Tai khoan khach hang (IAM rieng, tach khoi nhan vien ERP)
const Login = lazy(() => import('./pages/account/Login.jsx'));
const Register = lazy(() => import('./pages/account/Register.jsx'));
const ForgotPassword = lazy(() => import('./pages/account/Password.jsx').then((m) => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import('./pages/account/Password.jsx').then((m) => ({ default: m.ResetPassword })));
const VerifyContact = lazy(() => import('./pages/account/Password.jsx').then((m) => ({ default: m.VerifyContact })));
const Account = lazy(() => import('./pages/account/Account.jsx'));
const MyOrders = lazy(() => import('./pages/account/MyOrders.jsx'));
const MyOrderDetail = lazy(() => import('./pages/account/MyOrders.jsx').then((m) => ({ default: m.MyOrderDetail })));

// ChatWidget lazy: phu add-on, khong can nam trong JS ban dau
const ChatWidget = lazy(() => import('./components/ChatWidget.jsx'));

function RouteFallback() {
  const {pathname} = useLocation();
  const products = ['/san-pham','/tim-kiem'].includes(pathname);
  const detail = pathname.startsWith('/san-pham/');
  return <div className={(isCommercePath(pathname) ? 'cf-page' : 'container') + (products ? ' route-product-fallback' : '')} aria-busy="true" role="status" style={products ? {containerType:'inline-size'} : undefined}>
    <span className="sr-only">Đang tải trang…</span>
    {pathname === '/demo-fb' && <Skeleton h="clamp(240px,28vw,440px)"/>}
    {detail ? <div className="pdp"><Skeleton h="auto" className="pmedia-hero"/><div className="skel-stack"><Skeleton h={32}/><Skeleton h={90}/><Skeleton h={44}/></div></div> :
      products ? <div className="commerce-grid">{[1,2,3,4,5,6].map(n => <SkeletonCard key={n}/>)}</div> :
        <div className="skel-stack"><Skeleton w="min(70%,320px)" h={32}/><Skeleton w="min(95%,560px)" h={120}/></div>}
  </div>;
}

function NotFound() {
  usePageMeta('Không tìm thấy trang', '', {noIndex: true});
  return (
    <div className="ui-state">
      <h1 className="ui-state-title" style={{ fontSize: 'var(--fs-3xl)' }}>404</h1>
      <p className="ui-state-desc">Không tìm thấy trang bạn đang tìm.</p>
      <Link className="ui-btn btn-primary" to="/">Về trang chủ</Link>
    </div>
  );
}

function Shell() {
  const toast = useToast();
  const {pathname, search} = useLocation();
  const cafe = isCommercePath(pathname);
  const quiet = /^\/(thanh-toan|tai-khoan|tra-cuu|xac-nhan|dich-vu|gio)(\/|$)/.test(pathname);
  // Kiem tra phien khach hang 1 lan khi app khoi dong (khong chan render).
  useEffect(() => { bootAuth(); }, []);
  return (
    <ErrorBoundary name="shell">
      <Layout>
        <OfflineBanner />
        <ErrorBoundary name="page" key={pathname} resetKey={search}>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<Landing toast={toast} />} />
              <Route path="/nen-tang" element={<NenTang toast={toast} />} />
              <Route path="/ai-agent" element={<AiAgent toast={toast} />} />
              <Route path="/demo-fb" element={<DemoFb toast={toast} />} />
              <Route path="/san-pham" element={<Catalog toast={toast} />} />
              <Route path="/san-pham/:slug" element={<Detail toast={toast} />} />
              <Route path="/dich-vu" element={<Services toast={toast} />} />
              <Route path="/gio" element={<Cart toast={toast} />} />
              <Route path="/thanh-toan" element={<Checkout toast={toast} />} />
              <Route path="/xac-nhan" element={<Confirm toast={toast} />} />
              <Route path="/tra-cuu" element={<Lookup toast={toast} />} />
              <Route path="/tim-kiem" element={<SearchPage toast={toast} />} />
              <Route path="/khuyen-mai" element={<Promos toast={toast} />} />
              <Route path="/ho-tro" element={<Support toast={toast} />} />
              <Route path="/ho-tro/cafe" element={<Support cafe toast={toast} />} />
              {/* --- Tai khoan khach hang (IAM rieng cho B2C) --- */}
              <Route path="/tai-khoan" element={<RequireAuth><Account toast={toast} /></RequireAuth>} />
              <Route path="/tai-khoan/dang-nhap" element={<Login toast={toast} />} />
              <Route path="/tai-khoan/dang-ky" element={<Register toast={toast} />} />
              <Route path="/tai-khoan/quen-mat-khau" element={<ForgotPassword toast={toast} />} />
              <Route path="/tai-khoan/dat-lai-mat-khau" element={<ResetPassword toast={toast} />} />
              <Route path="/tai-khoan/xac-minh" element={<VerifyContact toast={toast} />} />
              <Route path="/tai-khoan/don-hang" element={<RequireAuth><MyOrders /></RequireAuth>} />
              <Route path="/tai-khoan/don-hang/:code" element={<RequireAuth><MyOrderDetail /></RequireAuth>} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </Layout>
      <ErrorBoundary name="chat" key={String(cafe)} resetKey={pathname} fallback={() => null}>
        <Suspense fallback={null}>
          <ChatWidget key={String(cafe)} cafe={cafe} path={pathname} quiet={quiet}/>
        </Suspense>
      </ErrorBoundary>
    </ErrorBoundary>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </ToastProvider>
  );
}
