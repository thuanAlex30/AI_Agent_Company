import { useState } from 'react';
import { Input } from '../../components/ui/Field.jsx';
import Icon from '../../components/ui/Icon.jsx';

export default function PasswordInput({ visibilityLabel = 'Hiện mật khẩu', value, onChange, ...props }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="purchase-password">
      <Input {...props} value={value} type={visible && value ? 'text' : 'password'}
        autoCapitalize="none" spellCheck={false} onChange={event => {
          if (!event.target.value) setVisible(false);
          onChange(event);
        }} />
      <button type="button" className="icon-btn" aria-controls={props.id} aria-label={visibilityLabel}
        aria-pressed={visible && Boolean(value)} disabled={!value} onClick={() => setVisible(show => !show)}>
        <Icon name="eye" size={18} />
      </button>
    </div>
  );
}
