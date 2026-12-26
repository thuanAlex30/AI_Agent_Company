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
/** Chong chay chong lan giua NOTIFY, nhip dinh ky va route. */
let sweeping = false;
/** userId dang co stream mo tren instance nay. */
const watching = new Set();
/**
 * userId -> id lon nhat da gui tren instance nay.
 * CHI dung cho dieu kien (b) `n.id > cursor` (delivery truc tiep, nhieu tab /
 * nhieu instance). KHONG BAO GIO dung de chan dong outbox con 'pending'.
 */
const lastDelivered = new Map();
/** userId -> Set(id da gui tren instance nay) (chong trung). */
const deliveredOn = new Map();
/** Metric van hanh (khong chua noi dung thong bao / du lieu nhay cam). */
const metrics = {
  notices: 0, sweeps: 0, sweepErrors: 0, sweepLastMs: 0, sweepLastDelivered: 0,
  dispatched: 0, acknowledged: 0, delivered: 0, listenReconnects: 0, listenLastOkAt: 0,
};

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
 * MOT dispatcher duy nhat: day notification toi cac ket noi SSE cua user tren
 * INSTANCE NAY, roi tien con tro va ghi nhan outbox.
 *
 * Vi sao chi mot ham: truoc day `flushOutbox()` (notify.js) va `sweep()` (file
 * nay) cung doc/ghi notification_outbox voi hai bo quy tac rieng => co the phat
 * trung cung mot event hoac danh dau 'sent' khi chua he gui. Moi thay doi trang
 * thai delivery deu di qua day.
 *
 * Semantics (at-least-once, khong he hua exactly-once):
 *   - `notifications` la event log ben vung; `id` tang dan la cursor chinh.
 *   - Client nhan theo id on dinh va tu bo qua id trung (useNotifications.remember)
 *     => giao 2 lan voi cung id khong lam nhan doi thong bao tren UI.
 *   - Tap id da gui (`deliveredOn`) chi la toi uu chong trung TRONG instance nay.
 * @param {number} userId
 * @param {number[]} ids id notification can day (da thuoc user nay)
 * @returns {Promise<number>} so event da day
 */
async function deliverIds(userId, ids) {
  const db = require('./db');
  const hub = require('./notify-hub');
  const uid = Number(userId);
  if (!Array.isArray(ids) || !ids.length) return 0;
  if (!hub.connectionCount(uid)) return 0; // khong co ket noi => khong duoc mark sent
  if (!deliveredOn.has(uid)) deliveredOn.set(uid, new Set());
  const seen = deliveredOn.get(uid);
  let sent = 0;
  for (const id of ids) {
    const nid = Number(id);
    if (seen.has(nid)) continue; // da gui tren instance nay
    // Rang buoc user_id: khong bao gio day du lieu cua user khac.
    const n = await db.get('SELECT * FROM notifications WHERE id=? AND user_id=?', [nid, uid]);
    if (!n) continue;
    if (seen.has(nid)) continue; // Another sweep may have dispatched during the read.
    if (!hub.publish(uid, 'notification', require('./notify').serialize(n))) break;
    metrics.dispatched += 1;
    seen.add(nid);
    // I.2: transport accepted the payload, NOT client receipt. Keep the outbox
    // row pending; the client's read ack promotes it to acknowledged/sent.
    const cur = lastDelivered.get(uid);
    if (cur == null || nid > cur) lastDelivered.set(uid, nid);
    sent += 1;
  }
  // Giu bo nho co gioi han: id cu da qua con tro khong con duoc hoi lai.
  if (seen.size > 2000) deliveredOn.set(uid, new Set([...seen].slice(-1000)));
  return sent;
}

/**
 * Quet outbox va day thong bao cho dung user co ket noi o day.
 *
 * VI SAO KHONG DUNG CON TRO ID DON DIEU LAM DIEU KIEN DUY NHAT
 * (loi P0 tai hien trong notify-ordering.test.js):
 *   PostgreSQL cap sequence value TRUOC khi transaction commit, nen id lon hon
 *   co the commit va duoc gui TRUOC id nho hon. Neu con tro chi tang theo id lon
 *   nhat da gui, event id nho hon commit sau se BI BO QUA VINH VIEN.
 *   => Khong duoc coi MAX(id) la committed watermark.
 *
 * HAI DIEU KIEN SONG SONG (bo sung, khong thay the nhau):
 *   (a) `status='pending'`  => dong outbox da commit nhung chua dispatch.
 *       Duoc gui BAT KE id nho hon con tro => vá dung lo hong commit lech thu tu.
 *   (b) `n.id > cursor`     => delivery truc tiep tren instance nay. Can cho
 *       truong hop nhieu tab / nhieu instance: instance khac da danh 'sent'
 *       nhung tab o day van chua nhan.
 *   Con tro chi gioi han (b) nen khong the phat lai vo han lich su cu.
 * @param {{limit?:number}} [opts]
 * @returns {Promise<{delivered:number}>}
 */
async function sweep({ limit = 200 } = {}) {
  // Chong chay chong lan: NOTIFY + nhip dinh ky + goi tu route co the trung nhau.
  if (sweeping) return { delivered: 0, skipped: true };
  sweeping = true;
  try {
    return await doSweep({ limit });
  } finally {
    sweeping = false;
  }
}

async function doSweep({ limit }) {
  const db = require('./db');
  const hub = require('./notify-hub');
  const t0 = Date.now();
  let delivered = 0;
  try {
    for (const userId of hub.connectedUserIds()) {
      if (!watching.has(userId)) continue; // chua mo stream => khong doan mo
      // I.3: consume all pending for this user in one tick (bounded). The old
      // LIMIT 200 starved older rows whenever newer notifications kept arriving.
      let left = Math.max(0, Number(limit));
      let guard = 0;
      while (left > 0 && guard++ < 20) {
        const batch = await db.all(
          `SELECT n.id AS notification_id
             FROM notification_outbox o
             JOIN notifications n ON n.id = o.notification_id
            WHERE o.user_id = ? AND (o.status = 'pending' OR n.id > ?)
            ORDER BY n.id ASC LIMIT ?`,
          [userId, lastDelivered.get(userId) || 0, Math.min(left, 200)],
        );
        if (!batch.length) break;
        const n = await deliverIds(userId, batch.map((r) => Number(r.notification_id)));
        delivered += n;
        if (!n) break; // no live connection / everything already dispatched here
        left -= n;
      }
    }
    metrics.sweeps += 1;
    metrics.sweepLastMs = Date.now() - t0;
    metrics.sweepLastDelivered = delivered;
    return { delivered };
  } catch (e) {
    metrics.sweepErrors += 1;
    throw e;
  }
}

/**
 * Bat dau theo doi 1 user vua ket noi.
 *
 * THU TU QUAN TRONG: route phai replay theo Last-Event-ID XONG roi moi goi watch.
 * Con tro duoc dat theo SNAPSHOT cua thoi diem replay:
 *   - Replay doc `id > lastId` (Last-Event-ID) va tra ve id lon nhat da gui.
 *   - Neu dat con tro = MAX(id) hien tai, event commit trong khoang [replay, MAX]
 *     se bi bo qua (cua so mat event).
 * => Nhan vao `replayedThrough` (id lon nhat da replay) va dat con tro = no.
 * Khong co replay (client moi) => con tro = MAX(id): client da co lich su day du
 * qua REST.
 * @param {number} userId
 * @param {{replayedThrough?:number}} [opts]
 */
/**
 * Bat dau theo doi 1 user khi stream mo.
 *
 * Khong con con tro id don dieu: dieu kien giao dich la trang thai outbox
 * (xem sweep). Ham nay chi danh dau user dang mo stream va ghi nho cac id DA
 * replay tren ket noi nay de sweep khong gui lai chung ngay lap tuc.
 * @param {number} userId
 * @param {{replayedIds?:number[]}} [opts] id da gui trong phan replay
 */
async function watch(userId, { replayedThrough = null, replayedIds = [] } = {}) {
  const db = require('./db');
  const uid = Number(userId);
  watching.add(uid);
  if (!deliveredOn.has(uid)) deliveredOn.set(uid, new Set());
  const seen = deliveredOn.get(uid);
  for (const id of replayedIds || []) seen.add(Number(id));
  // Con tro cho dieu kien (b) - delivery truc tiep:
  //   - co replay => id lon nhat da replay (client da co lich su den do).
  //   - client moi  => MAX(id) hien tai (da co lich su day du qua REST).
  // An toan vi dong con 'pending' (dieu kien (a)) khong bi con tro chan, nen
  // event commit lech thu tu van duoc giao.
  if (Number.isFinite(Number(replayedThrough)) && replayedThrough != null) {
    lastDelivered.set(uid, Number(replayedThrough));
  } else {
    const row = await db.get('SELECT COALESCE(MAX(id),0) AS m FROM notifications WHERE user_id=?', [uid]);
    if (deliveredOn.get(uid) === seen) lastDelivered.set(uid, Math.max(lastDelivered.get(uid) || 0, Number(row ? row.m : 0)));
  }
  return lastDelivered.get(uid);
}

/** Bo theo doi khi ket noi cuoi cung cua user dong lai. */
function unwatch(userId) {
  const uid = Number(userId);
  if (require('./notify-hub').connectionCount(uid)) return;
  watching.delete(uid);
  deliveredOn.delete(uid);
  lastDelivered.delete(uid);
}

/**
 * Nhan tin hieu tu instance khac.
 * @param {string} payload chuoi JSON do pg_notify gui
 */
async function onNotice(payload) {
  state.lastNotice = Date.now();
  state.received += 1;
  metrics.notices += 1;
  let msg = null;
  try { msg = JSON.parse(String(payload || '{}')); } catch { return; }
  const userId = Number(msg && msg.u);
  if (!Number.isInteger(userId) || userId <= 0) return;
  const hub = require('./notify-hub');
  // Khong co ai tren instance nay => bo qua. Nhung neu user DUOC WATCH (dang mo
  // stream) thi van phai quet: id co the da tang trong khi ket noi dang mo.
  if (!hub.connectionCount(userId)) return;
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

function status() {
  return {
    ...state,
    channel: CHANNEL,
    watched_users: watching.size,
  };
}

/**
 * Suc khoe outbox: phat hien backlog tang vo han.
 *
 * Nguong lay tu cau hinh (khong hardcode):
 *   NOTIFY_PENDING_WARN    = 50000  (mac dinh)
 *   NOTIFY_PENDING_AGE_MIN = 1440   phut (24h)
 * Co so chon mac dinh: backlog hien tai tren he thong demo ~4e5 dong, nhung
 * phan lon la thong bao cua user OFFLINE (giu lai de replay). Canh bao som hon
 * muc do mot dem van hanh co the phat sinh hop ly, va canh bao khi event cu
 * nhat ton qua 24h (vuot xa chu ky quet/luu tru thong thuong).
 * @returns {Promise<{pending:number,oldest_age_min:number,level:string}>}
 */
async function outboxHealth() {
  const db = require('./db');
  const warnCount = Number(process.env.NOTIFY_PENDING_WARN || 50000);
  const warnAgeMin = Number(process.env.NOTIFY_PENDING_AGE_MIN || 1440);
  const row = await db.get(
    `SELECT COUNT(*)::int n,
            COALESCE(EXTRACT(EPOCH FROM (now()-MIN(created_at)))/60, 0)::int age
       FROM notification_outbox WHERE status='pending'`,
  );
  const pending = Number(row ? row.n : 0);
  const oldest = Number(row ? row.age : 0);
  let level = 'ok';
  if (pending >= warnCount || oldest >= warnAgeMin) level = 'warn';
  if (pending >= warnCount * 4 || oldest >= warnAgeMin * 4) level = 'crit';
  metrics.outboxPending = pending;
  metrics.oldestPendingAgeMin = oldest;
  return { pending, oldest_age_min: oldest, level, thresholds: { count: warnCount, age_min: warnAgeMin } };
}

/** Metric van hanh: chi so dem, khong chua noi dung thong bao. */
function getMetrics() { return { ...metrics }; }

function acknowledge(count) { metrics.acknowledged += Number(count || 0); }

module.exports = { acknowledge, CHANNEL, signal, sweep, deliverIds, watch, unwatch, onNotice, begin, stop, status, getMetrics, outboxHealth, payloadFor };
