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
    if (!oldPw || !pw) { setErr('Nhập mật khẩu hiện tại và mật khẩu mới.'); return; }
    if (pw !== pw2) { setErr('Mật khẩu mới nhập lại không khớp.'); return; }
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
        <label className="field" htmlFor="cp-old"><span className="field-label">Mật khẩu hiện tại</span>
          <input id="cp-old" className="input" type="password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} autoComplete="current-password" required />
        </label>
        <label className="field" htmlFor="cp-new"><span className="field-label">Mật khẩu mới</span>
          <input id="cp-new" className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" required />
        </label>
        <label className="field" htmlFor="cp-new2"><span className="field-label">Nhập lại mật khẩu mới</span>
          <input id="cp-new2" className="input" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" required />
        </label>
        {err && <div className="alert err" role="alert"><span className="alert-icon"><Icon name="alert" size={18} /></span><div className="alert-body">{err}</div></div>}
        <button className="btn" type="submit" disabled={busy} style={{ width: '100%' }}>{busy ? 'Đang cập nhật…' : <><Icon name="check" size={15} />Đổi mật khẩu</>}</button>
      </form>
    </div>
  );
}
