import { useState, useSyncExternalStore } from 'react';

const REJECTED_BEFORE_COMMIT = new Set(['VALIDATION', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED', 'STOCK_SHORTAGE']);

export function createUnconfirmedRequests() {
  const records = new Map();
  const subscribers = new Set();
  const emitChange = () => subscribers.forEach((listener) => listener());
  return {
    get: (operation) => records.get(operation) || null,
    set(operation, record) { records.set(operation, record); emitChange(); },
    clear() { records.clear(); emitChange(); },
    delete(operation) { records.delete(operation); emitChange(); },
    subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener); },
  };
}

// Keep the original payload and idempotency key in memory until the server confirms it.
export function useUnconfirmedRequest(requests, operation) {
  const [store] = useState(() => requests || createUnconfirmedRequests());
  const record = useSyncExternalStore(store.subscribe, () => store.get(operation));

  async function submit(payload, send, rejected = error => REJECTED_BEFORE_COMMIT.has(error?.code)) {
    const previous = store.get(operation);
    if (previous?.sending) throw Object.assign(new Error('Thao tác đang được xử lý.'), { code: 'OPERATION_IN_PROGRESS' });
    const original = previous?.payload || payload;
    const current = { payload: original, sending: true };
    store.set(operation, current);

    function clear() {
      if (store.get(operation) === current) store.delete(operation);
    }

    try {
      const result = await send(original);
      clear();
      return result;
    } catch (error) {
      if (!previous && rejected(error)) clear();
      else if (store.get(operation) === current) store.set(operation, { payload: original, sending: false });
      throw error;
    }
  }

  return { pending: record?.payload, sending: record?.sending, submit, clear: () => store.delete(operation) };
}
