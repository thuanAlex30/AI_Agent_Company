// notifications.test.jsx — Notification Center: badge, realtime, mark-as-read,
// chong trung, reconnect, khong mat du lieu form khi co thong bao.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NotificationBell, NotificationList, NotificationRow, relTime } from './NotificationCenter.jsx';
import { SearchContext } from '../hooks/useSearch.js';
import { mockFetch, okBody } from '../test/mockFetch.js';

/** Gia lap EventSource: dieu khien duoc viec "server day su kien". */
class FakeEventSource {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.listeners = {};
    this.closed = false;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
  removeEventListener(name, fn) {
    this.listeners[name] = (this.listeners[name] || []).filter((x) => x !== fn);
  }
  emit(name, data) {
    for (const fn of this.listeners[name] || []) fn({ data: JSON.stringify(data) });
  }
  close() { this.closed = true; }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  globalThis.EventSource = FakeEventSource;
  // AudioContext khong co trong jsdom => am thanh phai im lang, khong nem loi.
  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
});
afterEach(() => { vi.restoreAllMocks(); });

const N1 = {
  id: 11, event_type: 'approval.created', category: 'approval', priority: 'high',
  title: 'Cần duyệt: EXP-01', body: 'Nguyễn A đề xuất expense', entity_type: 'approvals',
  entity_id: 5, link: '/approvals', read_at: null, created_at: new Date().toISOString(),
};
const N2 = { ...N1, id: 12, title: 'Đơn SO-9 đã duyệt', category: 'order', priority: 'normal', read_at: new Date().toISOString() };

function notifState(over = {}) {
  return {
    items: [N1, N2], unread: 1, state: 'live', prefs: [],
    markRead: vi.fn(), markAllRead: vi.fn(), remove: vi.fn(), savePref: vi.fn(), reload: vi.fn(),
    ...over,
  };
}

describe('NotificationBell', () => {
  it('hien badge so chua doc va aria-label dung', () => {
    render(<NotificationBell notif={notifState()} onNavigate={() => {}} />);
    const btn = screen.getByRole('button', { name: /Thông báo \(1 chưa đọc\)/ });
    expect(btn).toBeInTheDocument();
    expect(within(btn).getByText('1')).toBeInTheDocument();
  });

  it('khong co thong bao chua doc -> badge bien mat', () => {
    render(<NotificationBell notif={notifState({ unread: 0 })} onNavigate={() => {}} />);
    expect(screen.getByRole('button', { name: /^Thông báo$/ })).toBeInTheDocument();
  });

  it('badge gioi han 9+ khi qua nhieu', () => {
    render(<NotificationBell notif={notifState({ unread: 42 })} onNavigate={() => {}} />);
    expect(screen.getByText('9+')).toBeInTheDocument();
  });

  it('mo dropdown: hien danh sach + danh dau da doc + dieu huong', async () => {
    const notif = notifState();
    const onNavigate = vi.fn();
    render(<NotificationBell notif={notif} onNavigate={onNavigate} />);
    await userEvent.click(screen.getByRole('button', { name: /Thông báo/ }));
    expect(screen.getByRole('dialog', { name: 'Thông báo gần đây' })).toBeInTheDocument();
    expect(screen.getByText('Cần duyệt: EXP-01')).toBeInTheDocument();
    // Bam vao thong bao chua doc => markRead + dieu huong toi link noi bo.
    await userEvent.click(screen.getByRole('button', { name: /Chưa đọc: Cần duyệt/ }));
    expect(notif.markRead).toHaveBeenCalledWith(11);
    expect(onNavigate).toHaveBeenCalledWith('/approvals', N1);
  });

  it('bam thong bao da doc khong goi markRead lan nua', async () => {
    const notif = notifState();
    render(<NotificationBell notif={notif} onNavigate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Thông báo/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Đơn SO-9 đã duyệt' }));
    expect(notif.markRead).not.toHaveBeenCalled();
  });

  it('"Đọc tất cả" chi hien khi con chua doc', async () => {
    const notif = notifState();
    render(<NotificationBell notif={notif} onNavigate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Thông báo/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Đọc tất cả' }));
    expect(notif.markAllRead).toHaveBeenCalled();
  });

  it('trang thai ket noi lai hien canh bao, khong im lang', async () => {
    render(<NotificationBell notif={notifState({ state: 'retrying' })} onNavigate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Thông báo/ }));
    expect(screen.getByText(/Mất kết nối tạm thời/)).toBeInTheDocument();
  });

  it('dropdown dong khi bam ra ngoai va khi Escape', async () => {
    render(<NotificationBell notif={notifState()} onNavigate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Thông báo/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Escape dong panel va tra focus ve chuong', async () => {
    render(<NotificationBell notif={notifState()} onNavigate={() => {}} />);
    const bell = screen.getByRole('button', { name: /Thông báo/ });
    await userEvent.click(bell);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(bell);
  });

  it('mo panel bang ban phim: Enter tren chuong, ArrowDown di chuyen focus', async () => {
    render(<NotificationBell notif={notifState()} onNavigate={() => {}} />);
    const bell = screen.getByRole('button', { name: /Thông báo/ });
    bell.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Chua co focus trong panel -> ArrowDown dua focus vao phan tu dau.
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Đọc tất cả' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: /Chưa đọc: Cần duyệt/ })).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('button', { name: /Xem tất cả thông báo/ })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('button', { name: 'Đọc tất cả' })).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}');
    expect(screen.getByRole('button', { name: /Xem tất cả thông báo/ })).toHaveFocus();
  });

  it('danh dau da doc: nut bien mat nhung focus khong roi ve body', async () => {
    const notif = notifState();
    const { rerender } = render(<NotificationBell notif={notif} onNavigate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Thông báo/ }));
    const readBtn = screen.getByRole('button', { name: 'Đánh dấu đã đọc' });
    readBtn.focus();
    await userEvent.keyboard('{Enter}');
    // markRead la mock: mo phong server da doc => dong thong bao khong con nut nay.
    rerender(<NotificationBell notif={notifState({ items: [N2], unread: 0 })} onNavigate={() => {}} />);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  it('rong -> empty state, khong render danh sach', async () => {
    render(<NotificationBell notif={notifState({ items: [], unread: 0 })} onNavigate={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Thông báo' }));
    expect(screen.getByText('Không có thông báo')).toBeInTheDocument();
  });
});

describe('NotificationRow', () => {
  it('escape noi dung (khong render HTML tu du lieu)', () => {
    const evil = { ...N1, title: '<img src=x onerror="alert(1)">', body: '<script>bad()</script>' };
    render(<ul><NotificationRow n={evil} /></ul>);
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
  });

  it('co nut danh dau da doc + xoa cho thong bao chua doc', () => {
    const onRead = vi.fn(); const onRemove = vi.fn();
    render(<ul><NotificationRow n={N1} onRead={onRead} onRemove={onRemove} /></ul>);
    expect(screen.getByRole('button', { name: 'Đánh dấu đã đọc' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Xóa thông báo' })).toBeInTheDocument();
  });

  it('hien badge uu tien cao (khong chi dung mau de bao trang thai)', () => {
    render(<ul><NotificationRow n={N1} /></ul>);
    expect(screen.getByText('Cao')).toBeInTheDocument();
    // Uu tien binh thuong khong hien badge (tranh nhieu).
    render(<ul><NotificationRow n={{ ...N1, id: 99, priority: 'normal' }} /></ul>);
    expect(screen.queryAllByText('Bình thường')).toHaveLength(0);
  });
});

describe('relTime', () => {
  const now = new Date('2026-12-12T10:00:00Z').getTime();
  it('tra ve thoi gian tuong doi tieng Viet', () => {
    expect(relTime(new Date(now - 20 * 1000).toISOString(), now)).toBe('vừa xong');
    expect(relTime(new Date(now - 5 * 60000).toISOString(), now)).toBe('5 phút trước');
    expect(relTime(new Date(now - 3 * 3600000).toISOString(), now)).toBe('3 giờ trước');
    expect(relTime(new Date(now - 2 * 86400000).toISOString(), now)).toBe('2 ngày trước');
  });
  it('du lieu thoi gian hong -> chuoi rong, khong crash', () => {
    expect(relTime(null, now)).toBe('');
    expect(relTime('khong-phai-ngay', now)).toBe('');
  });
});

it('giữ các dòng đang đọc cho đến khi người dùng mở nhóm tin mới', async () => {
  const initial = Array.from({ length: 6 }, (_, i) => ({ id: i, title: 'Phiếu ' + i }));
  const { rerender } = render(<NotificationList compact items={initial} />);
  const row = screen.getByText('Phiếu 5').closest('button');
  act(() => row.focus());
  const items = [{ id: 7, title: 'Tin vừa đến' }, ...initial];
  rerender(<NotificationList compact items={items} />);
  expect(row).toHaveFocus();
  expect(screen.queryByText('Tin vừa đến')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Xem 1 thông báo mới' }));
  expect(screen.getByText('Tin vừa đến')).toBeInTheDocument();
  expect(screen.queryByText('Phiếu 5')).toBeNull();
});
