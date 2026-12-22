// NotificationsTab.jsx — trang thong bao day du: loc, tim kiem, danh dau, tuy chon.
import { useMemo, useState } from 'react';
import { Icon } from '../components/icons.jsx';
import { NotificationRow, priorityLabel } from '../components/NotificationCenter.jsx';
import { PageHeader, SectionCard, EmptyState, Tabs, FormField } from '../components/ui.jsx';
import { useSearch } from '../hooks/useSearch.js';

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

export default function NotificationsTab({ notif, toast }) {
  const [filter, setFilter] = useState('all');
  const [prefsOpen, setPrefsOpen] = useState(false);
  const query = useSearch() || '';
  const prefs = notif ? notif.prefs : [];

  // `items` KHONG duoc tinh ngoai useMemo: `notif ? notif.items : []` tao mang MOI
  // moi lan render, nen useMemo se tinh lai lien tuc (mat tac dung). Doc trong
  // callback thi deps chi la `notif` (tham chieu on dinh do hook tra ve).
  const items = useMemo(() => (notif ? notif.items : []), [notif]);

  const shown = useMemo(() => {
    const q = String(query || '').trim().toLowerCase();
    return items.filter((n) => {
      if (filter === 'unread' && n.read_at) return false;
      if (filter !== 'all' && filter !== 'unread' && n.category !== filter) return false;
      if (q && !(String(n.title || '') + ' ' + String(n.body || '')).toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, filter, query]);
  const unread = notif ? notif.unread : 0;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Realtime"
        title="Thông báo"
        desc="Thông báo nghiệp vụ theo đúng quyền và phạm vi của bạn, cập nhật tức thời."
        meta={(
          <span className="page-meta-line">
            <Icon name="bell" size={13} />
            {unread ? unread + ' chưa đọc' : 'Đã đọc hết'}
            {notif && notif.state === 'live' && <span className="badge mini ok"><i className="badge-dot" />Realtime</span>}
            {notif && notif.state === 'connecting' && <span className="badge mini neutral"><i className="badge-dot" />Đang kết nối…</span>}
            {(notif && (notif.state === 'reconnecting' || notif.state === 'retrying')) && <span className="badge mini warn"><i className="badge-dot" />Đang kết nối lại</span>}
            {notif && notif.state === 'offline' && <span className="badge mini neutral"><i className="badge-dot" />Chỉ tải lại tay</span>}
            {notif && notif.state === 'expired' && <span className="badge mini danger"><i className="badge-dot" />Phiên hết hiệu lực</span>}
          </span>
        )}
        actions={(
          <>
            <button type="button" className="btn ghost small" onClick={() => setPrefsOpen((v) => !v)} aria-expanded={prefsOpen}>
              <Icon name="filter" size={14} />Tùy chọn nhận
            </button>
            <button type="button" className="btn small" disabled={!unread} onClick={() => notif.markAllRead()}>
              <Icon name="check" size={14} />Đánh dấu tất cả đã đọc
            </button>
          </>
        )}
      />

      {prefsOpen && (
        <SectionCard title="Tùy chọn nhận thông báo" desc="Bật/tắt theo nhóm nghiệp vụ, âm thanh và mức ưu tiên tối thiểu.">
          <div className="prefs-grid">
            {prefs.map((p) => (
              <div className="pref-row" key={p.category}>
                <span className="pref-name">{p.label}</span>
                <label className="pref-check">
                  <input type="checkbox" checked={p.enabled !== false}
                    onChange={(e) => notif.savePref({ category: p.category, enabled: e.target.checked })} />
                  Nhận
                </label>
                <label className="pref-check">
                  <input type="checkbox" checked={!!p.sound}
                    onChange={(e) => notif.savePref({ category: p.category, sound: e.target.checked })} />
                  Âm thanh
                </label>
                <FormField label="Ưu tiên tối thiểu" htmlFor={'prio-' + p.category}>
                  <select id={'prio-' + p.category} value={p.min_priority || 'low'}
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
        <div id="notif-list" role="tabpanel">
          {!shown.length ? (
            <EmptyState title="Không có thông báo"
              hint={filter === 'unread' ? 'Bạn đã đọc hết thông báo.' : 'Thông báo mới sẽ xuất hiện ở đây ngay khi phát sinh.'}
              icon="bell" />
          ) : (
            <ul className="notif-list full">
              {shown.map((n) => (
                <NotificationRow key={n.id} n={n}
                  flash={notif.lastEvent && notif.lastEvent.id === n.id ? notif.lastEvent.at : null}
                  onOpen={(x) => { if (!x.read_at) notif.markRead(x.id); }}
                  onRead={(id) => notif.markRead(id)}
                  onRemove={(id) => { notif.remove(id); toast && toast('Đã xóa thông báo', 'ok'); }} />
              ))}
            </ul>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
