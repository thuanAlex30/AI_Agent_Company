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

const { asNumericId } = require('./db');
// IDs above MAX_SAFE_INTEGER are decimal strings. Never compare two such
// cursors lexically or use Number/Math.max to advance the stream.
function later(a, b) { return BigInt(a) > BigInt(b) ? a : b; }

const CHANNEL = 'bizops_notify';
const WORKSPACE = 'bizops_workspace';
const changes = {
  orders: ['order', 'orders.read'], leads: ['lead','sales.leads.read'], customers: ['customer','sales.customers.read'],
  quotes: ['quote','sales.quotes.read'], contracts: ['contract','sales.contracts.read'], approvals: ['approval','approvals.read'],
  shipments: ['shipment','shipments.read'], tickets: ['ticket','cskh.tickets.read'], campaigns: ['campaign','marketing.reports.read'],
  products: ['stock','products.read'], stock_moves: ['stock','products.read'], purchase_orders: ['purchase','purchase_orders.read'],
  debts: ['debt','finance.read'], payments: ['payment','finance.read'], transactions: ['transaction','finance.read'],
  unallocated_payments: ['transaction','finance.read'], employees: ['hr','hr.read'], attendance: ['hr','hr.read'],
  recruitments: ['hr','hr.read'], sop_tasks: ['sop','sop.read'], qa_checks: ['qa','qa.checks.read'],
  it_incidents: ['incident','it.incidents.read'], product_features: ['feature','product.features.read'], risks: ['risk','risks.read'],
  ai_tasks: ['ai','ai.tasks.read'], ai_fallback: ['ai','ai.agents.read'], ai_events: ['ai','ai.agents.read'], ai_plans: ['ai','ai.agents.read'],
};
function invalidateWorkspace(payload) {
  const hub = require('./notify-hub');
  let change;
  try { change = JSON.parse(payload); } catch { return; }
  if (!change) return;
  const { table, dept, recipient } = change;
  if (table === 'notifications' && recipient) return hub.publish(asNumericId(recipient), 'inbox-sync', {});
  if (!Object.hasOwn(changes, table)) return;
  const [topic, permission] = changes[table];
  hub.invalidate(topic, permission, dept, table === 'approvals' ? recipient : null);
  // Recompute scoped aggregates without publishing a record, amount or department.
  if (table === 'orders' || table === 'leads') hub.invalidate('campaign', 'marketing.reports.read', 'marketing');
  if (['orders','payments','debts','transactions','unallocated_payments'].includes(table))
    hub.invalidate('payment', 'finance.read', 'finance');
}

/** Co che chay: 'listen' khi ket noi duoc, 'poll' khi khong (degraded). */
let state = { mode: 'off', lastNotice: 0, received: 0, errors: 0 };
let listener = null;
let sweepTimer = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let lifecycle = 0;
let stopped = false;
/** Chong chay chong lan giua NOTIFY, nhip dinh ky va route. */
let sweeping = null;
let requested = 0;
const targeted = new Set();
let targetDrain = null;
let sweepOffset = 0;
const compacted = new Map();
const pendingAfter = new Map();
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
  duplicatesSuppressed: 0, replayed: 0, targetedSweeps: 0, lastDispatchLagMs: null,
  notices: 0, sweeps: 0, sweepErrors: 0, sweepLastMs: 0, sweepLastDelivered: 0,
  dispatched: 0, acknowledged: 0, delivered: 0, listenReconnects: 0, listenLastOkAt: 0,
};

/** Payload NOTIFY: chi dinh danh, KHONG chua noi dung thong bao. */
function payloadFor(userId, outboxId) {
  return JSON.stringify({ u: asNumericId(userId) || 0, o: asNumericId(outboxId) || 0 });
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
    // An error in a PostgreSQL transaction poisons the whole transaction until
    // rolled back. Keep the durable write even if the wake-up signal fails.
    const send = () => c.run('SELECT pg_notify($1, $2)', [CHANNEL, payloadFor(userId, outboxId)]);
    if (typeof c.savepoint === 'function') await c.savepoint(send);
    else await send();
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
  if (!Array.isArray(ids) || !ids.length) return 0;
  if (require('../db/database').txStore.getStore()) throw new Error('Cannot dispatch uncommitted notifications');
  const rows = await require('./db').all('SELECT * FROM notifications WHERE user_id=? AND id=ANY(?::bigint[]) ORDER BY id', [asNumericId(userId), ids]);
  if (!await require('./notify-hub').validateRoom(asNumericId(userId))) return 0;
  return deliverBatch(asNumericId(userId), rows);
}

function deliverBatch(userId, rows) {
  const hub = require('./notify-hub');
  const uid = asNumericId(userId);
  if (!hub.connectionCount(uid)) return 0; // khong co ket noi => khong duoc mark sent
  if (!deliveredOn.has(uid)) deliveredOn.set(uid, new Set());
  const seen = deliveredOn.get(uid);
  let sent = 0;
  for (const n of rows) {
    const nid = asNumericId(n.id);
    if (asNumericId(n.user_id) !== uid) continue;
    if (seen.has(nid)) { metrics.duplicatesSuppressed++; continue; }
    if (!hub.publish(uid, 'notification', require('./notify').serialize(n))) break;
    metrics.dispatched += 1;
    const created = Date.parse(n.created_at);
    if (Number.isFinite(created)) metrics.lastDispatchLagMs = Math.max(0, Date.now() - created);
    seen.add(nid);
    // I.2: transport accepted the payload, NOT client receipt. Keep the outbox
    // row pending; the client's read ack promotes it to acknowledged/sent.
    const cur = lastDelivered.get(uid);
    if (cur == null || BigInt(nid) > BigInt(cur)) lastDelivered.set(uid, nid);
    sent += 1;
  }
  // Giu bo nho co gioi han: id cu da qua con tro khong con duoc hoi lai.
  if (seen.size > 2000) {
    const oldest = [...seen].sort((a,b) => BigInt(a) < BigInt(b) ? -1 : 1).slice(0, seen.size - 1000);
    for (const id of oldest) seen.delete(id);
    compacted.set(uid, { through: later(compacted.get(uid)?.through ?? 0, oldest.at(-1)) });
  }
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
  if (require('../db/database').txStore.getStore()) throw new Error('Cannot dispatch uncommitted notifications');
  if (sweeping) {
    requested = Math.max(requested, Number(limit) || 200);
    return { delivered: 0, skipped: true };
  }
  sweeping = doSweep({ limit });
  try {
    return await sweeping;
  } finally {
    sweeping = null;
    if (requested && !stopped) {
      const next = requested; requested = 0;
      const generation = lifecycle;
      setImmediate(() => {
        if (!stopped && lifecycle === generation) sweep({ limit: next }).catch(() => { state.errors++; });
      });
    }
  }
}

// A single bounded drain coalesces bursts. A new notice during a read
// schedules one follow-up for that user, never a sweep of every connection.
function scheduleUser(uid) {
  if (require('../db/database').txStore.getStore()) throw new Error('Cannot dispatch uncommitted notifications');
  if (!watching.has(uid) || stopped) return;
  targeted.add(uid);
  if (targetDrain) return targetDrain;
  const generation = lifecycle;
  targetDrain = Promise.resolve().then(async () => {
    for (let i = 0; i < 32 && targeted.size && generation === lifecycle; i++) {
      const userId = targeted.values().next().value;
      targeted.delete(userId);
      metrics.targetedSweeps++;
      try { await doSweep({ limit: 50, target: userId }); }
      catch (e) {
        state.errors++;
        require('./logger').warn('targeted delivery failed', { code: e.code || 'OUTBOX_READ' });
      }
    }
  }).finally(() => {
    targetDrain = null;
    if (targeted.size && !stopped) setImmediate(() => {
      if (generation !== lifecycle || stopped || targetDrain) return;
      for (const userId of targeted) {
        if (watching.has(userId)) { scheduleUser(userId); break; }
        targeted.delete(userId);
      }
    });
  });
  return targetDrain;
}

async function doSweep({ limit, target }) {
  const db = require('./db');
  const hub = require('./notify-hub');
  const t0 = Date.now();
  let delivered = 0;
  const generation = lifecycle;
  try {
    let users = target ? [target] : hub.connectedUserIds();
    if (!target && users.length > 64) {
      const start = sweepOffset % users.length;
      sweepOffset = (start + 64) % users.length;
      users = users.slice(start, start + 64).concat(users.slice(0, Math.max(0,start + 64 - users.length)));
    }
    for (const userId of users) {
      if (generation !== lifecycle) break;
      if (!watching.has(userId)) continue; // chua mo stream => khong doan mo
      // New commits have their own lane. Rotate through pending rows as well:
      // sequence order is not commit order, and delivery is not a read receipt.
      const seen = deliveredOn.get(userId);
      const size = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 200)));
      const high = lastDelivered.get(userId) || 0;
      const archive = compacted.get(userId);
      const after = later(pendingAfter.get(userId) || 0, archive?.through ?? 0);
      const fresh = await db.all(
        'SELECT n.* FROM notifications n JOIN notification_outbox o ON o.notification_id=n.id AND o.user_id=n.user_id WHERE n.user_id=? AND n.id>? ORDER BY n.id LIMIT ?',
        [userId, high, size]);
      if (fresh.length && !await hub.validateRoom(userId)) continue;
      if (generation !== lifecycle || deliveredOn.get(userId) !== seen) continue;
      delivered += deliverBatch(userId, fresh);
      if (generation !== lifecycle || deliveredOn.get(userId) !== seen) continue;
      // Evicted IDs must not cycle through toast delivery. Detect late commits
      // below the compacted boundary via a bounded-size inbox fingerprint.
      if (archive && !target) {
        const row = await db.get(`SELECT COUNT(*)::text AS n, COALESCE(SUM(notification_id),0)::text AS sum
          FROM notification_outbox WHERE user_id=? AND status='pending' AND notification_id<=?`, [userId,archive.through]);
        if (generation !== lifecycle || deliveredOn.get(userId) !== seen) continue;
        const signature = row.n + ':' + row.sum;
        if (archive.signature !== signature) hub.publish(userId, 'inbox-sync', {});
        archive.signature = signature;
      }
      const pending = await db.all(
        "SELECT n.* FROM notification_outbox o JOIN notifications n ON n.id=o.notification_id AND n.user_id=o.user_id WHERE o.user_id=? AND o.status='pending' AND o.notification_id>? AND o.notification_id<=? ORDER BY o.notification_id LIMIT ?",
        [userId, after, high, size]);
      if (pending.some(n => !seen.has(asNumericId(n.id))) && !await hub.validateRoom(userId)) continue;
      if (generation !== lifecycle || deliveredOn.get(userId) !== seen) continue;
      delivered += deliverBatch(userId, pending);
      if (generation !== lifecycle || deliveredOn.get(userId) !== seen) continue;
      pendingAfter.set(userId, pending.length === size ? asNumericId(pending.at(-1).id) : 0);
      if (fresh.length === size && BigInt(lastDelivered.get(userId) || 0) > BigInt(high)) scheduleUser(userId);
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
  const uid = asNumericId(userId);
  metrics.replayed += replayedIds.length;
  if (watching.has(uid)) return lastDelivered.get(uid);
  watching.add(uid);
  if (!deliveredOn.has(uid)) deliveredOn.set(uid, new Set());
  const seen = deliveredOn.get(uid);
  for (const id of replayedIds.slice(-2000)) seen.add(asNumericId(id));
  if (replayedIds.length > 2000) compacted.set(uid, { through:asNumericId(replayedIds.at(-2001)) });
  // Con tro cho dieu kien (b) - delivery truc tiep:
  //   - co replay => id lon nhat da replay (client da co lich su den do).
  //   - client moi  => MAX(id) hien tai (da co lich su day du qua REST).
  // An toan vi dong con 'pending' (dieu kien (a)) khong bi con tro chan, nen
  // event commit lech thu tu van duoc giao.
  if (replayedThrough === 0 || asNumericId(replayedThrough) != null) {
    lastDelivered.set(uid, asNumericId(replayedThrough) || 0);
  } else {
    const row = await db.get('SELECT COALESCE(MAX(id),0) AS m FROM notifications WHERE user_id=?', [uid]);
    if (deliveredOn.get(uid) === seen) lastDelivered.set(uid, later(lastDelivered.get(uid) || 0, asNumericId(row?.m) || 0));
  }
  return lastDelivered.get(uid);
}

/** Bo theo doi khi ket noi cuoi cung cua user dong lai. */
function unwatch(userId) {
  const uid = asNumericId(userId);
  if (require('./notify-hub').connectionCount(uid)) return;
  watching.delete(uid);
  targeted.delete(uid);
  compacted.delete(uid);
  deliveredOn.delete(uid);
  lastDelivered.delete(uid);
  pendingAfter.delete(uid);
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
  const userId = asNumericId(msg?.u);
  if (userId == null) return;
  const hub = require('./notify-hub');
  // Khong co ai tren instance nay => bo qua. Nhung neu user DUOC WATCH (dang mo
  // stream) thi van phai quet: id co the da tang trong khi ket noi dang mo.
  if (!hub.connectionCount(userId)) return;
  // Doc lai tu DB (nguon su that), khong tin payload.
  await scheduleUser(userId);
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  const backoff = Math.min(30000, 1000 * (2 ** Math.min(5, reconnectAttempts++)));
  const delay = Math.round(backoff * (0.75 + Math.random() / 4));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    metrics.listenReconnects++;
    void start();
  }, delay);
  reconnectTimer.unref?.();
}

async function disconnect(entry) {
  if (listener === entry) listener = null;
  const { client, notice, failed } = entry;
  client.off('notification', notice);
  client.off('end', failed);
  try { await client.end(); } catch { /* already disconnected */ }
  finally { client.off('error', failed); }
}

/** Mo ket noi LISTEN (rieng, khong lay tu pool de khong chiem connection nghiep vu). */
async function start() {
  if (stopped || reconnectTimer) return state;
  if (listener) return listener.ready;
  const { Client } = require('pg');
  const { buildPoolConfig } = require('../db/database');
  state.mode = 'poll';
  let client;
  try { client = new Client({ ...buildPoolConfig(), keepAlive: true, query_timeout: 10000 }); }
  catch {
    state.errors++;
    scheduleReconnect();
    return state;
  }
  const entry = { client };
  listener = entry;
  entry.failed = () => {
    if (entry !== listener) return;
    state.errors++;
    state.mode = 'poll';
    void disconnect(entry);
    scheduleReconnect();
  };
  entry.notice = (m) => {
    if (entry !== listener) return;
    metrics.listenLastOkAt = Date.now();
    try {
      if (m.channel === WORKSPACE) invalidateWorkspace(m.payload);
      else if (m.channel === CHANNEL) onNotice(m.payload).catch(() => { state.errors++; });
    } catch { state.errors++; }
  };
  client.on('notification', entry.notice);
  client.on('error', entry.failed);
  client.on('end', entry.failed);
  entry.ready = (async () => {
    try {
      await client.connect();
      for (const channel of [CHANNEL, WORKSPACE]) {
        if (entry !== listener) return state;
        await client.query(`LISTEN ${channel}`);
      }
      if (entry !== listener) return state;
      reconnectAttempts = 0;
      metrics.listenLastOkAt = Date.now();
      state.mode = 'listen';
      const hub = require('./notify-hub');
      for (const uid of hub.connectedUserIds()) {
        // Notifications acknowledged or deleted during a LISTEN gap will not
        // reappear in a pending sweep. Refresh the authoritative inbox, too.
        hub.publish(uid, 'invalidate', {});
        hub.publish(uid, 'inbox-sync', {});
      }
      if (watching.size) sweep().catch(() => { state.errors++; });
    } catch { entry.failed(); }
    return state;
  })();
  return entry.ready;
}

/**
 * Bat dau bridge + nhip quet an toan.
 * @param {{sweepMs?:number}} [opts]
 */
async function begin({ sweepMs = Number(process.env.NOTIFY_SWEEP_MS || 15000) } = {}) {
  stopped = false;
  if (!sweepTimer) {
    const generation = lifecycle;
    const delay = Math.max(1000, Math.min(60000, Number(sweepMs) || 15000));
    const loop = async () => {
      if (stopped || generation !== lifecycle) return;
      const entry = listener;
      if (entry && state.mode === 'listen' && !entry.probing && Date.now() - metrics.listenLastOkAt >= 30000) {
        entry.probing = true;
        entry.client.query('SELECT 1').then(() => {
          if (listener === entry) metrics.listenLastOkAt = Date.now();
        }).catch(entry.failed).finally(() => { entry.probing = false; });
      }
      try { await sweep(); } catch (e) { state.errors += 1; void e; }
      if (stopped || generation !== lifecycle) return;
      sweepTimer = setTimeout(loop, delay);
      sweepTimer.unref?.();
    };
    sweepTimer = setTimeout(loop, delay);
    sweepTimer.unref?.();
  }
  return start();
}

async function stop() {
  stopped = true;
  lifecycle++;
  reconnectAttempts = 0;
  requested = 0;
  targeted.clear();
  if (sweepTimer) { clearTimeout(sweepTimer); sweepTimer = null; }
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  state.mode = 'off';
  // Closing this dedicated session unregisters both channels, including when
  // shutdown races connect() or either LISTEN statement.
  if (listener) await disconnect(listener);
  await Promise.allSettled([targetDrain, sweeping]);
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
async function outboxHealth(userId = null) {
  const db = require('./db');
  const warnCount = Number(process.env.NOTIFY_PENDING_WARN || 50000);
  const warnAgeMin = Number(process.env.NOTIFY_PENDING_AGE_MIN || 1440);
  const row = await db.get(
    `SELECT COUNT(*) FILTER (WHERE o.status='pending') AS n,
            COUNT(*) FILTER (WHERE o.status='pending' AND n.read_at IS NULL) AS unread,
            COUNT(*) FILTER (WHERE o.status='pending' AND o.last_error IS NOT NULL) AS actionable,
            COUNT(*) FILTER (WHERE o.status='failed') AS failed,
            COALESCE(EXTRACT(EPOCH FROM (now()-MIN(o.created_at) FILTER (WHERE o.status='pending'))),0)::int oldest_seconds,
            COALESCE(SUM(o.attempts),0) AS attempts,
            COALESCE(EXTRACT(EPOCH FROM (now()-MIN(o.created_at) FILTER (WHERE o.last_error IS NOT NULL AND o.status='pending')))/60, 0)::int age
       FROM notification_outbox o JOIN notifications n ON n.id=o.notification_id AND n.user_id=o.user_id
       WHERE o.status IN ('pending','failed') ${userId == null ? '' : 'AND o.user_id=?'}`,
    userId == null ? [] : [userId],
  );
  const pending = Number(row ? row.n : 0);
  const oldest = Number(row ? row.age : 0);
  let level = 'ok';
  const actionable = Number(row.actionable);
  if (actionable >= warnCount || oldest >= warnAgeMin || row.failed > 0) level = 'warn';
  if (actionable >= warnCount * 4 || oldest >= warnAgeMin * 4) level = 'crit';
  if (userId == null) {
    metrics.outboxPending = pending;
    metrics.oldestPendingAgeMin = Math.floor(row.oldest_seconds / 60);
  }
  return { pending, pending_unread:row.unread, pending_actionable:actionable, failed:row.failed,
    attempts:row.attempts, oldest_age_min: Math.floor(row.oldest_seconds / 60), oldest_age_s:row.oldest_seconds, oldest_actionable_age_min:oldest, level, thresholds: { count: warnCount, age_min: warnAgeMin } };
}

/** Metric van hanh: chi so dem, khong chua noi dung thong bao. */
function getMetrics() { return { ...metrics }; }

function acknowledge(count) { metrics.acknowledged += Number(count || 0); }

module.exports = { acknowledge, CHANNEL, signal, sweep, scheduleUser, deliverIds, watch, unwatch, onNotice, begin, stop, status, getMetrics, outboxHealth, payloadFor };
