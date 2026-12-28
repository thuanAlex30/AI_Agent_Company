import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

const lifetime = 4500;
function groupOf(n) {
  if (!n.event_type && !n.entity_type && !n.id) return 'summary';
  return [n.event_type, n.entity_type, n.entity_id ?? n.metadata?.sku ?? n.id, n.priority].join('|');
}
export function useToasts(onOpen) {
  const [items, setItems] = useState([]);
  const nextId = useRef(0);
  const enqueue = useCallback((msg, kind, incoming, urgent = false, group = null) => {
    if (!msg) return;
    const id = ++nextId.current;
    const now = performance.now();
    setItems(current => {
      const same = current.find(t => t.kind === kind && t.incoming === incoming &&
        (incoming ? now - t.started < 1400 && t.group === group : t.msg === msg));
      if (same) return current.map(t => t === same ? {
        ...t, msg: t.urgent && !urgent ? t.msg : msg, urgent: t.urgent || urgent, count: t.count + 1,
      } : t);
      const next = [...current, { id, msg, kind, incoming, urgent, group, started: now, count: 1 }];
      // Keep new alerts visible. Older priority entries remain in the inbox.
      const alerts = next.filter(t => t.incoming && t.kind === 'err');
      if (alerts.length > 3) return next.filter(t => t !== alerts[0]);
      const regular = next.filter(t => t.kind !== 'err');
      return regular.length > 3 ? next.filter(t => t !== regular[0]) : next;
    });
  }, []);
  const toast = useCallback((msg, kind = 'info') => enqueue(msg, kind, false), [enqueue]);
  const notify = useCallback(n => {
    const priority = n.priority === 'urgent' || n.priority === 'high';
    enqueue(String(n.title || 'Thông báo mới'), priority ? 'err' : 'info', true, n.priority === 'urgent', groupOf(n));
  }, [enqueue]);
  const clear = useCallback(() => setItems([]), []);
  const remove = useCallback(id => setItems(current => current.filter(t => t.id !== id)), []);
  return { toast, notify, clear, viewport: <ToastStack onOpen={onOpen} items={items} remove={remove} /> };
}

function ToastStack({ items, remove, onOpen }) {
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return <div id="toast" aria-live="polite" aria-atomic="false" aria-relevant="additions text">
    {items.map(item =>
      <Toast onOpen={onOpen} key={item.id} item={item} remove={remove} hidden={hidden} />)}
  </div>;
}

function Toast({ item, remove, hidden, onOpen }) {
  const { id, kind, count, msg } = item;
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [closedAt, setClosedAt] = useState(null);
  const closing = closedAt === count;
  const paused = hover || focus || hidden;
  const remaining = useRef(lifetime);
  const persistent = kind === 'err';

  useEffect(() => {
    remaining.current = lifetime;
  }, [count]);

  useEffect(() => {
    if (closing) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const timer = setTimeout(() => remove(id), reduced ? 0 : 190);
      return () => clearTimeout(timer);
    }
    if (paused || persistent) return undefined;
    const started = performance.now();
    const timer = setTimeout(() => setClosedAt(count), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [id, count, paused, persistent, closing, remove]);

  return <div className="toast-slot" data-closing={closing || undefined}>
    <div className="toast-frame">
      <div className={'toast ' + kind} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}>
        <span className="toast-icon" aria-hidden="true"><Icon name={persistent ? 'alert' : kind === 'ok' ? 'check' : 'bell'} size={17} /></span>
        <span className="toast-msg">
          {item.incoming && count > 1 && <strong className="toast-summary">{count} thông báo {persistent ? 'ưu tiên' : 'mới'}</strong>}
          <span className={item.incoming ? 'toast-subject' : undefined}>{msg}</span>
          {item.incoming && onOpen && <button type="button" className="toast-open"
            onClick={() => { if (onOpen()) setClosedAt(count); }}>
            Mở thông báo <Icon name="arrowRight" size={13} />
          </button>}
        </span>
        {!item.incoming && count > 1 && <span className="toast-count" aria-label={count + ' lần'}>×{count}</span>}
        <button type="button" className="icon-btn toast-close" aria-label="Đóng thông báo" onClick={() => setClosedAt(count)}><Icon name="close" size={15} /></button>
        {!persistent && <span key={count} aria-hidden="true" className="toast-progress"
          style={{ animationDuration: lifetime + 'ms', animationPlayState: paused ? 'paused' : 'running' }} />}
      </div>
    </div>
  </div>;
}
