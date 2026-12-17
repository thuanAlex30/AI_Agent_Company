// notify-bridge.js — DANH THUC cac backend instance qua PostgreSQL LISTEN/NOTIFY.
//
// VAN DE: notify-hub.js giu ket noi SSE trong bo nho CUA MOT PROCESS. Khi chay
// nhieu instance (horizontal scale), user ket noi vao instance A, nhung thong
// bao duoc tao o instance B => A KHONG BIET gi de day, user khong nhan duoc gi
// cho den khi tai lai trang. Day la gioi han kien truc that, khong phai loi nho.
//
// KIEN TRUC (dung PostgreSQL co san, khong them Redis):
//   - `notification_outbox` la NGUON SU THAT BEN VUNG: thong bao duoc ghi cung
//     transaction nghiep vu, co trang thai pending/sent.
//   - pg_notify CHI la tin hieu DANH THUC (khong chua du lieu nghiep vu): payload
//     chi la user_id + outbox id, khong co tieu de/noi dung thong bao.
//   - Vi NOTIFY KHONG BEN VUNG (listener offline thi mat tin hieu), moi instance
//     con CO MOT NHIP QUET DINH KY lam luoi an toan: du mat tin hieu van khong
//     mat thong bao.
//   - Instance nhan tin hieu => doc outbox tu DB => kiem tra quyen/scope =>
//     day qua SSE cho dung ket noi cua user do tren CHINH instance ay.
//
// QUYEN: khong broadcast. `publish` cua hub chi ghi cho cac ket noi cua dung
// userId; viec doc notifications da loc theo user_id trong cau truy van.
'use strict';

const CHANNEL = 'bizops_notify';

/** Co che chay: 'listen' khi ket noi duoc, 'poll' khi khong (degraded). */
let state = { mode: 'off', lastNotice: 0, received: 0, errors: 0 };
let listenClient = null;
let sweepTimer = null;
let reconnectTimer = null;
let stopped = false;
/** userId -> id thong bao lon nhat da day tren instance nay (chong trung). */
const lastDelivered = new Map();

/** Payload NOTIFY: chi dinh danh, KHONG chua noi dung thong bao. */
function payloadFor(userId, outboxId) {
  return JSON.stringify({ u: Number(userId) || 0, o: Number(outboxId) || 0 });
}

/**
 * Gui tin hieu sau khi da ghi outbox (trong cung connection neu co).
 * Khong nem loi: that bai realtime khong duoc lam hong transaction nghiep vu
 * da commit (thong bao van nam trong outbox va duoc quet sau).
 * @param {object} conn connection/transaction dang mo (co .run)
 * @param {number} userId
 * @param {number} [outboxId]
 */
async function signal(conn, userId, outboxId = 0) {
  try {
    const c = conn && typeof conn.run === 'function' ? conn : require('./db');
    await c.run('SELECT pg_notify($1, $2)', [CHANNEL, payloadFor(userId, outboxId)]);
    return true;
  } catch (e) {
    state.errors += 1;
    try { require('./logger').warn('notify signal that bai (outbox van con)', { msg: String(e.message || e).slice(0, 200) }); } catch { /* bo qua */ }
    return false;
  }
}

/**
 * Quet outbox va day thong bao MOI cho dung user co ket noi tren instance nay.
 *
 * CHONG TRUNG / KHONG MAT SU KIEN:
 *   - Moi instance giu con tro `lastDelivered[userId]` (id thong bao lon nhat da
 *     day tren instance nay). Chi day id > con tro.
 *   - Con tro khoi tao tai thoi diem ket noi (watch), sau khi route da replay
 *     theo Last-Event-ID => khong gui lai lich su, khong bo sot thong bao moi.
 *   - Khong "claim" dong outbox truoc khi day: neu claim truoc, instance khong
 *     giu ket noi cua user se danh dau 'sent' va user MAT thong bao.
 *   - `notification_outbox` van la nguon su that (quyet dinh cai gi can day).
 * @param {{limit?:number}} [opts]
 * @returns {Promise<{delivered:number}>}
 */
async function sweep({ limit = 200 } = {}) {
  const db = require('./db');
  const hub = require('./notify-hub');
  let delivered = 0;
  for (const userId of hub.connectedUserIds()) {
    if (!lastDelivered.has(userId)) continue; // chua watch => khong doan mo
    const cursor = lastDelivered.get(userId);
    const rows = await db.all(
      `SELECT o.id AS outbox_id, n.id AS notification_id
         FROM notification_outbox o
         JOIN notifications n ON n.id = o.notification_id
        WHERE o.user_id = ? AND n.id > ?
        ORDER BY n.id ASC LIMIT ?`,
      [userId, cursor, Number(limit)],
    );
    for (const row of rows) {
      // Loc lai theo user_id: khong bao gio gui du lieu ngoai pham vi.
      const n = await db.get('SELECT * FROM notifications WHERE id=? AND user_id=?', [row.notification_id, userId]);
      if (!n) { lastDelivered.set(userId, Number(row.notification_id)); continue; }
      hub.publish(userId, 'notification', require('./notify').serialize(n));
      lastDelivered.set(userId, Number(row.notification_id));
      await db.run("UPDATE notification_outbox SET status='sent', sent_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'", [row.outbox_id]);
      delivered += 1;
    }
  }
  return { delivered };
}

/**
 * Bat dau theo doi 1 user vua ket noi: con tro = id thong bao moi nhat hien tai.
 * Route da replay phan lich su bang Last-Event-ID truoc khi goi ham nay.
 * @param {number} userId
 */
async function watch(userId) {
  const db = require('./db');
  const row = await db.get('SELECT COALESCE(MAX(id),0) AS m FROM notifications WHERE user_id=?', [Number(userId)]);
  lastDelivered.set(Number(userId), Number(row ? row.m : 0));
}

/** Bo theo doi khi ket noi cuoi cung cua user dong lai. */
function unwatch(userId) {
  if (!require('./notify-hub').connectionCount(userId)) lastDelivered.delete(Number(userId));
}

/**
 * Nhan tin hieu tu instance khac.
 * @param {string} payload chuoi JSON do pg_notify gui
 */
async function onNotice(payload) {
  state.lastNotice = Date.now();
  state.received += 1;
  let msg = null;
  try { msg = JSON.parse(String(payload || '{}')); } catch { return; }
  const userId = Number(msg && msg.u);
  if (!Number.isInteger(userId) || userId <= 0) return;
  const hub = require('./notify-hub');
  if (!hub.connectionCount(userId)) return; // khong co ai tren instance nay => bo qua
  // Doc lai tu DB (nguon su that), khong tin payload.
  await sweep({ limit: 50 });
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    start().catch(() => {});
  }, 5000);
  reconnectTimer.unref?.();
}

/** Mo ket noi LISTEN (rieng, khong lay tu pool de khong chiem connection nghiep vu). */
async function start() {
  if (stopped) return state;
  const { Client } = require('pg');
  const { buildPoolConfig } = require('../db/database');
  try {
    listenClient = new Client(buildPoolConfig());
    listenClient.on('notification', (m) => { if (m.channel === CHANNEL) onNotice(m.payload).catch(() => {}); });
    listenClient.on('error', (e) => {
      state.errors += 1;
      state.mode = 'poll';
      try { listenClient.end().catch(() => {}); } catch { /* da dong */ }
      listenClient = null;
      scheduleReconnect();
      void e;
    });
    await listenClient.connect();
    await listenClient.query(`LISTEN ${CHANNEL}`);
    state.mode = 'listen';
    try { require('./logger').info('notify-bridge: LISTEN active', { channel: CHANNEL }); } catch { /* bo qua */ }
  } catch (e) {
    state.mode = 'poll';
    state.errors += 1;
    try { listenClient?.end().catch(() => {}); } catch { /* da dong */ }
    listenClient = null;
    try { require('./logger').warn('notify-bridge: khong LISTEN duoc, dung che do quet dinh ky', { msg: String(e.message || e).slice(0, 200) }); } catch { /* bo qua */ }
    scheduleReconnect();
  }
  return state;
}

/**
 * Bat dau bridge + nhip quet an toan.
 * @param {{sweepMs?:number}} [opts]
 */
async function begin({ sweepMs = Number(process.env.NOTIFY_SWEEP_MS || 15000) } = {}) {
  stopped = false;
  await start();
  if (!sweepTimer) {
    const loop = async () => {
      if (stopped) return;
      try { await sweep(); } catch (e) { state.errors += 1; void e; }
      sweepTimer = setTimeout(loop, sweepMs);
      sweepTimer.unref?.();
    };
    sweepTimer = setTimeout(loop, sweepMs);
    sweepTimer.unref?.();
  }
  return state;
}

async function stop() {
  stopped = true;
  if (sweepTimer) { clearTimeout(sweepTimer); sweepTimer = null; }
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (listenClient) {
    try { await listenClient.query(`UNLISTEN ${CHANNEL}`); } catch { /* da dong */ }
    try { await listenClient.end(); } catch { /* da dong */ }
    listenClient = null;
  }
  state.mode = 'off';
}

function status() { return { ...state, channel: CHANNEL }; }

module.exports = { CHANNEL, signal, sweep, watch, unwatch, onNotice, begin, stop, status, payloadFor };
