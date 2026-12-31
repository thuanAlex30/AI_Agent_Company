import { useId, useState } from 'react';
import './analytics-chart.css';

const MISSING = 'Chưa có dữ liệu';
const TONES = { ok: 'Tốt', warn: 'Cảnh báo', err: 'Nghiêm trọng' };
const DATE_FORMAT = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' });

// Keep the original decimal for display and sorting. Only plot coordinates use floats.
function decimal(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value).trim());
  if (!match) return null;
  const [, sign, whole, fraction = '', power = '0'] = match;
  const rawDigits = whole + fraction;
  if (!rawDigits) return null;
  const significant = rawDigits.replace(/^0+/, '');
  if (!significant) return { sign: 0, exponent: 0, digits: '0' };
  const exponent = Number(power) + whole.length - (rawDigits.length - significant.length) - 1;
  if (!Number.isSafeInteger(exponent)) return null;
  return { sign: sign === '-' ? -1 : 1, exponent, digits: significant.replace(/0+$/, '') };
}

function rank(left, right) {
  const a = left.decimal;
  const b = right.decimal;
  if (!a || !b) return Number(Boolean(b)) - Number(Boolean(a));
  if (a.sign !== b.sign) return b.sign - a.sign;
  if (a.exponent !== b.exponent) return a.sign * (b.exponent - a.exponent);
  if (a.digits === b.digits) return 0;
  return a.sign * (a.digits < b.digits ? 1 : -1);
}

function preparePoints(items, type, format, unit) {
  const points = items.map((item) => ({ item, decimal: decimal(item.value) }));
  const isPlotted = (value) => value?.sign && (type !== 'distribution' || value.sign > 0);
  const exponent = points.reduce((largest, { decimal: value }) => (
    isPlotted(value) ? Math.max(largest, value.exponent) : largest
  ), -Infinity);
  if (type === 'bar') points.sort(rank);

  return points.map(({ item, decimal: value }) => {
    const magnitude = isPlotted(value)
      ? value.sign * Number(`${value.digits[0]}.${value.digits.slice(1, 16)}`) * 10 ** (value.exponent - exponent)
      : 0;
    const display = !value ? MISSING : format ? format(item.value) : [item.value, unit].filter((part) => part !== '').join(' ');
    return { item, decimal: value, magnitude, display, tone: Object.hasOwn(TONES, item.tone) ? item.tone : undefined };
  });
}

function scaleOf(points) {
  const [min, max] = points.reduce(([low, high], { magnitude }) => (
    [Math.min(low, magnitude), Math.max(high, magnitude)]
  ), [0, 0]);
  return (value) => (value - min) / (max - min || 1);
}

function chartKeys(event) {
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!step && event.key !== 'Home' && event.key !== 'End') return;
  const buttons = Array.from(event.currentTarget.closest('[data-chart-controls]').querySelectorAll('button'));
  const index = buttons.indexOf(event.currentTarget);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index + step;
  event.preventDefault();
  buttons[Math.min(Math.max(next, 0), buttons.length - 1)]?.focus();
}

function PointCopy({ point }) {
  return <><span className="analytics-chart__label">{point.item.label}</span>{' '}<span className="analytics-chart__value">{point.display}</span></>;
}

function Mark({ point, start, length, className = '' }) {
  if (!point.decimal) return null;
  return (
    <span
      aria-hidden="true"
      className={`analytics-chart__mark ${className}`}
      data-zero={point.decimal.sign === 0 || undefined}
      style={{ '--start': `${start}%`, '--length': `${length}%` }}
    />
  );
}

function Ranking({ points, control }) {
  const scale = scaleOf(points);
  const zero = scale(0) * 100;
  return (
    <ul className="analytics-chart__list analytics-chart__ranking" data-chart-controls>
      {points.map((point, index) => {
        const value = scale(point.magnitude) * 100;
        return (
          <li key={point.item.id}>
            <button {...control(point, index)}>
              <span aria-hidden="true" className="analytics-chart__bar-track" style={{ '--zero': `${zero}%` }}>
                <Mark point={point} start={Math.min(zero, value)} length={Math.abs(zero - value)} />
              </span>
              <PointCopy point={point} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function AxisPlot({ points, line, control }) {
  const scale = scaleOf(points);
  const y = (value) => 92 - scale(value) * 84;
  const zero = y(0);
  const calendar = points.every(({ item }) => /^\d{4}-\d{2}-\d{2}$/.test(item.id));
  const path = line && points.map((point, index) => {
    if (!point.decimal) return '';
    const command = points[index - 1]?.decimal ? 'L' : 'M';
    return `${command}${(index + .5) * 100 / points.length},${y(point.magnitude)}`;
  }).join(' ');

  return (
    <div className="analytics-chart__viewport">
      <div
        className="analytics-chart__plot"
        data-calendar={calendar || undefined}
        style={{ '--count': points.length, '--plot-min': (points.length * (calendar ? 1.65 : 4.5)) + 'rem' }}
        data-chart-controls
      >
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="analytics-chart__gridlines">
          {[8, 29, 50, 71, 92].map((tick) => <line key={tick} x1="0" x2="100" y1={tick} y2={tick} />)}
          <line className="analytics-chart__baseline" x1="0" x2="100" y1={zero} y2={zero} />
          {path && <path className="analytics-chart__line" d={path} />}
        </svg>
        {points.map((point, index) => {
          const value = y(point.magnitude);
          return (
            <button key={point.item.id} {...control(point, index)}>
              <span className="analytics-chart__plot-field" aria-hidden="true">
                <Mark point={point} start={line ? value : Math.min(zero, value)} length={Math.abs(zero - value)} />
              </span>
              {calendar ? <span className="chart-day" aria-hidden="true">
                {points.length < 9 || index % 3 === 1 ? point.item.label.slice(0, 5) : ''}
              </span> : <PointCopy point={point} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Distribution({ points, active, control, preview, pick }) {
  const positive = points.filter((point) => point.decimal?.sign > 0);
  const total = positive.reduce((sum, { magnitude }) => sum + magnitude, 0);
  const partial = positive.length > 0 && points.some(({ decimal: value }) => !value || value.sign < 0);
  return (
    <>
      {total > 0 && (
        <div className="analytics-chart__stack" aria-hidden="true" onPointerLeave={() => preview(null)}>
          {points.map((point, index) => point.magnitude > 0 && (
            <span
              key={point.item.id}
              className="analytics-chart__segment"
              data-variant={index % 6}
              data-tone={point.tone}
              data-active={point.item.id === active || undefined}
              style={{ '--share': `${point.magnitude / total * 100}%` }}
              onPointerEnter={() => preview(point.item.id)}
              onClick={() => pick(point)}
            />
          ))}
        </div>
      )}
      {(partial || total === 0) && (
        <p className="analytics-chart__note">{partial ? 'Cơ cấu tính trên các giá trị dương có dữ liệu.' : 'Không có giá trị dương để tính cơ cấu.'}</p>
      )}
      <ul className="analytics-chart__list analytics-chart__legend" data-chart-controls>
        {points.map((point, index) => (
          <li key={point.item.id}>
            <button {...control(point, index)} data-variant={index % 6}>
              <span className="analytics-chart__key" aria-hidden="true" />
              <PointCopy point={point} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Matrix({ points, control }) {
  return (
    <ul className="analytics-chart__list analytics-chart__matrix" data-chart-controls>
      {points.map((point, index) => (
        <li key={point.item.id}>
          <button {...control(point, index)}>
            <PointCopy point={point} />{' '}
            {point.tone && <span className="analytics-chart__tone">{TONES[point.tone]}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function ChartTable({ title, points, unit, selected }) {
  const hasDetail = points.some(({ item }) => item.detail != null && item.detail !== '');
  const hasTone = points.some(({ tone }) => tone);
  return (
    <details className="analytics-chart__table">
      <summary>Xem bảng dữ liệu</summary>
      <table>
        <caption className="analytics-chart__sr">Bảng dữ liệu · {title}</caption>
        <thead>
          <tr><th scope="col">Mục</th><th scope="col">{unit ? `Giá trị (${unit})` : 'Giá trị'}</th>{hasTone && <th scope="col">Trạng thái</th>}{hasDetail && <th scope="col">Chi tiết</th>}</tr>
        </thead>
        <tbody>
          {points.map(({ item, tone, display }) => (
            <tr key={item.id} data-selected={item.id === selected || undefined}>
              <th scope="row">{item.label}</th><td>{display}</td>
              {hasTone && <td>{TONES[tone] ?? '—'}</td>}
              {hasDetail && <td>{item.detail ?? '—'}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export function AnalyticsChart({ title, description, type = 'bar', items = [], unit = '', format, selected, onSelect, updatedAt, stale }) {
  const id = useId();
  const [hovered, setHovered] = useState(null);
  const [focused, setFocused] = useState(null);
  const [localSelected, setLocalSelected] = useState(null);
  const points = preparePoints(items, type, format, unit);
  const selectedId = selected === undefined ? localSelected : selected;
  const active = [hovered, focused, selectedId].map((key) => points.find(({ item }) => item.id === key)).find(Boolean);
  const missing = points.filter((point) => !point.decimal).length;
  const updated = updatedAt == null ? null : new Date(updatedAt);
  const validDate = updated && Number.isFinite(updated.getTime());

  const pick = (point) => {
    if (selected === undefined) setLocalSelected(point.item.id);
    onSelect?.(point.item);
  };

  const keyboardKey = focused ?? selectedId;
  const keyboardIndex = Math.max(0, points.findIndex(p => p.item.id === keyboardKey));
  const control = (point, index) => ({
    tabIndex: points.length > 10 && index !== keyboardIndex ? -1 : 0,
    type: 'button',
    className: 'analytics-chart__point',
    'aria-label': [point.item.label, point.display, TONES[point.tone]].filter(Boolean).join(' '),
    'aria-describedby': point.item.detail ? `${id}-detail-${index}` : undefined,
    'aria-pressed': point.item.id === selectedId,
    'data-tone': point.tone,
    'data-missing': !point.decimal || undefined,
    'data-active': point === active || undefined,
    onKeyDown: chartKeys,
    onPointerEnter: () => setHovered(point.item.id),
    onPointerLeave: () => setHovered(null),
    onFocus: () => {
      setHovered(null);
      setFocused(point.item.id);
    },
    onBlur: () => setFocused(null),
    onClick: () => pick(point),
  });

  return (
    <section
      className="analytics-chart"
      data-type={type}
      aria-labelledby={`${id}-title`}
      aria-describedby={[description && `${id}-description`, unit && `${id}-unit`].filter(Boolean).join(' ') || undefined}
    >
      <header className="analytics-chart__header">
        <div>
          <h3 id={`${id}-title`}>{title}</h3>
          {description && <p id={`${id}-description`}>{description}</p>}
        </div>
        {(unit || stale || validDate) && (
          <div className="analytics-chart__meta">
            {unit && <span id={`${id}-unit`}><span className="analytics-chart__sr">Đơn vị </span>{unit}</span>}
            {stale && <span className="analytics-chart__stale">Dữ liệu cũ</span>}
            {validDate && <time dateTime={updated.toISOString()}><span className="analytics-chart__sr">Cập nhật </span>{DATE_FORMAT.format(updated)}</time>}
          </div>
        )}
      </header>
      {points.length === 0 ? <p className="analytics-chart__empty">{MISSING}</p> : (
        <>
          {type === 'distribution' ? <Distribution points={points} active={active?.item.id} control={control} preview={setHovered} pick={pick} />
            : type === 'column' || type === 'line' ? <AxisPlot points={points} line={type === 'line'} control={control} />
              : type === 'matrix' ? <Matrix points={points} control={control} /> : <Ranking points={points} control={control} />}
          {points.map(({ item }, index) => item.detail ? (
            <span className="analytics-chart__sr" id={`${id}-detail-${index}`} key={item.id}>{item.detail}</span>
          ) : null)}
          {(type !== 'distribution' || missing > 0 || items.some(item => item.detail != null)) && <div className="analytics-chart__detail">
            {active ? (
              <>
                <strong>{active.item.label}</strong>
                <span className="analytics-chart__value">{active.display}</span>
                {active.tone && <span className="analytics-chart__tone" data-tone={active.tone}>{TONES[active.tone]}</span>}
                {active.item.detail != null && <span className="analytics-chart__detail-copy">{active.item.detail}</span>}
              </>
            ) : <span>{points.length} mục{missing > 0 && ` · ${missing} mục thiếu dữ liệu`}</span>}
          </div>}
          <ChartTable title={title} points={points} unit={unit} selected={selectedId} />
        </>
      )}
    </section>
  );
}
