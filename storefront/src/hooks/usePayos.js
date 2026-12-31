import {useEffect, useRef, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {PAYOS_PATH, payosConfig, payosCreate, validPayosRef} from '../services/payos.js';

export function usePayosMode(enabled = true) {
  const [mode, setMode] = useState(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const {signal} = controller;
    payosConfig(signal).then(result => {
      if (!signal.aborted) setMode(result?.mode ?? 'off');
    }, () => {
      if (!signal.aborted) setMode('off');
    });
    return () => controller.abort();
  }, [enabled]);
  return enabled ? mode : null;
}

export function useCreatePayos({token, replace = false} = {}) {
  const navigate = useNavigate();
  const attempt = useRef(null);
  const active = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => active.current?.abort(), []);

  async function start(body) {
    if (active.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const key = JSON.stringify(body);
      if (attempt.current?.key !== key) {
        attempt.current = {key, requestId: crypto.randomUUID()};
      }
      const result = await payosCreate({...body, requestId: attempt.current.requestId}, {signal, token});
      if (!validPayosRef(result?.ref)) throw Error();
      if (!signal.aborted) navigate(PAYOS_PATH + '?ref=' + encodeURIComponent(result.ref), {replace});
    } catch (err) {
      if (!signal.aborted) {
        setError(err.status === 409 ? 'Số tiền hoặc trạng thái đã thay đổi. Hãy cập nhật rồi thử lại.'
          : 'Chưa thể mở phiên payOS. Vui lòng thử lại.');
      }
    } finally {
      if (!signal.aborted) setBusy(false);
      active.current = null;
    }
  }

  return {start, busy, error};
}
