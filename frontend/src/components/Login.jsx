import PasswordInput from './PasswordInput.jsx';
import { useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon } from './icons.jsx';

export default function Login({ onDone, toast }) {
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submitting = useRef(false);

  async function submit(e) {
    e.preventDefault();
    if (submitting.current) return;
    if (!u.trim() || !p) {
      setErr(!u.trim() ? 'Nhập tên đăng nhập.' : 'Nhập mật khẩu.');
      e.currentTarget.querySelector(!u.trim() ? '#login-u' : '#login-p').focus();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setErr('');
    try {
      await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: u.trim(), password: p }) });
      onDone();
    } catch (e2) {
      const msg = e2.status === 401 ? 'Sai tài khoản hoặc mật khẩu.' : ('Đăng nhập lỗi: ' + (e2.message || 'unknown'));
      setErr(msg);
      toast(msg, 'err');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="card login-wrap">
      <div className="cluster" style={{ gap: 10, marginBottom: 14 }}>
        <span className="dlg-icon primary" style={{ width: 38, height: 38 }}><Icon name="lock" size={18} /></span>
        <span className="muted" style={{ letterSpacing: '.12em', textTransform: 'uppercase', fontWeight: 700, fontSize: 10 }}>Khu vực nội bộ</span>
      </div>
      <h2>Đăng nhập BizOps AI</h2>
      <p>Dùng tài khoản do doanh nghiệp cấp để vào không gian làm việc.</p>
      <form onSubmit={submit} noValidate>
        <label className="field" htmlFor="login-u"><span className="field-label">Tên đăng nhập</span>
          <input id="login-u" aria-invalid={!!err && !u.trim()} aria-describedby={err ? "login-error" : undefined} className="input" value={u} onChange={(e) => { setU(e.target.value); setErr(''); }} placeholder="Tên đăng nhập nội bộ" autoComplete="username" required />
        </label>
        <div className="field">
          <label className="field-label" htmlFor="login-p">Mật khẩu</label>
          <PasswordInput id="login-p" aria-invalid={!!err && !!u.trim() && !p} aria-describedby={err ? "login-error" : undefined} value={p} onChange={e => { setP(e.target.value); setErr(''); }} autoComplete="current-password" required />
        </div>
        {err && <div id="login-error" className="alert err" role="alert"><span className="alert-icon"><Icon name="alert" size={18} /></span><div className="alert-body">{err}</div></div>}
        <button className="btn" type="submit" disabled={busy} style={{ width: '100%' }}>{busy ? 'Đang đăng nhập…' : <><Icon name="arrowRight" size={15} />Đăng nhập</>}</button>
      </form>
    </div>
  );
}
