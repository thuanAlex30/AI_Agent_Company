import { useContext, useEffect, useState } from 'react';
import { api } from '../api.js';
import { RecordIntent } from './useWorkspaceValue.js';

// An old notification can reference a record beyond the first server page.
// Fetch only that record, within the same scope. Never change list totals.
export function useLinkedRows(entity, rows, toast, updatedAt) {
  const intent = useContext(RecordIntent);
  const [extra, setExtra] = useState(null);
  const id = intent?.entity === entity ? intent.id : null;
  const missing = !!id && !!rows && !rows.some(row => String(row.id) === id);
  useEffect(() => {
    if (!missing || (extra?.intent === intent && extra.updatedAt === updatedAt)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    api('/api/workspace/records/' + entity + '/' + encodeURIComponent(id), { signal })
      .then(row => {
        if (signal.aborted) return;
        if (!row || String(row.id) !== id) throw new Error('invalid record');
        setExtra({ row, intent, updatedAt });
      })
      .catch(error => {
        if (signal.aborted) return;
        toast?.([403,404].includes(error.status) ? 'Bản ghi không còn trong phạm vi truy cập.' : 'Chưa tải được bản ghi. Hãy mở lại thông báo.', 'err');
        intent.consume?.();
      });
    return () => controller.abort();
  }, [entity, id, intent, missing, toast, extra, updatedAt]);
  if (!rows || !extra || extra.updatedAt !== updatedAt || (id && extra.intent !== intent) ||
      rows.some(row => String(row.id) === String(extra.row.id))) return rows;
  return [extra.row, ...rows];
}
