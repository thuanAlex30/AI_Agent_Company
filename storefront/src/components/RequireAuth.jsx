// components/RequireAuth.jsx — chan trang tai khoan: chua dang nhap => chuyen toi /tai-khoan/dang-nhap
// (kem `from` de dang nhap xong quay lai dung trang).
import { useEffect, Fragment } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { bootAuth, useAuth } from '../store/auth.js';
import { Skeleton } from './ui/Skeleton.jsx';
import { ErrorState } from './ui/States.jsx';

export default function RequireAuth({ children }) {
  const { status, account } = useAuth();
  const loc = useLocation();
  // Trang co the duoc mo truc tiep (F5): kiem tra phien 1 lan.
  useEffect(() => { bootAuth(); }, []);
  if (status === 'unknown') {
    return <div className="cf-page skel-stack" aria-busy="true"><Skeleton h={24} w="30%" /><Skeleton h={120} style={{ marginTop: 12 }} /></div>;
  }
  if (status === 'unavailable') return <div className="cf-page"><ErrorState title="Chưa xác minh được phiên đăng nhập" onRetry={bootAuth} /></div>;
  if (status !== 'authed') return <Navigate to="/tai-khoan/dang-nhap" replace state={{ from: loc.pathname + loc.search }} />;
  return <Fragment key={account?.id}>{children}</Fragment>;
}
