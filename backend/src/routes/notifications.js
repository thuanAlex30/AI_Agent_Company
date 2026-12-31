// notifications.js — Notification Center API + kenh realtime SSE.
//
// Moi route chi tra thong bao cua CHINH req.user.id (lay tu token da xac thuc),
// khong co tham so nao cho phep doc thong bao cua nguoi khac => khong IDOR.
'use strict';

const express = require('express');
const { authenticate, requirePerm } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { get, all, asNumericId, tx } = require('../common/db');
const { parsePagination, setPaginationHeaders } = require('../common/scope');
const notify = require('../common/notify');
const hub = require('../common/notify-hub');

const router = express.Router();
router.use(authenticate);

const VALID_CATEGORIES = Object.keys(notify.CATEGORIES);

/** Doc 1 thong bao CUA CHINH user, khong thi 404 (khong tiet lo co ton tai hay khong). */
async function ownedNotification(user, id) {
  const nid = asNumericId(id);
  if (nid == null) throw new AppError('VALIDATION', 'ID thong bao khong hop le', 400);
  const row = await get('SELECT * FROM notifications WHERE id=? AND user_id=?', [nid, user.id]);
  if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay thong bao', 404);
  return row;
}

// GET /notifications?unread=1&category=&q=&since=&limit=&offset=
router.get('/notifications', async (req, res) => {
  try {
    const pg = parsePagination(req, 30);
    setPaginationHeaders(res, pg);
    const where = ['user_id=?'];
    const params = [req.user.id];
    if (String(req.query.unread || '') === '1') where.push('read_at IS NULL');
    if (String(req.query.read || '') === '1') where.push('read_at IS NOT NULL');
    if (req.query.priority) {
      const priority = String(req.query.priority);
      if (!Object.hasOwn(notify.PRIORITY_RANK, priority)) throw new AppError('VALIDATION', 'Mức ưu tiên không hợp lệ', 400);
      where.push('priority=?'); params.push(priority);
    }
    // Seek by immutable id. Deleting the last item on a page does not invalidate the cursor.
    if (req.query.before) {
      const before = asNumericId(req.query.before);
      if (before == null) throw new AppError('VALIDATION', 'Mốc không hợp lệ', 400);
      where.push('id < ?');
      params.push(before);
    }
    const cat = String(req.query.category || '').trim();
    if (cat) {
      if (!VALID_CATEGORIES.includes(cat)) throw new AppError('VALIDATION', 'category khong hop le', 400);
      where.push('category=?'); params.push(cat);
    }
    const q = String(req.query.q || '').trim();
    if (q) {
      where.push('(title ILIKE ? OR body ILIKE ?)');
      params.push('%' + q.slice(0, 80) + '%', '%' + q.slice(0, 80) + '%');
    }
    if (req.query.since) {
      const since = new Date(String(req.query.since));
      if (!Number.isNaN(since.getTime())) { where.push('created_at >= ?'); params.push(since.toISOString()); }
    }
    const order = req.query.sort === 'id' || req.query.before ? 'id DESC' : 'created_at DESC, id DESC';
    const rows = await all(
      `SELECT * FROM notifications WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${pg.limit} OFFSET ${pg.offset}`,
      params
    );
    return ok(res, rows.map(notify.serialize));
  } catch (e) { return fail(res, e); }
});

// GET /notifications/unread-count
router.get('/notifications/unread-count', async (req, res) => {
  try {
    const row = await get('SELECT COUNT(*) FILTER (WHERE read_at IS NULL) AS c, COALESCE(MAX(id),0) AS through FROM notifications WHERE user_id=?', [req.user.id]);
    return ok(res, { unread: Number(row?.c || 0), through: asNumericId(row?.through) || 0, connections: hub.connectionCount(req.user.id) });
  } catch (e) { return fail(res, e); }
});

// GET /notifications/status  (chan doan realtime cua CHINH user dang dang nhap)
// Khong lo noi dung thong bao hay du lieu cua user khac: chi so dem va trang thai.
router.get('/notifications/status', async (req, res) => {
  try {
    const bridge = require('../common/notify-bridge');
    const me = Number(req.user.id);
    const health = await bridge.outboxHealth(me);
    return ok(res, {
      connections: hub.connectionCount(me),
      total_connections: hub.totalConnections(),
      outbox: { my_pending: health.pending, my_oldest_pending_age_s: health.oldest_age_s, health },
      bridge: bridge.status(),
      metrics: bridge.getMetrics(),
    });
  } catch (e) { return fail(res, e); }
});

// POST /notifications/:id/read
router.post('/notifications/:id/read', async (req, res) => {
  try {
    const row = await ownedNotification(req.user, req.params.id);
    const acknowledged = await tx(async (c) => {
      await c.run('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND read_at IS NULL', [row.id, req.user.id]);
      const up = await c.run("UPDATE notification_outbox SET status='sent', sent_at=CURRENT_TIMESTAMP WHERE notification_id=? AND user_id=? AND status='pending'", [row.id, req.user.id]);
      return Number(up.changes || 0);
    });
    require('../common/notify-bridge').acknowledge(acknowledged);
    return ok(res, { id: asNumericId(row.id), read: true, acknowledged: acknowledged > 0 });
  } catch (e) { return fail(res, e); }
});

// POST /notifications/read-all
router.post('/notifications/read-all', async (req, res) => {
  try {
    const result = await tx(async (c) => {
      const r = await c.run('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL', [req.user.id]);
      const ack = await c.run("UPDATE notification_outbox o SET status='sent', sent_at=CURRENT_TIMESTAMP FROM notifications n WHERE o.notification_id=n.id AND n.user_id=o.user_id AND o.user_id=? AND n.read_at IS NOT NULL AND o.status='pending' RETURNING o.id", [req.user.id]);
      return { marked: Number(r.changes || 0), acknowledged: Number(ack.changes || 0) };
    });
    require('../common/notify-bridge').acknowledge(result.acknowledged);
    return ok(res, result);
  } catch (e) { return fail(res, e); }
});

// DELETE /notifications/:id  (luu tru/xoa theo chinh sach: nguoi dung tu xoa cua minh)
router.delete('/notifications/:id', async (req, res) => {
  try {
    const row = await ownedNotification(req.user, req.params.id);
    await tx(c => c.run('DELETE FROM notifications WHERE id=? AND user_id=?', [row.id, req.user.id]));
    return ok(res, { id: asNumericId(row.id), deleted: true });
  } catch (e) { return fail(res, e); }
});

// GET /notifications/preferences
router.get('/notifications/preferences', async (req, res) => {
  try {
    const rows = await all('SELECT * FROM notification_preferences WHERE user_id=?', [req.user.id]);
    const byCat = new Map(rows.map((r) => [r.category, r]));
    const out = VALID_CATEGORIES.map((c) => {
      const p = byCat.get(c);
      return {
        category: c, label: notify.CATEGORIES[c],
        enabled: p ? p.enabled : true,
        sound: p ? p.sound : false,
        toast: p ? p.toast : true,
        min_priority: p ? p.min_priority : 'low',
      };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// PUT /notifications/preferences  body: { category, enabled, sound, toast, min_priority }
router.put('/notifications/preferences', async (req, res) => {
  try {
    const b = req.body || {};
    const cat = String(b.category || '');
    if (!VALID_CATEGORIES.includes(cat)) throw new AppError('VALIDATION', 'category khong hop le', 400);
    const prio = b.min_priority == null ? 'low' : String(b.min_priority);
    if (!Object.prototype.hasOwnProperty.call(notify.PRIORITY_RANK, prio)) throw new AppError('VALIDATION', 'min_priority khong hop le', 400);
    const bool = (v, d) => (v == null ? d : (v === true || v === 'true' || v === 1));
    await tx(c => c.run(
      `INSERT INTO notification_preferences(user_id,category,enabled,sound,toast,min_priority,updated_at)
       VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)
       ON CONFLICT(user_id, category) DO UPDATE SET
         enabled=CASE WHEN ? THEN excluded.enabled ELSE notification_preferences.enabled END,
         sound=CASE WHEN ? THEN excluded.sound ELSE notification_preferences.sound END,
         toast=CASE WHEN ? THEN excluded.toast ELSE notification_preferences.toast END,
         min_priority=CASE WHEN ? THEN excluded.min_priority ELSE notification_preferences.min_priority END,
         updated_at=CURRENT_TIMESTAMP`,
      [req.user.id, cat, bool(b.enabled, true), bool(b.sound, false), bool(b.toast, true), prio,
       b.enabled != null, b.sound != null, b.toast != null, b.min_priority != null]
    ));
    const row = await get('SELECT * FROM notification_preferences WHERE user_id=? AND category=?', [req.user.id, cat]);
    return ok(res, row);
  } catch (e) { return fail(res, e); }
});

// Rate-limit rieng cho stream: 1 ket noi / tab, nhung chan mo hang loat.
const streams = new Map(); // userId -> so ket noi
const MAX_STREAMS_PER_USER = Math.max(1, Math.trunc(Number(process.env.NOTIFY_MAX_STREAMS_PER_USER)) || 8);
const MAX_STREAMS = Math.max(1, Math.trunc(Number(process.env.NOTIFY_MAX_STREAMS)) || 1000);

// GET /notifications/stream  (SSE)
// Luu y: EventSource KHONG gui duoc header tuy y, nen dung cookie phien
// (httpOnly) giong moi request SPA khac. Khong nhan user id tu client.
router.get('/notifications/stream', async (req, res) => {
  try {
    const userId = Number(req.user.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new AppError('AUTH', 'Phiên không hợp lệ.', 401);
    const valid = () => require('../common/auth').isSessionStillValid(userId, req.user.av, req.user);
    if (!await valid()) throw new AppError('AUTH', 'Cần xác thực lại.', 401);
    if (res.destroyed) return;
    if (hub.totalConnections() >= MAX_STREAMS) throw new AppError('RATE_LIMITED', 'Đã đạt giới hạn kết nối.', 429);
    const current = streams.get(userId) || 0;
    if (current >= MAX_STREAMS_PER_USER) throw new AppError('RATE_LIMITED', 'Qua nhieu ket noi realtime cho tai khoan', 429);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // nginx khong buffer stream
    });
    res.write(': connected\n\n');

    streams.set(userId, current + 1);
    const sub = hub.createSubscriber({ userId, res, user: req.user, replaying: true });
    let heartbeat = null;
    let expiry = null;
    const socket = req.socket;
    let cleanedUp = false;
    /**
     * Don dep IDEMPOTENT — day la diem tung gay loi P0.
     *
     * LOI CU: dang ky ca `req.on('close')` lan `res.on('close')`. Voi SSE tren
     * Node hien dai, `IncomingMessage` phat 'close' khi request da doc xong
     * (truoc khi stream ket thuc), nen cleanup chay NGAY sau khi mo ket noi:
     * subscriber bi xoa khoi hub trong khi client van dang mo => user khong bao
     * gio nhan duoc thong bao nao.
     *
     * CACH DUNG: chi bao cleanup vao `res.on('close')` (response dong = ket noi
     * thuc su ket thuc) va `res.on('error')`, KHONG dung `req.on('close')`.
     * Co `cleanedUp` de goi nhieu lan chi don 1 lan.
     */
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (heartbeat) { clearTimeout(heartbeat); heartbeat = null; }
      clearTimeout(expiry);
      socket?.off('close', cleanup);
      socket?.off('error', cleanup);
      hub.removeSubscriber(sub);
      require('../common/notify-bridge').unwatch(userId);
      const n = (streams.get(userId) || 1) - 1;
      if (n <= 0) streams.delete(userId); else streams.set(userId, n);
    };

    // res 'close' va 'error' la lifecycle THAT cua ket noi stream.
    res.on('close', cleanup);
    res.on('finish', cleanup);
    res.on('error', cleanup);
    // Socket-level: bat truong hop proxy cat TCP ma res khong phat close.
    socket?.on('close', cleanup);
    // req 'error' (vd ECONNRESET khi client dong tab / proxy cat) PHAI duoc bat:
    // IncomingMessage la EventEmitter, 'error' khong co listener => process crash.
    req.on('error', cleanup);
    socket?.on('error', cleanup);
    // Client chu dong dong (EventSource.close) => chuan hoa qua res.close.
    req.on('aborted', cleanup);
    const stop = () => { cleanup(); if (!res.destroyed) res.destroy(); };
    // A refreshed cookie can reconnect. The old stream must not inherit its
    // lifetime, even when replay is waiting for a slow socket to drain.
    const expire = () => {
      if (cleanedUp) return;
      const left = req.tokenExpiresAt - Date.now();
      if (left <= 0) { cleanup(); res.end(); return; }
      expiry = setTimeout(expire, Math.min(left, 2147483647));
      expiry.unref?.();
    };
    if (Number.isFinite(req.tokenExpiresAt)) expire();
    if (cleanedUp) return;
    // Mo lai theo Last-Event-ID: phat lai thong bao moi hon moc client da nhan.
    //
    // LOI CU (da sua):
    //   1. Chi replay MOT lan `LIMIT 50` => client bo lo >50 event thi mat vinh vien.
    //   2. `watch()` dat con tro = MAX(id) SAU replay => event commit trong khoang
    //      [replay xong, MAX] bi bo qua (cua so mat event).
    // CACH DUNG: replay theo batch toi khi het (co tran), ghi nho id lon nhat DA
    // gui, roi dat con tro = id do. Moi event > id do do sweep (hoac lan replay
    // sau) dam nhiem => khong con khoang trong.
    const rawCursor = req.headers['last-event-id'] || req.query.lastEventId;
    // Zero is an explicit position before the first event, not a resource ID.
    const lastId = rawCursor === '0' ? 0 : asNumericId(rawCursor);
    let resync = !!rawCursor && lastId == null;
    const drainReplay = async () => await hub.waitForDrain(res) && !cleanedUp && await valid();
    const replayedIds = [];
    const replaySet = new Set();
    let replayedThrough = null;
    if (lastId != null) {
      // A cursor from another account or a restored database cannot suppress
      // delivery to other tabs sharing this user's in-process high watermark.
      const current = await get('SELECT COALESCE(MAX(id),0) AS m FROM notifications WHERE user_id=?', [userId]);
      if (cleanedUp) return;
      const maxId = asNumericId(current.m) || 0;
      resync = BigInt(lastId) > BigInt(maxId);
      replayedThrough = resync ? maxId : lastId;
      const BATCH = 200;
      const MAX_BATCHES = 25; // tran: phan con lai do sweep tiep tuc tu con tro nay
      let more = true;
      for (let i = 0; i < MAX_BATCHES && more; i++) {
        const missed = await all(
          'SELECT * FROM notifications WHERE user_id=? AND id>? ORDER BY id ASC LIMIT ?',
          [userId, replayedThrough, BATCH],
        );
        if (!await valid()) return stop();
        if (cleanedUp) return;
        for (const n of missed) {
          if (!hub.writeFrame(sub, { id: n.id, event: 'notification', data: { ...notify.serialize(n), historical: true } })) return stop();
          if (res.writableNeedDrain && !(await drainReplay())) return stop();
          replayedThrough = asNumericId(n.id);
          replayedIds.push(replayedThrough);
          replaySet.add(replayedThrough);
        }
        more = missed.length === BATCH;
        // Client da nhan batch nay: cho socket day du lieu truoc khi doc tiep.
        if (more && !hub.writeRaw(res, ': replay\n\n')) return stop();
        if (res.writableNeedDrain && !(await drainReplay())) return stop();
      }
      resync ||= more;
    }
    // Danh dau user dang mo stream + cac id da replay (de sweep khong gui lai).
    // `replayedThrough` chi la con tro cho delivery truc tiep; dong outbox con
    // 'pending' khong bi con tro chan (xem notify-bridge.sweep()).
    if (cleanedUp) return;
    await require('../common/notify-bridge').watch(userId, { replayedThrough, replayedIds });
    if (cleanedUp) return;
    const snapshot = await get('SELECT COUNT(*) FILTER (WHERE read_at IS NULL) AS unread, COALESCE(MAX(id),0) AS last_id FROM notifications WHERE user_id=?', [userId]);
    if (cleanedUp || !await valid()) return stop();
    sub.historyThrough = asNumericId(snapshot.last_id) || 0;
    if (cleanedUp || !hub.writeFrame(sub, { event: 'ready', data: { unread: Number(snapshot.unread), through: sub.historyThrough } })) return stop();
    if (res.writableNeedDrain && !(await drainReplay())) return stop();
    for (const [id, data] of sub.pending) {
      if (replaySet.has(id)) continue;
      if (BigInt(id) <= BigInt(sub.historyThrough)) {
        resync = true;
        continue;
      }
      if (!hub.writeFrame(sub, { id, event: 'notification', data })) return stop();
      if (res.writableNeedDrain && !(await drainReplay())) return stop();
    }
    if (resync && !hub.writeFrame(sub, { event: 'inbox-sync', data: {} })) return stop();
    sub.replaying = false;
    sub.pending = null;
    // A NOTIFY can arrive between the last replay page and watch registration.
    const bridge = require('../common/notify-bridge');
    await bridge.scheduleUser(userId);
    if (cleanedUp) return;

    // Heartbeat giu ket noi qua proxy/NAT. De quy setTimeout (khong phai
    // setInterval) de giu quy uoc "chi scheduler.js duoc lap lich dinh ky".


    const beat = () => {
      if (cleanedUp) return;
      // Kiem tra phien dinh ky: token het han / auth_version bi bump / user bi
      // khoa => dong stream. Khong co buoc nay thi ket noi song mai mai va
      // tiep tuc nhan thong bao sau khi quyen da bi thu hoi.
      Promise.resolve()
        .then(valid)
        .then((stillValid) => {
          if (cleanedUp) return;
          if (!stillValid) {
            hub.writeFrame(sub, { event: 'session', data: { reason: 'revoked' } });
            cleanup();
            res.end();
            return;
          }
          if (!hub.writeRaw(res, ': ping\n\n')) { cleanup(); return; }
          heartbeat = setTimeout(beat, 25000);
          heartbeat.unref?.();
        })
        .catch(() => {
          if (cleanedUp) return;
          heartbeat = setTimeout(beat, 25000);
          heartbeat.unref?.();
        });
    };
    heartbeat = setTimeout(beat, 25000);
    heartbeat.unref?.();

    return undefined;
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch { /* dong */ } return undefined; }
    return fail(res, e);
  }
});

// POST /notifications/test  (chi khi bật ở môi trường không phải production)
// Tao 1 thong bao cho CHINH MINH de kiem tra kenh realtime end-to-end.
router.post('/notifications/test', requirePerm('approvals.request'), async (req, res) => {
  try {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_NOTIFY_TEST !== '1') {
      throw new AppError('FORBIDDEN', 'Khong cho phep o production', 403);
    }
    const out = await notify.notify(null, [req.user.id], {
      eventType: 'system.test', category: 'system', priority: 'low',
      // title do client gui chi dung de kiem tra kenh realtime end-to-end.
      title: String((req.body && req.body.title) || 'Thông báo thử').slice(0, 120),
      body: 'Kênh realtime hoạt động.',
      link: '/notifications', idempotencyKey: 'test:' + req.user.id + ':' + Date.now(),
    });
    await notify.flushAfterCommit();
    return ok(res, { created: out.ids.length });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
