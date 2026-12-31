// useNotifications.js — kenh realtime cua Notification Center.
//
// Dung EventSource (SSE) thay vi socket: xem backend/src/common/notify-hub.js.
// Nguyen tac:
//   - 1 ket noi / tab. Khong tao lai khi React render lai (deps on dinh).
//   - EventSource tu reconnect; khi mo lai, trinh duyet gui Last-Event-ID =>
//     backend phat lai thong bao bi lo (khong mat du lieu khi offline).
//   - Chong trung o client bang id (Set) => badge khong nhay 2 lan.
//   - Dong ket noi khi unmount/logout (khong memory leak, khong listener lap).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, resetSession } from '../api.js';
import { friendlyErr } from './useApi.js';

const MAX_KEEP = 100;
// Preserve the database cursor exactly, including when EventSource returns it as text.
function cursor(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) return 0;
  const n = BigInt(value);
  if (n > 9223372036854775807n) return 0;
  return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : value;
}
const newer = (a, b) => BigInt(cursor(a)) > BigInt(cursor(b));
// Gioi han bo nho danh dau id da thay: tab mo hang gio van khong phinh vo han.
// 500 id du xa hon MAX_KEEP (100 dong hien thi) nen van chong trung hieu qua.
const MAX_SEEN = 500;

// MULTI-TAB: cac tab cung 1 tai khoan phai dong bo trang thai da doc.
// Khong co buoc nay thi tab A danh dau da doc, tab B van hien badge cu => nguoi
// dung tuong thong bao chua xu ly. Dung BroadcastChannel khi co, fallback sang
// su kien `storage` (Safari cu / trinh duyet khong ho tro).
const SYNC_CHANNEL = 'bizops-notifications';
const SYNC_KEY = 'bizops-notif-sync';

function makeSync(identity = '') {
  if (typeof window === 'undefined') return { post: () => {}, subscribe: () => () => {} };
  let ch = null;
  // V19.3: kenh dong bo PHAN BIET theo identity. Khong cung kenh giua A va B.
  const channel = `${SYNC_CHANNEL}:${identity || 'anon'}`;
  const key = `${SYNC_KEY}:${identity || 'anon'}`;
  try { if (typeof window.BroadcastChannel === 'function') ch = new window.BroadcastChannel(channel); } catch { ch = null; }
  return {
    post(msg) {
      try {
        if (ch) ch.postMessage(msg);
        else if (window.localStorage) window.localStorage.setItem(key, JSON.stringify({ ...msg, at: Date.now() }));
      } catch { /* trinh duyet chan storage => bo qua, khong lam hong UI */ }
    },
    subscribe(fn) {
      if (ch) {
        const h = (ev) => fn(ev.data);
        ch.addEventListener('message', h);
        return () => ch.removeEventListener('message', h);
      }
      const h = (ev) => {
        if (!ev || ev.key !== key || !ev.newValue) return;
        try { fn(JSON.parse(ev.newValue)); } catch { /* bo qua payload hong */ }
      };
      window.addEventListener('storage', h);
      return () => window.removeEventListener('storage', h);
    },
    close() { try { ch?.close(); } catch { /* bo qua */ } },
  };
}

/** Cong cu am thanh: chi tao AudioContext khi nguoi dung da bat am thanh. */
function playChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.32);
    osc.onended = () => { try { ctx.close(); } catch { /* da dong */ } };
  } catch { /* trinh duyet chan autoplay => im lang, khong loi */ }
}

/**
 * @param {object} opts
 * @param {boolean} opts.enabled  (false khi chua dang nhap => khong ket noi)
 * @param {string} [opts.identity] id nguoi dung dang xac thuc — thay doi => xoa state cu
 * @param {(n: object) => void} [opts.onNotify]  goi khi co thong bao moi
 */
export function useNotifications({ enabled = true, identity = '', onNotify, onError, onReconnect } = {}) {
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [state, setState] = useState('idle'); // idle | connecting | live | retrying | offline
  const [prefs, setPrefs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [lastSynced, setLastSynced] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [prefsError, setPrefsError] = useState(null);
  const [shownIdentity, setShownIdentity] = useState(identity);
  // id thong bao vua den (dung de lam noi dong trong danh sach, khong reload).
  const [lastEvent, setLastEvent] = useState(null);
  const seenRef = useRef(new Set());
  const esRef = useRef(null);
  const syncRef = useRef(null);
  const identityRef = useRef(identity);
  // V19.3: generation tang moi lan identity doi. Moi async cure (reload/loadPrefs)
  // phai kiem tra gen truoc khi ghi state — response cua A khong duoc ghi vao B.
  const epochRef = useRef(0);
  const revision = useRef(0);
  const loadId = useRef(0);
  const onNotifyRef = useRef(onNotify);
  const onErrorRef = useRef(onError);
  const lastChime = useRef(-Infinity);
  const refreshTimer = useRef(null);
  const lifecycle = useRef(null);
  const history = useRef(null);
  const pendingRead = useRef(new Map());

  const cursorRef = useRef(0);
  const connectRef = useRef(() => {});
  const retryRef = useRef(0);
  const timerRef = useRef(null);
  // prefs phai doc qua ref: listener SSE duoc dang ky 1 lan luc ket noi, nen neu
  // dong kin (closure) tren state `prefs` thi thay doi tuy chon sau do se KHONG
  // co hieu luc (nguoi dung tat am thanh van nghe chuong).
  const prefsRef = useRef(prefs);

  // items/unread qua ref: listener dong bo tab duoc dang ky 1 lan, doc state
  // qua closure se thay gia tri cu.
  const reconnectRef = useRef(onReconnect);
  useEffect(() => { reconnectRef.current = onReconnect; });
  const itemsRef = useRef(items);
  const unreadRef = useRef(unread);
  useEffect(() => { itemsRef.current = items; }, [items]);
  useEffect(() => { unreadRef.current = unread; }, [unread]);

  // Callback moi nhat nhung khong lam ket noi lai.
  useEffect(() => { onNotifyRef.current = onNotify; });
  useEffect(() => { onErrorRef.current = onError; });
  useEffect(() => { prefsRef.current = prefs; }, [prefs]);

  const remember = useCallback((n) => {
    if (!n || n.id == null) return false;
    if (seenRef.current.has(n.id)) return false; // chong trung (reconnect/retry)
    seenRef.current.add(n.id);
    // Gioi han: bo id cu nhat khi vuot nguong (Set giu thu tu chen).
    if (seenRef.current.size > MAX_SEEN) {
      const keep = [...seenRef.current].slice(-MAX_KEEP);
      seenRef.current = new Set(keep);
    }
    setItems((cur) => [n, ...cur.filter((x) => x.id !== n.id)].slice(0, MAX_KEEP));
    setLastEvent({ id: n.id, at: Date.now() });
    return true;
  }, []);

  /** Nap lai lich su tu API (nguon su that khi reconnect / sai lech). */
  const reload = useCallback(async () => {
    const epoch = epochRef.current;
    if (!lifecycle.current || lifecycle.current.signal.aborted) return;
    history.current?.abort();
    const controller = new AbortController();
    history.current = controller;
    const id = ++loadId.current;
    const initialRevision = revision.current;
    const known = new Set(itemsRef.current.map(n => n.id));
    const liveAtStart = cursorRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [rows, count] = await Promise.all([
        api('/api/notifications?limit=30', { requestScope: identityRef.current, signal: controller.signal }),
        api('/api/notifications/unread-count', { requestScope: identityRef.current, signal: controller.signal }),
    ]);
      if (epochRef.current !== epoch || id !== loadId.current) return; // response cua identity cu => bo
      setLastSynced(Date.now());
      const list = Array.isArray(rows) ? rows : [];
      // HOP NHAT, khong thay the: thong bao vua den qua SSE co the chua vao 30
      // dong dau cua API (hoac API cham hon). Thay the se lam CHUNG bien mat
      // tren man hinh du nguoi dung vua thay no.
      setItems((cur) => {
        if (epochRef.current !== epoch) return cur;
        const fromApi = new Set(list.map((n) => n.id));
        const through = cursor(count?.through ?? list.reduce((max, n) => newer(n.id, max) ? n.id : max, 0));
        const keep = cur.filter((n) => !fromApi.has(n.id));
        // A lagging snapshot must not discard a live event already on screen.
        const incoming = keep.filter(n => !known.has(n.id) || (newer(n.id, through) && !newer(n.id, liveAtStart)));
        return [...incoming, ...list].slice(0, MAX_KEEP);
      });
      if (epochRef.current !== epoch) return;
      for (const n of list) seenRef.current.add(n.id);
      if (seenRef.current.size > MAX_SEEN) seenRef.current = new Set([...seenRef.current].slice(-MAX_KEEP));
      if (revision.current === initialRevision && Number.isFinite(count?.unread)) setUnread(count.unread);
    } catch (error) {
      if (controller.signal.aborted || epochRef.current !== epoch || id !== loadId.current) return;
      if (error.status === 401 || error.status === 403 || error.code === 'AUTH_EXPIRED') {
        setItems([]);
        setUnread(0);
        setLastSynced(null);
        setLastEvent(null);
      }
      setLoadError(error);
    } finally {
      controller.abort();
      if (history.current === controller) history.current = null;
      if (epochRef.current === epoch && id === loadId.current) setLoading(false);
    }
  }, []);

  const reconcile = useCallback(() => {
    if (refreshTimer.current) return;
    const epoch = epochRef.current;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      if (epoch === epochRef.current) reload();
    }, 160);
  }, [reload]);

  const loadPrefs = useCallback(async () => {
    const epoch = epochRef.current;
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted) return;
    setPrefsError(null);
    try { const p = await api('/api/notifications/preferences', { requestScope: identityRef.current, signal }); if (epochRef.current === epoch) setPrefs(p || []); }
    catch (error) { if (!signal.aborted && epochRef.current === epoch) setPrefsError(error); }
  }, []);

  const connect = useCallback(() => {
    if (!enabled || typeof window === 'undefined' || !window.EventSource) {
      if (enabled && typeof window !== 'undefined') setState('offline'); // trinh duyet khong ho tro => fallback API
      return undefined;
    }
    if (esRef.current) return esRef.current;
    setState((s) => (['live', 'reconnecting', 'offline'].includes(s) ? s : 'connecting'));
    const stream = cursorRef.current ? `/api/notifications/stream?lastEventId=${cursorRef.current}` : '/api/notifications/stream';
    const es = new window.EventSource(stream);
    let reconnecting = retryRef.current > 0;
    esRef.current = es;
    function reopen(wait) {
      es.close();
      esRef.current = null;
      clearTimeout(timerRef.current);
      const epoch = epochRef.current;
      timerRef.current = setTimeout(() => {
        if (epoch !== epochRef.current || identityRef.current !== identity || esRef.current) return;
        connectRef.current();
      }, wait);
    }

    let through = 0;
    es.addEventListener('inbox-sync', () => {
      if (esRef.current === es && identityRef.current === identity) reconcile();
    });
    es.addEventListener('invalidate', event => {
      if (esRef.current !== es || identityRef.current !== identity) return;
      let topic;
      try { topic = JSON.parse(event.data || '{}')?.topic; } catch { return; }
      if (typeof topic === 'string' && topic) reconnectRef.current?.(topic);
    });
    es.addEventListener('ready', (ev) => {
      if (identityRef.current !== identity || esRef.current !== es) return;
      const refreshHistory = reconnecting;
      reconnecting = false;
      retryRef.current = 0;
      setState('live');
      try {
        const d = JSON.parse(ev.data || '{}');
        if (d.through === 0 || cursor(d.through)) {
          through = cursor(d.through);
          cursorRef.current = through;
          if (!refreshHistory) reconcile();
        }
        if (Number.isFinite(d.unread)) { revision.current++; setUnread(d.unread); }
      } catch { /* bo qua */ }
      if (refreshHistory) {
        clearTimeout(refreshTimer.current);
        refreshTimer.current = null;
        reload();
        reconnectRef.current?.();
      }
    });

    es.addEventListener('notification', (ev) => {
      // V19.3: event tu ket noi cua identity cu KHONG duoc ghi vao identity moi.
      if (identityRef.current !== identity || esRef.current !== es) return;
      let n = null;
      try { n = JSON.parse(ev.data || 'null'); } catch { n = null; }
      if (!n) return;
      const lastId = cursor(ev.lastEventId || n.id);
      if (!lastId) { reconcile(); return; }
      if (newer(lastId, cursorRef.current)) cursorRef.current = lastId;
      if (n.historical || (through && !newer(lastId, through))) return;
      const fresh = remember(n);
      if (!fresh) return;              // da co => khong tang badge 2 lan
      revision.current++;
      if (!n.read_at) setUnread((c) => c + 1);
      // Doc prefs qua ref (khong phai closure) => tat am thanh co hieu luc ngay.
      const pref = prefsRef.current.find((p) => p.category === n.category);
      const now = performance.now();
      if (!n.read_at && !document.hidden && (!pref || pref.sound) && now - lastChime.current >= 1200) {
        lastChime.current = now;
        playChime();
      }
      if (onNotifyRef.current) onNotifyRef.current({ ...n, silent: pref?.toast === false });
    });

    es.addEventListener('session', (event) => {
      if (identityRef.current !== identity || esRef.current !== es) return;
      let reason;
      try { reason = JSON.parse(event.data || '{}').reason; } catch { /* Invalid session events expire the connection. */ }
      if (reason === 'shutdown') {
        retryRef.current = Math.max(1, retryRef.current);
        setState('reconnecting');
        reopen(2000);
        return;
      }
      // Backend bao phien bi thu hoi => dong, de tang tren xu ly auth:expired.
      try { es.close(); } catch { /* da dong */ }
      esRef.current = null;
      epochRef.current++;
      cursorRef.current = 0;
      clearTimeout(timerRef.current);
      history.current?.abort();
      lifecycle.current?.abort();
      syncRef.current?.close();
      syncRef.current = null;
      setPrefs([]);
      setLastEvent(null);
      resetSession();
      window.dispatchEvent(new CustomEvent('auth:expired'));
      setState('expired'); // phan biet voi 'retrying' (mat mang tam thoi)
      // Du lieu dang hien co the da bi thu hoi quyen doc => xoa ngay, khong de
      // thong bao cua phien cu tren man hinh. reload() se nap lai neu con phien.
      setItems([]);
      setLastSynced(null);
      setUnread(0);
    });

    es.onerror = () => {
      if (esRef.current !== es) return;
      // EventSource tu thu lai; hien trang thai de nguoi dung biet.
      // Mat mang (offline) khac voi server dang khoi phuc (reconnecting):
      // hien dung trang thai that, khong hien "online" gia.
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      setState(offline ? 'offline' : 'reconnecting');
      reconnecting = true;
      retryRef.current += 1;
      // Sau vai lan loi: dong han va thu lai co backoff de khong spam server.
      if (retryRef.current > 5 || es.readyState === 2) {
        reopen(Math.min(30000, 2000 * retryRef.current));
      }
    };
    return es;
  }, [enabled, remember, identity, reconcile, reload]);

  useEffect(() => { connectRef.current = connect; }, [connect]);

  // V19.3: identity doi (A logout / B login) => XOA TOAN BO du lieu va tai nguyen
  // cua nguoi cu TRUOC khi ket noi nguoi moi. Khong de notification cua A duoc
  // merge vao B thong qua items/unread/seenRef/BroadcastChannel.
  useEffect(() => {
    if (identityRef.current === identity) return;
    identityRef.current = identity;
    setShownIdentity(identity);
    lastChime.current = -Infinity;
    epochRef.current += 1; // vo hieu hoa moi response cua identity cu
    setItems([]);
    setLastSynced(null);
    setUnread(0);
    setLastEvent(null);
    setPrefs([]);
    setLoading(false);
    setLoadError(null);
    setPrefsError(null);
    setState('idle');
    seenRef.current = new Set();
    cursorRef.current = 0;
    itemsRef.current = [];
    unreadRef.current = 0;
    prefsRef.current = [];
    retryRef.current = 0;
    clearTimeout(timerRef.current);
    if (esRef.current) { try { esRef.current.close(); } catch { /* da dong */ } esRef.current = null; }
  }, [identity]);

  useEffect(() => {
    if (!enabled) {
      if (esRef.current) { try { esRef.current.close(); } catch { /* da dong */ } esRef.current = null; }
      // Khong setState dong bo trong effect: state duoc suy tu `enabled` o gia tri
      // tra ve (xem dong state hien thi ben duoi).
      return undefined;
    }
    const sync = makeSync(identity);
    const controller = new AbortController();
    const pending = pendingRead.current;
    lifecycle.current = controller;
    syncRef.current = sync;
    // ESLint react-hooks/set-state-in-effect: reload()/loadPrefs() cap nhat
    // state tu API (he thong ngoai) ngay sau mount, khong phai cong thuc render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    reload();
    loadPrefs();
    if (navigator.onLine === false) offline(); else connect();
    // Dong bo da doc giua cac tab: ap dung trang thai tu tab khac, KHONG goi lai API.
    const unsub = syncRef.current.subscribe((msg) => {
      if (!msg || !msg.type || syncRef.current !== sync) return;
      if (msg.type === 'preferences') { loadPrefs(); return; }
      if (msg.type !== 'resync') { loadId.current++; setLoading(false); }
      if (msg.type === 'read' && msg.id != null) {
        // Chi giam badge khi dong nay THUC SU chua doc o tab nay. Neu tab nay
        // da danh dau doc truoc do, giam lan nua se lam badge sai.
        const target = itemsRef.current.find((n) => n.id === msg.id);
        if (!target) return reconcile();
        if (target.read_at) return;
        const readAt = new Date().toISOString();
        itemsRef.current = itemsRef.current.map(n => n.id === msg.id ? { ...n, read_at: readAt } : n);
        setUnread((c) => Math.max(0, c - 1));
        setItems((cur) => cur.map(n => n.id === msg.id ? { ...n, read_at: n.read_at || readAt } : n));
      } else if (msg.type === 'read-all') {
        reconcile();
      } else if (msg.type === 'remove' && msg.id != null) {
        const target = itemsRef.current.find(n => n.id === msg.id);
        if (target && !target.read_at) setUnread(c => Math.max(0, c - 1));
        itemsRef.current = itemsRef.current.filter(n => n.id !== msg.id);
        setItems((cur) => cur.filter((n) => n.id !== msg.id));
      } else if (msg.type === 'resync') {
        // Trang thai co the lech => doc lai tu server (nguon su that).
        reconcile();
      }
    });
    function offline() {
      if (identityRef.current !== identity || syncRef.current !== sync) return;
      clearTimeout(timerRef.current);
      esRef.current?.close();
      esRef.current = null;
      retryRef.current = Math.max(1, retryRef.current);
      setState('offline');
    }
    function online() {
      if (identityRef.current !== identity || syncRef.current !== sync || esRef.current) return;
      clearTimeout(timerRef.current);
      setState('reconnecting');
      connectRef.current();
    }
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    // Dong ket noi khi unmount / logout (multi-tab: moi tab 1 ket noi rieng).
    return () => {
      controller.abort();
      history.current?.abort();
      pending.clear();
      clearTimeout(timerRef.current);
      clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
      epochRef.current++;
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      unsub();
      sync.close();
      if (esRef.current) { try { esRef.current.close(); } catch { /* da dong */ } esRef.current = null; }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, identity]);

  const markRead = useCallback(async (id) => {
    if (!lifecycle.current || lifecycle.current.signal.aborted) return false;
    const target = itemsRef.current.find((n) => n.id === id);
    if (target?.read_at) return true;
    if (!target || pendingRead.current.has(id)) return false;
    const epoch = epochRef.current;
    pendingRead.current.set(id, epoch);
    loadId.current++;
    setLoading(false);
    // The server snapshot resolves failures because a lost response can follow a commit.
    setItems((cur) => cur.map((n) => (n.id === id ? { ...n, read_at: new Date().toISOString() } : n)));
    setUnread((c) => Math.max(0, c - 1));
    try { await api(`/api/notifications/${id}/read`, { method: 'POST', body: '{}' }); if (epoch === epochRef.current) { syncRef.current?.post({ type: 'read', id }); reconcile(); return true; } } catch (error) {
      if (epoch !== epochRef.current) return;
      reconcile();
      onErrorRef.current?.(friendlyErr(error));
    } finally {
      if (pendingRead.current.get(id) === epoch) pendingRead.current.delete(id);
    }
  }, [reconcile]);

  const markAllRead = useCallback(async () => {
    const epoch = epochRef.current;
    loadId.current++;
    setLoading(false);
    setItems((cur) => cur.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
    setUnread(0);
    try { await api('/api/notifications/read-all', { method: 'POST', body: '{}' }); if (epoch === epochRef.current) { syncRef.current?.post({ type: 'resync' }); reconcile(); } } catch (error) {
      if (epoch !== epochRef.current) return;
      reconcile();
      onErrorRef.current?.(friendlyErr(error));
    }
  }, [reconcile]);

  const remove = useCallback(async (id) => {
    const epoch = epochRef.current;
    loadId.current++;
    setLoading(false);
    const target = items.find((n) => n.id === id);
    setItems((cur) => cur.filter((n) => n.id !== id));
    if (target && !target.read_at) setUnread((c) => Math.max(0, c - 1));
    try {
      await api(`/api/notifications/${id}`, { method: 'DELETE' });
      if (epoch !== epochRef.current) return false;
      syncRef.current?.post({ type: 'remove', id });
      reconcile();
      return true;
    } catch (error) {
      if (epoch !== epochRef.current) return false;
      reconcile();
      onErrorRef.current?.(friendlyErr(error));
      return false;
    }
  }, [items, reconcile]);

  const savePref = useCallback(async (patch) => {
    const epoch = epochRef.current;
    const prev = prefs.find(p => p.category === patch.category);
    setPrefs((cur) => cur.map((p) => (p.category === patch.category ? { ...p, ...patch } : p)));
    try {
      await api('/api/notifications/preferences', { method: 'PUT', body: JSON.stringify(patch) });
      if (epoch === epochRef.current) syncRef.current?.post({ type: 'preferences' });
    } catch (error) {
      if (epoch !== epochRef.current) return;
      if (prev) setPrefs(cur => cur.map(p => {
        if (p.category !== patch.category) return p;
        const restored = { ...p };
        for (const field of Object.keys(patch)) if (p[field] === patch[field]) restored[field] = prev[field];
        return restored;
      }));
      onErrorRef.current?.(friendlyErr(error));
    }
  }, [prefs]);

  // Khi khong dang nhap, hien that trang thai idle thay vi gia tri con ton
  // tu phien truoc (logout phan biet ro voi mat mang).
  const show = enabled && shownIdentity === identity;
  const shownState = show ? state : 'idle';

  return useMemo(() => ({
    items: show ? items : [], unread: show ? unread : 0, state: shownState, prefs: show ? prefs : [],
    lastEvent: show ? lastEvent : null, lastSynced: show ? lastSynced : null,
    loading: show && loading, loadError: show ? loadError : null, prefsError: show ? prefsError : null,
    markRead, markAllRead, remove, savePref, reload, loadPrefs,
  }), [show, items, unread, shownState, prefs, lastEvent, lastSynced, loading, loadError, prefsError, markRead, markAllRead, remove, savePref, reload, loadPrefs]);
}

export default useNotifications;
