import { useState, useSyncExternalStore } from 'react';

const REJECTED_BEFORE_COMMIT = new Set(['VALIDATION', 'FORBIDDEN', 'NOT_FOUND', 'RATE_LIMITED', 'STOCK_SHORTAGE', 'APPROVAL_REQUIRED']);

// Tab-local recovery only. Never persist an API path, bank reference, customer name,
// account details, arbitrary request body or response. Restoring never sends a request.
const recoveryKey = 'bizops.pending.v1';
function recoverable(operation, payload) {
  if (operation === 'finance-reconciliation' && ['match','allocate-held','refund-held','reconcile'].includes(payload?.kind) &&
      Number.isSafeInteger(payload.started)) return { kind:payload.kind, started:payload.started };
  if (operation === 'ai-review' && ['takeover','work','orchestrate','reconcile'].includes(payload?.kind) &&
      Number.isSafeInteger(payload.started)) return { kind:payload.kind, started:payload.started };
  if (!payload || typeof payload.idem !== 'string' || !/^[a-z0-9-]{8,100}$/i.test(payload.idem)) return null;
  const { idem, id, custId, debtId, expenseId, amt, method } = payload;
  const validId = value => /^[1-9]\d{0,18}$/.test(String(value)) &&
    (typeof value === 'string' || Number.isSafeInteger(value));
  if (operation === 'refund' && validId(id)) return { id, idem };
  if (operation === 'payment' && validId(amt) && ['cash','bank','ewallet'].includes(method)) {
    if (validId(expenseId) && debtId == null) return { expenseId, amt, method, idem };
    if (validId(debtId) && expenseId == null) return { debtId, amt, method, idem };
  }
  if (!Array.isArray(payload.items) || !payload.items.length || !payload.items.every(line =>
    typeof line?.sku === 'string' && line.sku.length && Number.isSafeInteger(line.qty) && line.qty > 0)) return null;
  const items = payload.items.map(({sku, qty}) => ({sku, qty}));
  if (operation === 'order' && validId(custId)) return { custId, custLabel: '#' + custId, items, idem };
  if (operation === 'po-receipt' && validId(id)) return { id, code: '#' + id, items, idem };
  return null;
}

export function createUnconfirmedRequests() {
  const records = new Map();
  const subscribers = new Set();
  let owner = null;
  function emitChange() {
    if (owner) {
      try {
        const entries = [];
        for (const [name, record] of records) {
          const payload = recoverable(name, record.payload);
          if (payload) entries.push([name, payload]);
        }
        if (entries.length) sessionStorage.setItem(recoveryKey, JSON.stringify({ owner, entries }));
        else sessionStorage.removeItem(recoveryKey);
      } catch { /* Memory remains authoritative for this tab when storage is disabled. */ }
    }
    subscribers.forEach(listener => listener());
  }
  return {
    bind(actor, session) {
      const next = actor?.id != null && session ? JSON.stringify([actor.id, actor.role, actor.dept_code, session]) : null;
      if (next && next === owner) return;
      records.clear();
      owner = next;
      try {
        const saved = JSON.parse(sessionStorage.getItem(recoveryKey));
        if (owner && saved?.owner === owner) {
          for (const [name, value] of saved.entries) {
            const payload = recoverable(name, value);
            if (payload) records.set(name, { payload, sending:false });
          }
        } else sessionStorage.removeItem(recoveryKey);
      } catch { records.clear(); }
      emitChange();
    },
    get: (operation) => records.get(operation) || null,
    set(operation, record) { records.set(operation, record); emitChange(); },
    clear() { records.clear(); emitChange(); owner = null; },
    delete(operation) { records.delete(operation); emitChange(); },
    subscribe(listener) { subscribers.add(listener); return () => subscribers.delete(listener); },
  };
}

// Preserve the first attempt until the server confirms it.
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
