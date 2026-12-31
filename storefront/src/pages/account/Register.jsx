// pages/account/Register.jsx — dang ky tai khoan khach hang
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { registerCustomer } from '../../store/auth.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Field, { Input } from '../../components/ui/Field.jsx';
import Button from '../../components/ui/Button.jsx';
import PasswordInput from './PasswordInput.jsx';
import { isPhoneVN, normalizePhoneVN } from '../../utils/format.js';
import '../../styles/checkout-account.css';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function Register({ toast }) {
  const [f, setF] = useState({ name: '', email: '', phone: '', password: '', confirm: '', marketing_opt_in: false });
  const [errs, setErrs] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  usePageMeta('Đăng ký', 'Tạo tài khoản khách hàng BizOps Café để lưu địa chỉ nhận hàng và theo dõi đơn.');

  function validate(form) {
    const e = {};
    if (!f.name.trim()) e.name = 'Nhập họ tên';
    if (!EMAIL_RE.test(f.email.trim())) e.email = 'Email chưa đúng';
    if (f.phone.trim() && !isPhoneVN(f.phone)) e.phone = 'SĐT chưa đúng. Ví dụ: 0901234567';
    if (f.password.length < 8) e.password = 'Ít nhất 8 ký tự';
    else if (!/[A-Za-z]/.test(f.password) || !/[0-9]/.test(f.password)) e.password = 'Cần có cả chữ và số';
    if (!f.confirm || f.confirm !== f.password) e.confirm = 'Nhập lại đúng mật khẩu.';
    setErrs(e);
    if (Object.keys(e).length) requestAnimationFrame(() => form.querySelector('[aria-invalid="true"]')?.focus());
    return Object.keys(e).length === 0;
  }

  async function submit(ev) {
    ev.preventDefault();
    if (busy || done || !validate(ev.currentTarget)) return;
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
      setDone(out.message || 'Đã nhận yêu cầu đăng ký.');
      toast && toast.success('Đã nhận yêu cầu đăng ký');

    } catch (ex) {
      setErr((ex && ex.message) || 'Đăng ký chưa thành công');
    } finally { setBusy(false); }
  }

  function updateField(event) {
    const {name, value} = event.target;
    setF(current => ({...current, [name]: value}));
    setErrs(current => ({...current, [name]: undefined, ...(name === 'password' ? {confirm: undefined} : {})}));
  }

  return (
    <div className="cf-page cafe-scope purchase-auth-page">
      <div className="auth-wrap">
      <form className="auth-card" onSubmit={submit} noValidate>
        <h1 className="page-h1 auth-h">Tạo tài khoản</h1>
        <p className="auth-sub">Lưu địa chỉ nhận hàng và xem lại đơn đã đặt.</p>
        {err ? <div className="alert err" role="alert">{err}</div> : null}
        {done ? <div className="alert ok" role="status">{done}</div> : null}
        {!done && <><Field label="Họ tên" required error={errs.name}>
          <Input name="name" value={f.name} onChange={updateField} autoComplete="name" maxLength={120} />
        </Field>
        <Field label="Email" required error={errs.email}>
          <Input type="email" name="email" value={f.email} onChange={updateField} autoComplete="email" maxLength={160} />
        </Field>
        <Field label="Số điện thoại" error={errs.phone} hint="Không bắt buộc">
          <Input type="tel" name="phone" value={f.phone} onChange={updateField} inputMode="tel" autoComplete="tel" maxLength={20} />
        </Field>
        <Field label="Mật khẩu" required error={errs.password} hint="Ít nhất 8 ký tự, có chữ và số">
          <PasswordInput name="password" value={f.password} onChange={updateField} autoComplete="new-password" maxLength={128} />
        </Field>
        <Field label="Nhập lại mật khẩu" required error={errs.confirm}>
          <PasswordInput visibilityLabel="Hiện mật khẩu nhập lại" name="confirm" value={f.confirm} onChange={updateField} autoComplete="new-password" maxLength={128} />
        </Field>
        <label className="auth-check">
          <input type="checkbox" checked={f.marketing_opt_in} onChange={(e) => setF({ ...f, marketing_opt_in: e.target.checked })} />
          <span>Nhận thông tin khuyến mãi (có thể tắt bất cứ lúc nào)</span>
        </label>
        <Button type="submit" size="lg" full loading={busy}>Đăng ký</Button></>}
        <div className="auth-links">
          {!done && <span>Đã có tài khoản?</span>}
          <Link to="/tai-khoan/dang-nhap">Đăng nhập</Link>
        </div>
      </form>
      </div>
    </div>
  );
}
