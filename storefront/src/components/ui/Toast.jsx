// components/ui/Toast.jsx — B4 Toast: hang doi, role="status", tu dong dong, nut dong
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {createPortal} from 'react-dom';
import Icon from './Icon.jsx';

const ToastCtx = createContext(null);

const ICONS = { success: 'check', error: 'alert', info: 'info' };

export function ToastProvider({ children, defaultDuration = 4000 }) {
  const [items, setItems] = useState([]);
  const [host,setHost] = useState(null);
  useEffect(() => {
    const change = e => setHost(e.detail);
    document.addEventListener('bizops-toast-host',change);
    return () => document.removeEventListener('bizops-toast-host',change);
  },[]);
  const seq = useRef(0);
  // Timer tu dong dong phai duoc huy khi provider unmount, neu khong se ro ri
  // timer va goi setState tren component da bi go (React StrictMode remount).
  const timers = useRef(new Map());
  useEffect(() => {
    const map = timers.current;
    return () => { map.forEach((t) => clearTimeout(t)); map.clear(); };
  }, []);

  const dismiss = useCallback((id) => {
    const t = timers.current.get(id);
    if (t) { clearTimeout(t); timers.current.delete(id); }
    setItems((x) => x.filter((i) => i.id !== id));
  }, []);

  const push = useCallback((message, opts = {}) => {
    const id = ++seq.current;
    const duration = opts.duration ?? defaultDuration;
    setItems((t) => [...t.filter(item => item.action), { id, message, tone: opts.tone || 'info', action: opts.action || null }]);
    if (duration > 0) timers.current.set(id, setTimeout(() => dismiss(id), duration));
    return id;
  }, [dismiss, defaultDuration]);

  // API la OBJECT (toast.success / .error / .info / .push).
  // Truoc day ham duoc gan thuoc tinh (`fn.push = ...`) de vua goi duoc vua co
  // method; React coi gia tri tao trong render la BAT BIEN nen pattern do bi
  // bao loi (react-hooks/immutability). Nay la object thuan, va cac call site
  // goi truc tiep `toast('...')` da doi sang `toast.success('...')`.
  const api = useMemo(() => ({
    push,
    dismiss,
    success: (m, o) => push(m, { ...(o || {}), tone: 'success' }),
    error: (m, o) => push(m, { ...(o || {}), tone: 'error', duration: (o?.duration ?? 6000) }),
    info: (m, o) => push(m, { ...(o || {}), tone: 'info' }),
  }), [push, dismiss]);

  return (
    <ToastCtx.Provider value={api}>
      {children}
      {createPortal(<div className="toast-stack" role="status" aria-live="polite" aria-atomic="false">
        {items.slice(host ? -1 : -2).map((t) => (
          <div key={t.id} className={'toast toast-' + t.tone}>
            <Icon name={ICONS[t.tone] || 'info'} size={18} className="toast-ico" />
            <span className="toast-msg">{t.message}</span>
            {t.action ? (
              <button type="button" className="toast-action" onClick={() => { t.action.onClick(); dismiss(t.id); }}>
                {t.action.label}
              </button>
            ) : null}
            <button type="button" className="toast-close" aria-label="Đóng thông báo" onClick={() => dismiss(t.id)}>
              <Icon name="close" size={16} />
            </button>
          </div>
        ))}
      </div>,host || document.getElementById('root'))}
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error('useToast phai nam trong <ToastProvider>');
  return ctx;
}

export default ToastProvider;
