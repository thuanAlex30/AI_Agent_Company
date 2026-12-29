import { useState } from 'react';

export default function PasswordInput({ id, ...props }) {
  const [visible, setVisible] = useState(false);
  return <div className="password-control">
    <input {...props} className="input" id={id} type={visible ? 'text' : 'password'} />
    <button type="button" disabled={props.disabled} aria-controls={id}
      aria-label={visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
      onClick={() => setVisible(current => !current)}>
      {visible ? 'Ẩn' : 'Hiện'}
    </button>
  </div>;
}
