import PasswordInput from './PasswordInput.jsx';
import { useState } from 'react';
import { api } from '../api.js';
import { Icon } from './icons.jsx';

/**
 * Bat buoc doi mat khau tam (IAM-02).
 *
 * Backend chan moi module nghiep vu bang 403 { code: 'PASSWORD_CHANGE_REQUIRED' }
 * khi users.must_change_password = TRUE. Man hinh nay la loi ra duy nhat, nen no
 * phai that su goi /api/auth/change-password (khong phai nut trang tri).
 */
export default function ChangePassword({ onDone, toast }) {
  const [oldPw, setOldPw] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e) {
    e?.preventDefault();
    if (busy) return;
    if (!oldPw || !pw) { setErr('Nhập mật khẩu hiện tại và mật khẩu mới.'); e.currentTarget.querySelector(!oldPw ? '#cp-old' : '#cp-new').focus(); return; }
    if (pw !== pw2) { setErr('Mật khẩu mới nhập lại không khớp.'); e.currentTarget.querySelector('#cp-new2').focus(); return; }
    setBusy(true); setErr('');
    try {
      await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ old_password: oldPw, new_password: pw }) });
      // Backend thu hoi moi phien khi doi mat khau => phai dang nhap lai.
      toast?.('Đã đổi mật khẩu. Vui lòng đăng nhập lại.', 'ok');
      onDone?.();
    } catch (e2) {
      const msg = e2.message || 'Không đổi được mật khẩu';
      setErr(msg);
      toast?.(msg, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card login-wrap">
      <div className="cluster" style={{ gap: 10, marginBottom: 14 }}>
        <span className="dlg-icon primary" style={{ width: 38, height: 38 }}><Icon name="lock" size={18} /></span>
        <span className="muted" style={{ letterSpacing: '.12em', textTransform: 'uppercase', fontWeight: 700, fontSize: 10 }}>Bảo mật tài khoản</span>
      </div>
      <h2>Đổi mật khẩu tạm</h2>
      <p>Tài khoản của bạn đang dùng mật khẩu tạm do quản trị cấp. Bắt buộc đổi trước khi tiếp tục.</p>
      <form onSubmit={submit} noValidate>
        <div className="field"><label className="field-label" htmlFor="cp-old">Mật khẩu hiện tại</label>
          <PasswordInput id="cp-old" aria-invalid={!!err && !oldPw} aria-describedby={err ? "password-error" : undefined} value={oldPw} onChange={(e) => { setOldPw(e.target.value); setErr(''); }} autoComplete="current-password" required />
        </div>
        <div className="field"><label className="field-label" htmlFor="cp-new">Mật khẩu mới</label>
          <PasswordInput id="cp-new" aria-invalid={!!err && !pw} aria-describedby={err ? "password-error" : undefined} value={pw} onChange={(e) => { setPw(e.target.value); setErr(''); }} autoComplete="new-password" required />
        </div>
        <div className="field"><label className="field-label" htmlFor="cp-new2">Nhập lại mật khẩu mới</label>
          <PasswordInput id="cp-new2" aria-invalid={!!err && pw !== pw2} aria-describedby={err ? "password-error" : undefined} value={pw2} onChange={(e) => { setPw2(e.target.value); setErr(''); }} autoComplete="new-password" required />
        </div>
        {err && <div id="password-error" className="alert err" role="alert"><span className="alert-icon"><Icon name="alert" size={18} /></span><div className="alert-body">{err}</div></div>}
        <button className="btn" type="submit" disabled={busy} style={{ width: '100%' }}>{busy ? 'Đang cập nhật…' : <><Icon name="check" size={15} />Đổi mật khẩu</>}</button>
      </form>
    </div>
  );
}
