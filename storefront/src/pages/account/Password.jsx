// pages/account/ForgotPassword.jsx + ResetPassword: 2 trang nho trong 1 file,
// export rieng de route lazy-load cung 1 chunk.
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { customerApi } from '../../services/customer.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Field, { Input } from '../../components/ui/Field.jsx';
import Button from '../../components/ui/Button.jsx';
import PasswordInput from './PasswordInput.jsx';
import '../../styles/checkout-account.css';

function focusInvalid(form) {
  requestAnimationFrame(() => form.querySelector('[aria-invalid="true"]')?.focus());
}

export function ForgotPassword({ toast }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [emailError, setEmailError] = useState('');

  usePageMeta('Quên mật khẩu', 'Đặt lại mật khẩu tài khoản khách hàng BizOps Café.');

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailError('Nhập địa chỉ email hợp lệ.');
      focusInvalid(e.currentTarget);
      return;
    }
    setBusy(true); setErr(''); setMsg('');
    try {
      await customerApi.forgotPassword(email.trim().toLowerCase());
      // Thong bao chung: khong tiet lo email co ton tai hay khong.
      setMsg('Nếu email đã đăng ký, hướng dẫn đặt lại mật khẩu sẽ được gửi.');
      toast && toast.success('Đã gửi yêu cầu');
    } catch (ex) {
      setErr((ex && ex.message) || 'Chưa gửi được yêu cầu');
    } finally { setBusy(false); }
  }

  return (
    <div className="cf-page cafe-scope purchase-auth-page">
      <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="page-h1 auth-h">Quên mật khẩu</h1>
        <p className="auth-sub">Nhập email đã đăng ký. Bộ phận hỗ trợ sẽ xác minh và gửi liên kết đặt lại.</p>
        {err ? <div className="ui-error" role="alert">{err}</div> : null}
        {msg ? <div className="alert ok" role="status">{msg}</div> : null}
        <Field label="Email" required error={emailError}>
          <Input type="email" name="email" value={email} onChange={(e) => {setEmail(e.target.value); setEmailError('');}} autoComplete="email" maxLength={160} />
        </Field>
        <Button type="submit" size="lg" full loading={busy}>Gửi yêu cầu</Button>
        <div className="auth-links"><Link to="/tai-khoan/dang-nhap">Về trang đăng nhập</Link></div>
      </form>
      </div>
    </div>
  );
}

export function VerifyContact({ toast }) {
  // Trang dich cua lien ket trong email/SMS. Co the mo o thiet bi khac
  // (khong can phien dang nhap) vi token tu chung minh quyen truy cap kenh lien he.
  const [sp] = useSearchParams();
  const [token, setToken] = useState(sp.get('token') || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [tokenError, setTokenError] = useState('');

  usePageMeta('Xác minh liên hệ', 'Xác minh email hoặc số điện thoại của tài khoản khách hàng.');

  async function submit(e) {
    e.preventDefault();
    if (busy || done) return;
    if (!token.trim()) {
      setTokenError('Nhập mã xác minh từ liên kết đã nhận.');
      focusInvalid(e.currentTarget);
      return;
    }
    setBusy(true); setErr('');
    try {
      const d = await customerApi.confirmVerification(token.trim());
      setDone(d.target_type === 'phone' ? 'Đã xác minh số điện thoại.' : 'Đã xác minh email.');
      toast && toast.success('Xác minh thành công');

    } catch (ex) {
      setErr((ex && ex.message) || 'Liên kết không hợp lệ hoặc đã hết hạn');
    } finally { setBusy(false); }
  }

  return (
    <div className="cf-page cafe-scope purchase-auth-page">
      <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="page-h1 auth-h">Xác minh liên hệ</h1>
        {err ? <div className="ui-error" role="alert">{err}</div> : null}
        {done ? <div className="alert ok" role="status">{done}</div> : null}
        {!done && <><Field label="Mã xác minh" required error={tokenError} hint="Lấy từ liên kết vừa gửi tới email/SĐT của bạn">
          <Input type="password" name="token" value={token} onChange={(e) => {setToken(e.target.value); setTokenError('');}} autoComplete="off" maxLength={200} />
        </Field>
        <Button type="submit" size="lg" full loading={busy}>Xác minh</Button></>}
        <div className="auth-links"><Link to="/tai-khoan">Về trang tài khoản</Link></div>
      </form>
      </div>
    </div>
  );
}

export function ResetPassword({ toast }) {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [token, setToken] = useState(sp.get('token') || '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fields, setFields] = useState({});

  usePageMeta('Đặt lại mật khẩu', 'Tạo mật khẩu mới cho tài khoản khách hàng.');

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const next = {};
    if (!token.trim()) next.token = 'Nhập mã đặt lại từ liên kết đã nhận.';
    if (password.length < 8) next.password = 'Mật khẩu cần ít nhất 8 ký tự.';
    else if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) next.password = 'Mật khẩu cần cả chữ và số.';
    if (!confirm || password !== confirm) next.confirm = 'Nhập lại đúng mật khẩu mới.';
    setFields(next);
    if (Object.keys(next).length) {
      focusInvalid(e.currentTarget);
      return;
    }
    setBusy(true); setErr('');
    try {
      await customerApi.resetPassword(token.trim(), password);
      toast && toast.success('Đã đổi mật khẩu — đăng nhập lại nhé');
      nav('/tai-khoan/dang-nhap', { replace: true });
    } catch (ex) {
      setErr((ex && ex.message) || 'Không đặt lại được mật khẩu');
    } finally { setBusy(false); }
  }

  return (
    <div className="cf-page cafe-scope purchase-auth-page">
      <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="page-h1 auth-h">Đặt lại mật khẩu</h1>
        {err ? <div className="ui-error" role="alert">{err}</div> : null}
        <Field label="Mã đặt lại" required error={fields.token} hint="Lấy từ liên kết hỗ trợ gửi cho bạn">
          <Input type="password" name="token" value={token} onChange={(e) => {setToken(e.target.value); setFields(current => ({...current, token: undefined}));}} autoComplete="off" maxLength={200} />
        </Field>
        <Field label="Mật khẩu mới" required error={fields.password} hint="Ít nhất 8 ký tự, có chữ và số">
          <PasswordInput name="password" value={password} onChange={(e) => {setPassword(e.target.value); setFields(current => ({...current, password: undefined, confirm: undefined}));}} autoComplete="new-password" maxLength={128} />
        </Field>
        <Field label="Nhập lại mật khẩu" required error={fields.confirm}>
          <PasswordInput visibilityLabel="Hiện mật khẩu nhập lại" name="confirm" value={confirm} onChange={(e) => {setConfirm(e.target.value); setFields(current => ({...current, confirm: undefined}));}} autoComplete="new-password" maxLength={128} />
        </Field>
        <Button type="submit" size="lg" full loading={busy}>Đổi mật khẩu</Button>
        <div className="auth-links"><Link to="/tai-khoan/dang-nhap">Về trang đăng nhập</Link></div>
      </form>
      </div>
    </div>
  );
}
