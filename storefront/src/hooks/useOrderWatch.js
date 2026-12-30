import {useEffect, useRef, useState} from 'react';

export function ongoing(order) {
  if (order?.held_amount > 0 || order?.refund_queued > 0) return true;
  if (!order || order.timeline?.cancelled || order.timeline?.complete) return false;
  if (['cancelled','rejected','closed','refunded'].includes(order.status) ||
      ['cancelled','rejected'].includes(order.fulfillment_status) || order.payment_status === 'refunded') return false;
  if (order.status === 'done' && !order.fulfillment_status && !order.payment_status) return false;
  const delivered = order.fulfillment_status === 'delivered' || order.shipment?.status === 'done';
  return !(delivered && order.payment_status === 'paid');
}

// Never retain contact information in the scheduler. Only successful reads
// enable it, and caller-owned requests are cancelled on identity/route change.
export default function useOrderWatch({enabled, busy, updated, failed, refresh}) {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const callback = useRef(refresh);
  useEffect(() => { callback.current = refresh; });
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine !== false);
    window.addEventListener('online',sync);
    window.addEventListener('offline',sync);
    return () => {
      window.removeEventListener('online',sync);
      window.removeEventListener('offline',sync);
    };
  },[]);
  useEffect(() => {
    if (!enabled || busy || !updated || !online) return;
    const due = failed?.until || updated + 60000;
    let timer;
    function schedule() {
      clearTimeout(timer);
      if (!document.hidden && navigator.onLine !== false) {
        timer = setTimeout(() => {
          if (!document.hidden && navigator.onLine !== false) callback.current();
        }, Math.max(500, due - Date.now()));
      }
    }
    schedule();
    document.addEventListener('visibilitychange',schedule);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange',schedule); };
  },[enabled, busy, updated, failed, online]);
  const label = !online ? 'Ngoại tuyến · dữ liệu có thể cũ' : busy ? 'Đang cập nhật' : failed ? 'Dữ liệu cũ' : 'Đã cập nhật';
  return {online, label: updated ? label + ' · ' + new Date(updated).toLocaleTimeString('vi-VN') : ''};
}

export function retryWindow(previous, error) {
  const failures = (previous?.failures || 0) + 1;
  const seconds = Math.max(Number(error.retryAfter) || 0, Math.min(600, 60 * 2 ** Math.min(4,failures)));
  return {failures, until: Date.now() + seconds * 1000};
}
