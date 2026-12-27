// NotificationsTab.jsx — trang thong bao day du: loc, tim kiem, danh dau, tuy chon.
import { useMemo, useState } from 'react';
import { Icon } from '../components/icons.jsx';
import { NotificationRow, priorityLabel } from '../components/NotificationCenter.jsx';
import { PageHeader, SectionCard, EmptyState, ErrorState, LoadingState, Tabs, FormField } from '../components/ui.jsx';
import { normText, useSearch } from '../hooks/useSearch.js';

const FILTERS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'unread', label: 'Chưa đọc' },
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

  // `items` KHONG duoc tinh ngoai useMemo: `notif ? notif.items : []` tao mang MOI
  // moi lan render, nen useMemo se tinh lai lien tuc (mat tac dung). Doc trong
  // callback thi deps chi la `notif` (tham chieu on dinh do hook tra ve).
  const items = useMemo(() => (notif ? notif.items : []), [notif]);

  const shown = useMemo(() => {
    const q = normText(query).trim();
    return items.filter((n) => {
      if (filter === 'unread' && n.read_at) return false;
      if (filter !== 'all' && filter !== 'unread' && n.category !== filter) return false;
      if (q && !normText(`${n.title || ''} ${n.body || ''}`).includes(q)) return false;
      return true;
    });
  }, [items, filter, query]);
  const unread = notif ? notif.unread : 0;

  return (
    <div className="page-stack">
      <PageHeader
        updatedAt={notif?.lastSynced} stale={!!notif?.loadError}
        title="Thông báo"
        desc="Theo dõi thay đổi nghiệp vụ, xem thông báo chưa đọc và tùy chỉnh cách nhận."
        meta={(
          <span className="page-meta-line">
            <Icon name="bell" size={13} />
            {notif?.loading && !items.length ? 'Đang tải' : notif?.loadError && !notif.lastSynced ? 'Chưa tải được' : unread ? unread + ' chưa đọc' : '0 chưa đọc'}
            {notif && notif.state === 'live' && <span className="badge mini ok"><i className="badge-dot" />Đã kết nối</span>}
            {notif && notif.state === 'connecting' && <span className="badge mini neutral"><i className="badge-dot" />Đang kết nối…</span>}
            {(notif && (notif.state === 'reconnecting' || notif.state === 'retrying')) && <span className="badge mini warn"><i className="badge-dot" />Đang kết nối lại</span>}
            {notif && notif.state === 'offline' && <span className="badge mini neutral"><i className="badge-dot" />Chưa kết nối trực tiếp</span>}
            {notif && notif.state === 'expired' && <span className="badge mini err"><i className="badge-dot" />Phiên hết hiệu lực</span>}
          </span>
        )}
        actions={(
          <>
            <button type="button" className="btn ghost small" onClick={() => notif?.reload?.()} disabled={!notif || notif.loading} aria-busy={notif?.loading || undefined}>
              <Icon name="refresh" size={14} />{notif?.loading ? 'Đang tải…' : 'Tải lại'}
            </button>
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
        <Tabs items={FILTERS} value={filter} onChange={setFilter} ariaLabel="Lọc thông báo" panelId="notif-list" />
        <div id="notif-list" role="tabpanel" aria-labelledby={`notif-list-tab-${filter}`} className="workspace-tab-panel">
          {notif?.loadError && <ErrorState error={notif.loadError} onRetry={notif.reload} />}
          {notif?.loading && !items.length ? <LoadingState label="Đang tải thông báo…" /> : !shown.length && !notif?.loadError ? (
            <EmptyState title="Không có thông báo"
              hint={query.trim() ? 'Không tìm thấy thông báo khớp với từ khóa.' : filter === 'unread' ? 'Bạn đã đọc hết thông báo.' : 'Chưa có thông báo trong mục này.'}
              icon="bell" />
          ) : shown.length > 0 && (
            <ul className="notif-list full">
              {shown.map((n) => (
                <NotificationRow key={n.id} n={n}
                  flash={notif.lastEvent && notif.lastEvent.id === n.id ? notif.lastEvent.at : null}
                  onOpen={(x) => { if (!x.read_at) notif.markRead(x.id); if (x.link) onNotificationNavigate?.(x.link, x); }}
                  onRead={(id) => notif.markRead(id)}
                  onRemove={async (id) => { if (await notif.remove(id)) toast?.('Đã xóa thông báo', 'ok'); }} />
              ))}
            </ul>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
