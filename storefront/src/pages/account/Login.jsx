// pages/account/Login.jsx — dang nhap tai khoan KHACH HANG (khong phai nhan vien ERP)
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { loginCustomer } from '../../store/auth.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Field, { Input } from '../../components/ui/Field.jsx';
import Button from '../../components/ui/Button.jsx';
import PasswordInput from './PasswordInput.jsx';
import '../../styles/checkout-account.css';

export default function Login({ toast }) {
  const nav = useNavigate();
  const loc = useLocation();
  // Quay lai dung trang khach xuat phat (do Checkout gui kem khi bi yeu cau dang nhap).
  const back = (loc.state && loc.state.from) || '/tai-khoan';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errs, setErrs] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  usePageMeta('Đăng nhập', 'Đăng nhập tài khoản khách hàng BizOps AI để xem lịch sử và theo dõi đơn hàng.');

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    const next = {};
    if (!email.trim()) next.email = 'Nhập email';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = 'Nhập địa chỉ email hợp lệ';
    if (!password) next.password = 'Nhập mật khẩu';
    setErrs(next);
    if (Object.keys(next).length) {
      requestAnimationFrame(() => form.querySelector('[aria-invalid="true"]')?.focus());
      return;
    }
    setBusy(true); setErr('');
    try {
      await loginCustomer(email.trim().toLowerCase(), password);
      toast && toast.success('Đã đăng nhập');
      nav(back, { replace: true, state: back === '/thanh-toan' ? { resumeGuestCheckout: true } : undefined });
    } catch (ex) {
      setErr((ex && ex.message) || 'Đăng nhập chưa thành công');
    } finally { setBusy(false); }
  }

  return (
    <div className="cf-page cafe-scope purchase-auth-page">
      <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="page-h1 auth-h">Đăng nhập</h1>
        <p className="auth-sub">Đăng nhập để lưu địa chỉ và xem lại đơn hàng của bạn.</p>
        {err ? <div className="alert err" role="alert">{err}</div> : null}
        <Field label="Email" required error={errs.email}>
          <Input type="email" name="email" value={email} onChange={(e) => {setEmail(e.target.value); setErrs(current => ({...current, email: undefined}));}} autoComplete="username" inputMode="email" maxLength={160} />
        </Field>
        <Field label="Mật khẩu" required error={errs.password}>
          <PasswordInput name="password" value={password} onChange={(e) => {setPassword(e.target.value); setErrs(current => ({...current, password: undefined}));}} autoComplete="current-password" maxLength={128} />
        </Field>
        <Button type="submit" size="lg" full loading={busy}>Đăng nhập</Button>
        <div className="auth-links">
          <Link to="/tai-khoan/quen-mat-khau">Quên mật khẩu?</Link>
          <Link to="/tai-khoan/dang-ky">Tạo tài khoản</Link>
        </div>
      </form>
      </div>
    </div>
  );
}
