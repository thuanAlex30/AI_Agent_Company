// pages/account/Register.jsx — dang ky tai khoan khach hang
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { registerCustomer } from '../../store/auth.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Field, { Input } from '../../components/ui/Field.jsx';
import Button from '../../components/ui/Button.jsx';
import { isPhoneVN, normalizePhoneVN } from '../../utils/format.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function Register({ toast }) {
  const nav = useNavigate();
  const [f, setF] = useState({ name: '', email: '', phone: '', password: '', confirm: '', marketing_opt_in: false });
  const [errs, setErrs] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => nav('/tai-khoan/dang-nhap', {replace:true}),1500);
    return () => clearTimeout(timer);
  },[done,nav]);

  usePageMeta('Đăng ký', 'Tạo tài khoản khách hàng BizOps AI để lưu địa chỉ nhận hàng và theo dõi đơn.');

  function validate() {
    const e = {};
    if (!f.name.trim()) e.name = 'Nhập họ tên';
    if (!EMAIL_RE.test(f.email.trim())) e.email = 'Email chưa đúng';
    if (f.phone.trim() && !isPhoneVN(f.phone)) e.phone = 'SĐT chưa đúng. Ví dụ: 0901234567';
    if (f.password.length < 8) e.password = 'Ít nhất 8 ký tự';
    else if (!/[A-Za-z]/.test(f.password) || !/[0-9]/.test(f.password)) e.password = 'Cần có cả chữ và số';
    if (f.confirm !== f.password) e.confirm = 'Mật khẩu nhập lại không khớp';
    setErrs(e);
    if (Object.keys(e).length) requestAnimationFrame(() => document.querySelector('.auth-card [aria-invalid=true]')?.focus());
    return Object.keys(e).length === 0;
  }

  async function submit(ev) {
    ev.preventDefault();
    if (!validate()) return;
    setBusy(true); setErr('');
    try {
      const out = await registerCustomer({
        name: f.name.trim(),
        email: f.email.trim().toLowerCase(),
        phone: f.phone.trim() ? normalizePhoneVN(f.phone) : undefined,
        password: f.password,
        marketing_opt_in: f.marketing_opt_in === true,
      });
      // Backend khong tiet lo email da ton tai hay chua: hien dung thong bao server tra ve.
      setDone(out.message || 'Đăng ký thành công');
      toast && toast.success('Đã nhận yêu cầu đăng ký');

    } catch (ex) {
      setErr((ex && ex.message) || 'Đăng ký chưa thành công');
    } finally { setBusy(false); }
  }

  return (
    <div className="cf-page cafe-scope">
      <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="page-h1 auth-h">Tạo tài khoản</h1>
        <p className="auth-sub">Lưu địa chỉ nhận hàng và xem lại đơn đã đặt.</p>
        {err ? <div className="alert err" role="alert">{err}</div> : null}
        {done ? <div className="alert ok" role="status">{done}</div> : null}
        <Field label="Họ tên" required error={errs.name}>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" maxLength={120} />
        </Field>
        <Field label="Email" required error={errs.email}>
          <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" maxLength={160} />
        </Field>
        <Field label="Số điện thoại" error={errs.phone} hint="Không bắt buộc">
          <Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" autoComplete="tel" maxLength={20} />
        </Field>
        <Field label="Mật khẩu" required error={errs.password} hint="Ít nhất 8 ký tự, có chữ và số">
          <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" maxLength={128} />
        </Field>
        <Field label="Nhập lại mật khẩu" required error={errs.confirm}>
          <Input type="password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} autoComplete="new-password" maxLength={128} />
        </Field>
        <label className="auth-check">
          <input type="checkbox" checked={f.marketing_opt_in} onChange={(e) => setF({ ...f, marketing_opt_in: e.target.checked })} />
          <span>Nhận thông tin khuyến mãi (có thể tắt bất cứ lúc nào)</span>
        </label>
        <Button type="submit" size="lg" full loading={busy} disabled={!!done}>Đăng ký</Button>
        <div className="auth-links">
          <span>Đã có tài khoản?</span>
          <Link to="/tai-khoan/dang-nhap">Đăng nhập</Link>
        </div>
      </form>
      </div>
    </div>
  );
}
