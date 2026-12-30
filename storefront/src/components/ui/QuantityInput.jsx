// components/ui/QuantityInput.jsx — B4 QuantityInput (vung cham >= 44px, nhan cho may doc)
import React from 'react';
import Icon from './Icon.jsx';

export default function QuantityInput({ value = 1, onChange, onStep, min = 1, max = 100, label = 'Số lượng', disabled = false }) {
  const [empty, setEmpty] = React.useState(false);
  const limitId = React.useId();
  function set(n) {
    setEmpty(false);
    if (Number.isInteger(n) && n >= min && n <= max && n !== value) onChange?.(n);
  }
  function step(delta) {
    if (onStep) {
      setEmpty(false);
      onStep(delta);
    } else {
      set(Math.min(max, value + delta));
    }
  }
  return (
    <div className="ui-qty" role="group" aria-label={label}>
      <button type="button" className="ui-qty-btn" onClick={() => step(-1)} disabled={disabled || value <= min} aria-label={`${label}: giảm số lượng`}>
        <Icon name="minus" size={16} />
      </button>
      <input
        className="ui-qty-input"
        type="text"
        inputMode="numeric"
        value={empty ? '' : value}
        aria-describedby={value === max ? limitId : undefined}
        disabled={disabled}
        aria-label={label}
        onBlur={() => setEmpty(false)}
        onChange={({target}) => {
          if (!target.value) return setEmpty(true);
          if (/^\d{1,3}$/.test(target.value)) set(Number(target.value));
        }}
      />
      {value === max && <span id={limitId} className="sr-only">Đã đạt giới hạn của món này</span>}
      <button type="button" className="ui-qty-btn" onClick={() => step(1)} disabled={disabled || value >= max} aria-label={`${label}: tăng số lượng`}>
        <Icon name="plus" size={16} />
      </button>
    </div>
  );
}
