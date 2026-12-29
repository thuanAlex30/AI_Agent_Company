// NotificationsTab.jsx — trang thong bao day du: loc, tim kiem, danh dau, tuy chon.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon } from '../components/icons.jsx';
import { NotificationList, priorityLabel } from '../components/NotificationCenter.jsx';
import { PageHeader, RefreshButton, SectionCard, EmptyState, ErrorState, LoadingState, Tabs, FormField } from '../components/ui.jsx';
import { useSearch } from '../hooks/useSearch.js';

const FILTERS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'unread', label: 'Chưa đọc' },
  { id: 'read', label: 'Đã đọc' },
  { id: 'approval', label: 'Phê duyệt' },
  { id: 'order', label: 'Đơn hàng' },
  { id: 'inventory', label: 'Kho vận' },
  { id: 'cskh', label: 'CSKH' },
  { id: 'hr', label: 'Nhân sự' },
  { id: 'system', label: 'Hệ thống' },
];

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

export default function NotificationsTab({ notif, toast, onNotificationNavigate }) {
  const [filter, setFilter] = useState('all');
  const [prefsOpen, setPrefsOpen] = useState(false);
  const query = useSearch() || '';
  const prefs = notif ? notif.prefs : [];

  const [priority, setPriority] = useState('');
  const [since, setSince] = useState('');
  const [history, setHistory] = useState(null);
  const [retry, setRetry] = useState(0);
  const [before, setBefore] = useState(null);
  const generation = useRef(0);
  const params = new URLSearchParams({ limit: '31', sort: 'id' });
  if (filter === 'read' || filter === 'unread') params.set(filter, '1');
  else if (filter !== 'all') params.set('category', filter);
  if (query.trim()) params.set('q', query.trim());
  if (priority) params.set('priority', priority);
  if (since) params.set('since', since + 'T00:00:00+07:00');
  const key = params.toString();
  const items = notif?.items || [];
  const active = history?.key === key ? history : null;
  const shown = active?.rows || [];
  if (before && before.key !== key) setBefore(null);
  const cursor = before?.key === key ? before.id : null;
  // Treat inbox changes as a request for a fresh head, not a replay of every old page.
  const snapshot = notif?.lastSynced;
  const stamp = String(snapshot) + '/' + String(notif?.lastEvent?.id) + '/' + String(notif?.unread);
  useEffect(() => {
    const controller = new AbortController();
    const id = ++generation.current;
    const timer = setTimeout(async () => {
      const next = cursor && before?.stamp === stamp;
      try {
        const results = await api('/api/notifications?' + key + (next ? '&before=' + cursor : ''), { signal: controller.signal });
        if (id !== generation.current || controller.signal.aborted) return;
        const page = results.slice(0, 30);
        setHistory(old => {
          const prev = old?.key === key ? old : null;
          const tail = prev && prev.snapshot === snapshot && !next && prev.extended && page.length && results.length > 30 ?
            prev.rows.filter(n => n.id < page.at(-1).id) : [];
          const rows = next ? [...(prev?.rows || []), ...page] : [...page, ...tail];
          return { key, rows: [...new Map(rows.map(n => [n.id, n])).values()],
            more: tail.length ? prev.more : results.length > 30, extended: !!next || !!tail.length, stamp, snapshot };
        });
      } catch (error) {
        if (!controller.signal.aborted && id === generation.current)
          setHistory(old => ({ ...(old?.key === key ? old : { rows: [] }), key, error }));
      }
    }, query ? 240 : 80);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, query, stamp, retry, cursor, before, snapshot]);
  async function readOne(id) {
    if (!await notif.markRead(id)) return;
    setHistory(old => old && ({ ...old, rows: old.rows.map(n => n.id === id ? { ...n, read_at: new Date().toISOString() } : n)
      .filter(n => filter !== 'unread' || !n.read_at) }));
  }
  const unread = notif ? notif.unread : 0;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Trung tâm cập nhật"
        updatedAt={notif?.lastSynced} stale={!!notif?.loadError}
        title="Thông báo"
        desc="Theo dõi thay đổi nghiệp vụ, xem thông báo chưa đọc và tùy chỉnh cách nhận."
        meta={(
          <span className="page-meta-line">
            <Icon name="bell" size={13} />
            {notif?.loading && !items.length ? 'Đang tải' : notif?.loadError && !notif.lastSynced ? 'Chưa tải được' : unread ? unread + ' chưa đọc' : '0 chưa đọc'}
            {notif?.state === 'live' && (notif.loadError
              ? <span className="badge mini warn" role="status">Đã kết nối · Lịch sử chưa đồng bộ</span>
              : <span className="badge mini ok"><i className="badge-dot" />Đã kết nối</span>)}
            {notif && notif.state === 'connecting' && <span className="badge mini neutral"><i className="badge-dot" />Đang kết nối…</span>}
            {(notif && (notif.state === 'reconnecting' || notif.state === 'retrying')) && <span className="badge mini warn"><i className="badge-dot" />Đang kết nối lại</span>}
            {notif && notif.state === 'offline' && <span className="badge mini neutral"><i className="badge-dot" />Chưa kết nối trực tiếp</span>}
            {notif && notif.state === 'expired' && <span className="badge mini err"><i className="badge-dot" />Phiên hết hiệu lực</span>}
          </span>
        )}
        actions={(
          <>
            <RefreshButton onRefresh={notif?.reload} busy={notif?.loading} disabled={!notif} />
            <button type="button" className="btn ghost small" onClick={() => setPrefsOpen((v) => !v)} aria-expanded={prefsOpen} aria-controls={prefsOpen ? 'notification-preferences' : undefined}>
              <Icon name="filter" size={14} />Tùy chọn nhận
            </button>
            <button type="button" className="btn small" disabled={!unread} onClick={() => notif.markAllRead()}>
              <Icon name="check" size={14} />Đánh dấu tất cả đã đọc
            </button>
          </>
        )}
      />

      {prefsOpen && (
        <SectionCard id="notification-preferences" title="Tùy chọn nhận thông báo">
          {notif?.prefsError && <ErrorState error={notif.prefsError} onRetry={notif.loadPrefs} />}
          {!notif?.prefsError && !prefs.length && <EmptyState title="Chưa có tùy chọn thông báo" icon="bell" />}
          <div className="prefs-grid">
            {prefs.map((p) => (
              <div className="pref-row" key={p.category}>
                <span className="pref-name">{p.label}</span>
                <label className="pref-check">
                  <input type="checkbox" aria-label={`Nhận thông báo ${p.label}`} checked={p.enabled !== false}
                    onChange={(e) => notif.savePref({ category: p.category, enabled: e.target.checked })} />
                  Nhận
                </label>
                <label className="pref-check">
                  <input type="checkbox" aria-label={`Âm thanh thông báo ${p.label}`} checked={!!p.sound}
                    onChange={(e) => notif.savePref({ category: p.category, sound: e.target.checked })} />
                  Âm thanh
                </label>
                <label className="pref-check">
                  <input type="checkbox" aria-label={`Hiện thông báo nổi ${p.label}`} checked={p.toast !== false}
                    onChange={(e) => notif.savePref({ category: p.category, toast: e.target.checked })} />
                  Hiện nổi
                </label>
                <FormField label="Ưu tiên tối thiểu" htmlFor={'prio-' + p.category}>
                  <select id={'prio-' + p.category} className="input" value={p.min_priority || 'low'}
                    aria-label={`Ưu tiên tối thiểu cho ${p.label}`}
                    onChange={(e) => notif.savePref({ category: p.category, min_priority: e.target.value })}>
                    {PRIORITIES.map((pr) => <option key={pr} value={pr}>{priorityLabel(pr)}</option>)}
                  </select>
                </FormField>
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      <SectionCard dense>
        <div className="tbl-tools">
          <FormField label="Mức ưu tiên"><select className="record-select" value={priority} onChange={e => setPriority(e.target.value)}>
            <option value="">Mọi mức</option>
            {PRIORITIES.map(p => <option key={p} value={p}>{priorityLabel(p)}</option>)}
          </select></FormField>
          <FormField label="Từ ngày"><input className="input" type="date" value={since} onChange={e => setSince(e.target.value)} /></FormField>
          {(priority || since || filter !== 'all') && <button type="button" className="btn small ghost" onClick={() => { setPriority(''); setSince(''); setFilter('all'); }}>Xóa bộ lọc</button>}
        </div>
        <Tabs items={FILTERS} value={filter} onChange={setFilter} ariaLabel="Lọc thông báo" panelId="notif-list" />
        <div id="notif-list" role="tabpanel" aria-labelledby={`notif-list-tab-${filter}`} className="workspace-tab-panel">
          {notif?.loadError && <ErrorState error={notif.loadError} onRetry={notif.reload} />}
          {active?.error && <ErrorState error={active.error} onRetry={() => setRetry(r => r + 1)} />}
          {!active ? <LoadingState label="Đang tải thông báo…" /> : !shown.length && !notif?.loadError && !active.error ? (
            <EmptyState title="Không có thông báo"
              hint={query.trim() ? 'Không tìm thấy thông báo khớp với từ khóa.' : filter === 'unread' ? 'Bạn đã đọc hết thông báo.' : 'Chưa có thông báo trong mục này.'}
              icon="bell" />
          ) : shown.length > 0 && (
            <NotificationList key={filter + ':' + query} items={shown} lastEvent={notif.lastEvent}
              onOpen={(x) => { if (!x.read_at) readOne(x.id); if (x.link) onNotificationNavigate?.(x.link, x); }}
              onRead={readOne}
              onRemove={async (id) => { if (await notif.remove(id)) { setHistory(old => old && ({ ...old, rows: old.rows.filter(n => n.id !== id) })); toast?.('Đã xóa thông báo', 'ok'); } }} />
          )}
          {active?.more && shown.length > 0 && <button className="btn ghost" type="button"
            onClick={() => setBefore({ key, id: shown.at(-1).id, stamp })}>Tải thêm thông báo</button>}
        </div>
      </SectionCard>
    </div>
  );
}
