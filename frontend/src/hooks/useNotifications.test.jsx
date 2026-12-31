// useNotifications.test.jsx — kenh realtime: ket noi, chong trung, reconnect,
// dong ket noi khi unmount, khong lam mat du lieu nguoi dung dang nhap.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { useState } from 'react';
import { useNotifications } from './useNotifications.js';
import { mockFetch, okBody } from '../test/mockFetch.js';

class FakeEventSource {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.listeners = {};
    this.closed = false;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
  removeEventListener(name, fn) { this.listeners[name] = this.listeners[name].filter((x) => x !== fn); }
  emit(name, data) { for (const fn of this.listeners[name] || []) fn({ data: JSON.stringify(data) }); }
  error() { if (this.onerror) this.onerror(new Event('error')); }
  close() { this.closed = true; }
}

class FakeBroadcastChannel {
  static instances = [];
  constructor(name) { this.name = name; this.listeners = []; FakeBroadcastChannel.instances.push(this); }
  addEventListener(name, fn) { if (name === 'message') this.listeners.push(fn); }
  removeEventListener(name, fn) { this.listeners = this.listeners.filter((x) => x !== fn); }
  // Tab gui KHONG nhan lai message cua chinh no (dung hanh vi BroadcastChannel).
  postMessage(data) {
    for (const ch of FakeBroadcastChannel.instances) {
      if (ch === this) continue;
      for (const h of ch.listeners) h({ data });
    }
  }
  close() {}
}

/** Gia lap 1 tab KHAC phat message dong bo. */
function emitFromOtherTab(data) {
  const ch = FakeBroadcastChannel.instances[0];
  if (ch) for (const h of ch.listeners) h({ data });
}

/** Harness: hook + o input de kiem tra du lieu form khong bi mat khi co thong bao. */
function Harness({ enabled = true, onNotify, identity = '' }) {
  const notif = useNotifications({ enabled, onNotify, identity });
  const [text, setText] = useState('');
  return (
    <div>
      <span data-testid="unread">{notif.unread}</span>
      <span data-testid="state">{notif.state}</span>
      <span data-testid="synced">{notif.lastSynced}</span>
      <span data-testid="count">{notif.items.length}</span>
      <span data-testid="ids">{notif.items.map((n) => n.id).join(',')}</span>
      <input aria-label="ghi chu" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={() => notif.markRead(101)}>doc</button>
      <button type="button" onClick={() => notif.markAllRead()}>doc-het</button>
      <button type="button" onClick={() => { notif.reload(); }}>tai-lai</button>
    </div>
  );
}

const N = (id, over = {}) => ({
  id, event_type: 'approval.created', category: 'approval', priority: 'normal',
  title: 'TB ' + id, body: null, link: '/approvals', read_at: null,
  created_at: new Date().toISOString(), ...over,
});

function allRoutes(rows = [], unread = 0, over = {}) {
  return {
    '/api/notifications?limit=30': () => ({ body: okBody(rows) }),
    '/api/notifications/unread-count': () => ({ body: okBody({ unread }) }),
    '/api/notifications/preferences': () => ({ body: okBody([]) }),
    '/api/notifications/101/read': () => ({ body: okBody({ id: 101, read: true }) }),
    '/api/notifications/read-all': () => ({ body: okBody({ marked: 1 }) }),
    ...over,
  };
}

/** So sánh an toàn: textContent luôn là string. */
const txt = (id) => screen.getByTestId(id).textContent;

let fetchMock;
beforeEach(() => {
  FakeEventSource.instances = [];
  FakeBroadcastChannel.instances = [];
  globalThis.EventSource = FakeEventSource;
  window.BroadcastChannel = FakeBroadcastChannel;
  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
  fetchMock = mockFetch(allRoutes());
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('useNotifications — ket noi realtime', () => {
  it('distinguishes adjacent BIGINT events across a replay boundary', async () => {
    const onNotify = vi.fn();
    render(<Harness onNotify={onNotify} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => {
      es.emit('ready', { through:'9007199254740992', unread:0 });
      es.emit('notification', N('9007199254740992'));
      es.emit('notification', N('9007199254740993'));
      es.emit('notification', N('9007199254740993'));
    });
    expect(onNotify).toHaveBeenCalledTimes(1);
    expect(txt('ids')).toContain('9007199254740993');
  });
  it('mo 1 ket noi SSE toi dung endpoint va bao live', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(FakeEventSource.instances[0].url).toBe('/api/notifications/stream');
    act(() => FakeEventSource.instances[0].emit('ready', { unread: 3 }));
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('live'));
    expect(screen.getByTestId('unread').textContent).toBe('3');
  });

  it('khong ket noi khi chua dang nhap (enabled=false)', async () => {
    render(<Harness enabled={false} />);
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('idle'));
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('nhan thong bao moi: tang badge + gọi onNotify', async () => {
    const onNotify = vi.fn();
    render(<Harness onNotify={onNotify} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    act(() => es.emit('notification', N(101)));
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('1'));
    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(onNotify).toHaveBeenCalledTimes(1);
  });

  it('chong trung: cung 1 thong bao day 2 lan (reconnect/retry) chi tinh 1', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    act(() => es.emit('notification', N(101)));
    act(() => es.emit('notification', N(101)));
    await waitFor(() => expect(txt('count')).toBe('1'));
    expect(txt('unread')).toBe('1');
  });

  it('thong bao da doc tu server khong lam tang badge', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    act(() => es.emit('notification', N(102, { read_at: new Date().toISOString() })));
    await waitFor(() => expect(txt('count')).toBe('1'));
    expect(txt('unread')).toBe('0');
  });

  it('mat ket noi -> hien "reconnecting" (khong im lang, khong bao online gia)', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    act(() => FakeEventSource.instances[0].emit('ready', { unread: 0 }));
    act(() => FakeEventSource.instances[0].error());
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('reconnecting'));
  });

  it('server bao thu hoi phien -> dong ket noi va xoa du lieu phien cu', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 1 }));
    act(() => es.emit('notification', N(301)));
    act(() => es.emit('session', { reason: 'revoked' }));
    await waitFor(() => expect(es.closed).toBe(true));
    // Phan biet ro: phien het hieu luc KHONG phai dang retry (retrying) va
    // KHONG phai chua ket noi (idle). UI phai hien that trang thai expired.
    expect(screen.getByTestId('state').textContent).toBe('expired');
    // Khong duoc de thong bao cua phien da thu hoi tren man hinh.
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('0'));
    expect(screen.getByTestId('ids').textContent).not.toContain('301');
  });

  it('reconnects after a deploy with its cursor and reloads history without expiring the session', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const previous = FakeEventSource.instances[0];
    act(() => previous.emit('notification', N(31)));
    vi.useFakeTimers();
    act(() => previous.emit('session', { reason: 'shutdown' }));
    expect(previous.closed).toBe(true);
    expect(txt('state')).toBe('reconnecting');
    expect(txt('ids')).toContain('31');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    const current = FakeEventSource.instances[1];
    expect(current.url).toBe('/api/notifications/stream?lastEventId=31');
    mockFetch(allRoutes([N(32)], 2));
    await act(async () => current.emit('ready', { unread: 2 }));
    expect(txt('state')).toBe('live');
    expect(txt('ids')).toContain('32');
  });

  it('V19.3: doi identity (A logout / B login) -> khong thay thong bao cua A', async () => {
    const { rerender } = render(<Harness enabled identity="user-A" />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const esA = FakeEventSource.instances[0];
    act(() => esA.emit('ready', { unread: 0 }));
    act(() => esA.emit('notification', N(900)));
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('1'));

    // Chuyen sang user B: state A phai bi xoa, ket noi A phai dong.
    rerender(<Harness enabled identity="user-B" />);
    await waitFor(() => expect(esA.closed).toBe(true));
    expect(screen.getByTestId('unread').textContent).toBe('0');
    expect(screen.getByTestId('count').textContent).toBe('0');
    expect(screen.getByTestId('ids').textContent).not.toContain('900');

    // Event tu ket noi cu (A) gui muon cung khong duoc ghi vao B.
    act(() => esA.emit('notification', N(901)));
    expect(screen.getByTestId('ids').textContent).not.toContain('901');
    expect(screen.getByTestId('unread').textContent).toBe('0');
  });

  it('V19.3: BroadcastChannel duoc tach theo identity', async () => {
    render(<Harness enabled identity="user-C" />);
    await waitFor(() => expect(FakeBroadcastChannel.instances.length).toBeGreaterThan(0));
    const ch = FakeBroadcastChannel.instances.at(-1);
    expect(ch.name).toContain('user-C');
  });

  it('multi-tab: tab khac danh dau da doc => badge tab nay cung giam', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    act(() => es.emit('notification', N(401)));
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('1'));
    // Gia lap message tu tab khac qua kenh dong bo.
    act(() => { emitFromOtherTab({ type: 'read', id: 401 }); });
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('0'));
  });

  it('multi-tab: nhan cung su kien read 2 lan -> badge khong giam 2 lan', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    act(() => es.emit('notification', N(405)));
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('1'));
    act(() => { emitFromOtherTab({ type: 'read', id: 405 }); });
    act(() => { emitFromOtherTab({ type: 'read', id: 405 }); }); // trung lap
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('0'));
  });

  it('seen id KHONG tang vo han sau nhieu notification', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    // Gui hon nguong 500: bo nho nhan phai gioi han, UI chi giu 100 dong.
    for (let i = 1000; i < 1520; i++) act(() => es.emit('notification', N(i)));
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('100'));
    act(() => es.emit('notification', N(1000))); // id cu da bi cat -> co the nhan lai
    await waitFor(() => expect(screen.getByTestId('ids').textContent).toContain('1000'));
  });

  it('multi-tab: tab khac danh dau tat ca da doc => badge ve 0', async () => {
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    act(() => es.emit('notification', N(402)));
    act(() => es.emit('notification', N(403)));
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('2'));
    act(() => { emitFromOtherTab({ type: 'read-all' }); });
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('0'));
  });

  it('unmount -> dong ket noi (khong memory leak)', async () => {
    const { unmount } = render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    unmount();
    expect(es.closed).toBe(true);
  });

  it('khong tao nhieu ket noi ngoai y muon khi re-render', async () => {
    const { rerender } = render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    rerender(<Harness />);
    rerender(<Harness />);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe('useNotifications — du lieu nguoi dung', () => {
  it('co thong bao moi KHONG lam mat du lieu form dang nhap', async () => {
    const userEvent = (await import('@testing-library/user-event')).default;
    render(<Harness />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('ready', { unread: 0 }));
    const input = screen.getByLabelText('ghi chu');
    await userEvent.type(input, 'dang lam do');
    act(() => es.emit('notification', N(201)));
    await waitFor(() => expect(screen.getByTestId('unread').textContent).toBe('1'));
    expect(input.value).toBe('dang lam do');
  });

  it('nap lai lich su KHONG lam mat thong bao vua nhan qua realtime', async () => {
    // API chi tra ve 1 dong cu; realtime day them 1 dong moi chua co trong API.
    fetchMock = mockFetch(allRoutes([N(301)], 1));
    render(<Harness />);
    await waitFor(() => expect(txt('count')).toBe('1'));
    const es = FakeEventSource.instances[0];
    act(() => es.emit('notification', N(399)));
    await waitFor(() => expect(txt('count')).toBe('2'));
    // Bam "tai-lai" (vd sau reconnect): API van tra danh sach cu.
    await act(async () => { screen.getByRole('button', { name: 'tai-lai' }).click(); });
    await waitFor(() => expect(txt('count')).toBe('2')); // thong bao moi phai con
  });

  it('nap lich su tu API khi khoi tao (nguon su that sau reconnect)', async () => {
    fetchMock = mockFetch(allRoutes([N(301), N(302)], 2));
    render(<Harness />);
    await waitFor(() => expect(txt('count')).toBe('2'));
    expect(txt('unread')).toBe('2');
  });

  it('markRead giam badge ngay (optimistic) va goi API', async () => {
    fetchMock = mockFetch(allRoutes([N(101)], 1));
    render(<Harness />);
    await waitFor(() => expect(txt('unread')).toBe('1'));
    await act(async () => { screen.getByRole('button', { name: 'doc' }).click(); });
    await waitFor(() => expect(txt('unread')).toBe('0'));
    expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/notifications/101/read')).toBe(true);
  });

  it('markAllRead dua badge ve 0', async () => {
    fetchMock = mockFetch(allRoutes([N(401), N(402)], 2));
    render(<Harness />);
    await waitFor(() => expect(txt('unread')).toBe('2'));
    await act(async () => { screen.getByRole('button', { name: 'doc-het' }).click(); });
    await waitFor(() => expect(txt('unread')).toBe('0'));
  });

  it('API loi khi markRead -> hoan tac (badge khong mat trang thai that)', async () => {
    fetchMock = mockFetch(allRoutes([N(101)], 1, {
      '/api/notifications/101/read': () => ({ status: 500, body: { ok: false, error: { code: 'INTERNAL', message: 'loi' } } }),
    }));
    render(<Harness />);
    await waitFor(() => expect(txt('unread')).toBe('1'));
    await act(async () => { screen.getByRole('button', { name: 'doc' }).click(); });
    await waitFor(() => expect(txt('unread')).toBe('1'));
  });

  it('deduplicates an in-flight read and checks server state after a lost response', async () => {
    let respond;
    let committed = false;
    const result = new Promise(resolve => { respond = resolve; });
    fetchMock = mockFetch(allRoutes([N(101)], 1, {
      '/api/notifications?limit=30': () => ({ body: okBody([N(101, { read_at: committed ? '2026-01-01' : null })]) }),
      '/api/notifications/unread-count': () => ({ body: okBody({ unread: committed ? 0 : 1 }) }),
      '/api/notifications/101/read': () => result,
    }));
    render(<Harness />);
    await waitFor(() => expect(txt('unread')).toBe('1'));
    act(() => {
      const button = screen.getByRole('button', { name: 'doc' });
      button.click();
      button.click();
    });
    const calls = path => fetchMock.mock.calls.filter(([url]) => String(url) === path);
    expect(calls('/api/notifications/101/read')).toHaveLength(1);
    await act(async () => {
      committed = true;
      respond({ status: 500, body: { ok: false, error: { code: 'INTERNAL', message: 'lost response' } } });
    });
    expect(txt('unread')).toBe('0');
    await waitFor(() => expect(calls('/api/notifications/unread-count')).toHaveLength(2));
    expect(txt('unread')).toBe('0');
  });

  it('V194-8: A -> B khi enabled van true -> SSE cu dong, SSE moi mo', async () => {
    const { rerender } = render(<Harness enabled identity="A" />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const esA = FakeEventSource.instances[0];
    rerender(<Harness enabled identity="B" />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(esA.closed).toBe(true);
    expect(FakeEventSource.instances[1].closed).toBe(false);
    expect(FakeEventSource.instances[1].url).toBe('/api/notifications/stream');
  });

  it('V194-9: response reload cua A den sau khi chuyen B -> khong ghi vao B', async () => {
    let resolveA;
    let calls = 0;
    fetchMock = mockFetch({
      '/api/notifications': () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => { resolveA = resolve; });
        }
        return { body: okBody([N(999)]) };
      },
      '/api/notifications/unread-count': () => ({ body: okBody({ unread: calls === 1 ? 1 : 0 }) }),
      '/api/notifications/preferences': () => ({ body: okBody([]) }),
    });
    const { rerender } = render(<Harness enabled identity="A" />);
    await waitFor(() => expect(typeof resolveA).toBe('function'));
    // Chuyen sang B trong luc reload cua A con treo.
    rerender(<Harness enabled identity="B" />);
    await waitFor(() => expect(txt('count')).toBe('1')); // reload cua B -> N(999)
    // Response cua A tro lai muon => khong duoc merge vao B.
    let resolved = false;
    await act(async () => {
      resolveA({ body: okBody([N(111)]) });
      resolved = true;
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(resolved).toBe(true);
    expect(txt('ids')).not.toContain('111');
    expect(txt('ids')).toContain('999');
  });
});

it('keeps the last sync during an outage and removes history when read access is revoked', async () => {
  fetchMock = mockFetch(allRoutes([N(101)], 1));
  render(<Harness />);
  await waitFor(() => expect(txt('count')).toBe('1'));
  const stamp = txt('synced');
  expect(Number(stamp)).toBeGreaterThan(0);
  for (const status of [503, 403]) {
    fetchMock = mockFetch(allRoutes([], 0, {
      '/api/notifications?limit=30': () => ({ status, body: { ok: false, error: { code: status === 403 ? 'FORBIDDEN' : 'INTERNAL' } } }),
    }));
    await act(async () => { screen.getByText('tai-lai').click(); });
    expect(txt('count')).toBe(status === 403 ? '0' : '1');
    expect(txt('unread')).toBe(status === 403 ? '0' : '1');
    expect(txt('synced')).toBe(status === 403 ? '' : stamp);
  }
});
