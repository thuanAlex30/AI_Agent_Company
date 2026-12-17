// notifications.js — Notification Center API + kenh realtime SSE.
//
// Moi route chi tra thong bao cua CHINH req.user.id (lay tu token da xac thuc),
// khong co tham so nao cho phep doc thong bao cua nguoi khac => khong IDOR.
'use strict';

const express = require('express');
const { authenticate, requirePerm } = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { get, all, run } = require('../common/db');
const { parsePagination, setPaginationHeaders } = require('../common/scope');
const notify = require('../common/notify');
const hub = require('../common/notify-hub');

const router = express.Router();
router.use(authenticate);

const VALID_CATEGORIES = Object.keys(notify.CATEGORIES);

/** Doc 1 thong bao CUA CHINH user, khong thi 404 (khong tiet lo co ton tai hay khong). */
async function ownedNotification(user, id) {
  const nid = Number(id);
  if (!Number.isInteger(nid) || nid <= 0) throw new AppError('VALIDATION', 'ID thong bao khong hop le', 400);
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
    const rows = await all(
      `SELECT * FROM notifications WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ${pg.limit} OFFSET ${pg.offset}`,
      params
    );
    return ok(res, rows.map(notify.serialize));
  } catch (e) { return fail(res, e); }
});

// GET /notifications/unread-count
router.get('/notifications/unread-count', async (req, res) => {
  try {
    const row = await get('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND read_at IS NULL', [req.user.id]);
    return ok(res, { unread: Number(row?.c || 0), connections: hub.connectionCount(req.user.id) });
  } catch (e) { return fail(res, e); }
});

// POST /notifications/:id/read
router.post('/notifications/:id/read', async (req, res) => {
  try {
    const row = await ownedNotification(req.user, req.params.id);
    if (!row.read_at) await run('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND read_at IS NULL', [row.id, req.user.id]);
    return ok(res, { id: Number(row.id), read: true });
  } catch (e) { return fail(res, e); }
});

// POST /notifications/read-all
router.post('/notifications/read-all', async (req, res) => {
  try {
    const r = await run('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL', [req.user.id]);
    return ok(res, { marked: Number(r?.changes || 0) });
  } catch (e) { return fail(res, e); }
});

// DELETE /notifications/:id  (luu tru/xoa theo chinh sach: nguoi dung tu xoa cua minh)
router.delete('/notifications/:id', async (req, res) => {
  try {
    const row = await ownedNotification(req.user, req.params.id);
    await run('DELETE FROM notifications WHERE id=? AND user_id=?', [row.id, req.user.id]);
    return ok(res, { id: Number(row.id), deleted: true });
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
    await run(
      `INSERT INTO notification_preferences(user_id,category,enabled,sound,toast,min_priority,updated_at)
       VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)
       ON CONFLICT(user_id, category) DO UPDATE SET
         enabled=excluded.enabled, sound=excluded.sound, toast=excluded.toast,
         min_priority=excluded.min_priority, updated_at=CURRENT_TIMESTAMP`,
      [req.user.id, cat, bool(b.enabled, true), bool(b.sound, false), bool(b.toast, true), prio]
    );
    const row = await get('SELECT * FROM notification_preferences WHERE user_id=? AND category=?', [req.user.id, cat]);
    return ok(res, row);
  } catch (e) { return fail(res, e); }
});

// Rate-limit rieng cho stream: 1 ket noi / tab, nhung chan mo hang loat.
const streams = new Map(); // userId -> so ket noi
const MAX_STREAMS_PER_USER = Number(process.env.NOTIFY_MAX_STREAMS_PER_USER || 8);

// GET /notifications/stream  (SSE)
// Luu y: EventSource KHONG gui duoc header tuy y, nen dung cookie phien
// (httpOnly) giong moi request SPA khac. Khong nhan user id tu client.
router.get('/notifications/stream', async (req, res) => {
  try {
    const userId = Number(req.user.id);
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
    const sub = hub.createSubscriber({ userId, res });
    // Mo lai theo Last-Event-ID: phat lai thong bao moi hon moc client da nhan.
    const lastId = Number(req.headers['last-event-id'] || req.query.lastEventId || 0);
    if (Number.isInteger(lastId) && lastId > 0) {
      const missed = await all(
        'SELECT * FROM notifications WHERE user_id=? AND id>? ORDER BY id ASC LIMIT 50', [userId, lastId]
      );
      for (const n of missed) hub.writeFrame(sub, { id: n.id, event: 'notification', data: notify.serialize(n) });
    }
    const unread = await get('SELECT COUNT(*) AS c FROM notifications WHERE user_id=? AND read_at IS NULL', [userId]);
    hub.writeFrame(sub, { event: 'ready', data: { unread: Number(unread?.c || 0) } });
    // Theo doi tu day: con tro = thong bao moi nhat (lich su da replay o tren).
    await require('../common/notify-bridge').watch(userId);

    // Heartbeat giu ket noi qua proxy/NAT. De quy setTimeout (khong phai
    // setInterval) de giu quy uoc "chi scheduler.js duoc lap lich dinh ky".
    let heartbeat = null;
    let cleanedUp = false;

    const beat = () => {
      if (cleanedUp) return;
      // Kiem tra phien dinh ky: token het han / auth_version bi bump / user bi
      // khoa => dong stream. Khong co buoc nay thi ket noi song mai mai va
      // tiep tuc nhan thong bao sau khi quyen da bi thu hoi.
      Promise.resolve()
        .then(() => require('../common/auth').isSessionStillValid(userId, req.user && req.user.av))
        .then((stillValid) => {
          if (!stillValid) { try { res.end(); } catch { /* dong */ } cleanup(); return; }
          if (!hub.writeRaw(res, ': ping\n\n')) { cleanup(); return; }
          heartbeat = setTimeout(beat, 25000);
          heartbeat.unref?.();
        })
        .catch(() => {
          // Loi bat ngo: giu ket noi, thu lai o nhip sau.
          heartbeat = setTimeout(beat, 25000);
          heartbeat.unref?.();
        });
    };
    heartbeat = setTimeout(beat, 25000);
    heartbeat.unref?.();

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
      hub.removeSubscriber(sub);
      require('../common/notify-bridge').unwatch(userId);
      const n = (streams.get(userId) || 1) - 1;
      if (n <= 0) streams.delete(userId); else streams.set(userId, n);
    };

    // res 'close' va 'error' la lifecycle THAT cua ket noi stream.
    res.on('close', cleanup);
    res.on('error', cleanup);
    // Socket-level: bat truong hop proxy cat TCP ma res khong phat close.
    if (res.socket) res.socket.on('close', cleanup);
    // Client chu dong dong (EventSource.close) => chuan hoa qua res.close.
    req.on('aborted', cleanup);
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
      title: 'Thông báo thử', body: 'Kênh realtime hoạt động.',
      link: '/notifications', idempotencyKey: 'test:' + req.user.id + ':' + Date.now(),
    });
    await notify.flushOutbox();
    return ok(res, { created: out.ids.length });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
