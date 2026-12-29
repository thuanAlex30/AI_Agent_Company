import PasswordInput from './PasswordInput.jsx';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Icon } from './icons.jsx';

/**
 * Kich hoat tai khoan bang token MOT LAN (backend: POST /api/auth/activate).
 *
 * - Token lay tu query string (?token=...) do HR/IT gui rieng; KHONG hien thi lai
 *   va KHONG luu vao localStorage (mot lan dung, co han).
 * - Mat khau phai dat policy cua backend; loi tu backend duoc hien thi nguyen van
 *   (backend khong tiet lo tai khoan co ton tai hay khong).
 * - Thanh cong => moi dang nhap lai (khong tu dong dang nhap).
 */
export default function ActivateAccount({ onDone, toast }) {
  const token = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get('token') || '';
    } catch { return ''; }
  }, []);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);

  // Xoa token khoi thanh dia chi sau khi doc: tranh token con trong history/log.
  useEffect(() => {
    if (!token) return;
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('token');
      window.history.replaceState({}, '', u.toString());
    } catch { /* trinh duyet cu: bo qua */ }
  }, [token]);

  async function submit(e) {
    e?.preventDefault();
    if (busy) return;
    if (!pw) { setErr('Nhập mật khẩu mới.'); e.currentTarget.querySelector('#act-pw').focus(); return; }
    if (pw !== pw2) { setErr('Mật khẩu nhập lại không khớp.'); e.currentTarget.querySelector('#act-pw2').focus(); return; }
    setBusy(true); setErr('');
    try {
      await api('/api/auth/activate', { method: 'POST', body: JSON.stringify({ token, password: pw }) });
      setDone(true);
      toast?.('Đã kích hoạt tài khoản. Vui lòng đăng nhập.', 'ok');
      onDone?.();
    } catch (e2) {
      const msg = e2.message || 'Không kích hoạt được tài khoản';
      setErr(msg);
      toast?.(msg, 'err');
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="card login-wrap">
        <h2>Link kích hoạt không hợp lệ</h2>
        <p className="muted">Link đã hết hạn hoặc thiếu token. Liên hệ HR/IT để được gửi lại.</p>
      </div>
    );
  }

  return (
    <div className="card login-wrap">
      <div className="cluster" style={{ gap: 10, marginBottom: 14 }}>
        <span className="dlg-icon primary" style={{ width: 38, height: 38 }}><Icon name="shield" size={18} /></span>
        <span className="muted" style={{ letterSpacing: '.12em', textTransform: 'uppercase', fontWeight: 700, fontSize: 10 }}>Kích hoạt tài khoản</span>
      </div>
      <h2>Đặt mật khẩu mới</h2>
      {done ? <p className="muted">Tài khoản đã kích hoạt. Bạn có thể đăng nhập.</p> : (
        <form onSubmit={submit} noValidate>
          <label htmlFor="act-pw">Mật khẩu mới</label>
          <PasswordInput id="act-pw" required aria-invalid={!!err && !pw} aria-describedby={err ? "activation-error" : undefined} value={pw} autoComplete="new-password"
            onChange={(e) => { setPw(e.target.value); setErr(''); }} disabled={busy} />
          <label htmlFor="act-pw2">Nhập lại mật khẩu</label>
          <PasswordInput id="act-pw2" required aria-invalid={!!err && pw !== pw2} aria-describedby={err ? "activation-error" : undefined} value={pw2} autoComplete="new-password"
            onChange={(e) => { setPw2(e.target.value); setErr(''); }} disabled={busy} />
          {err ? <p id="activation-error" role="alert" className="err">{err}</p> : null}
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Đang kích hoạt…' : 'Kích hoạt'}
          </button>
        </form>
      )}
    </div>
  );
}
