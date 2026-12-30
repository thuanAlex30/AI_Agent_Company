// notify-hub.js — kenh REALTIME server -> client bang SSE (Server-Sent Events).
//
// Vi sao SSE (khong phai Socket.IO/WebSocket):
//   - Du an dang la Express 4 + React, KHONG co socket.io/ws trong dependency.
//     Them thu vien moi la thay doi ha tang cho ca 3 tang (backend, frontend, deploy).
//   - Notification la luong MOT CHIEU server -> client: hanh dong cua nguoi dung
//     (danh dau da doc, doi tuy chon) di qua REST thuong, co CSRF + RBAC san.
//   - SSE la giao thuc native cua trinh duyet (EventSource) va cua Express (res.write),
//     co san RECONNECT tu dong + Last-Event-ID de phat lai thong bao bi lo.
//
// Nguyen tac bao mat:
//   - Room chi theo USER ID lay tu token da xac thuc o server (req.user.id),
//     KHONG bao gio theo gia tri client gui len.
//   - Moi ket noi thuoc dung 1 user; publish(userId) chi ghi vao cac ket noi cua user do.
//   - Khong broadcast: khong co "room chung" nao ca.
//   - Ket noi bi dong khi token het han (server tu kiem tra dinh ky).

/** Map<UserId, Set<Subscriber>> */
const { asNumericId } = require('./db');
const rooms = new Map();
let seq = 0;

/** Tao 1 subscriber (1 ket noi SSE). */
function createSubscriber({ userId, res, user = null, replaying = false }) {
  const uid = asNumericId(userId);
  if (uid == null) throw new TypeError('Invalid subscriber id');
  const sub = { id: ++seq, userId: uid, res, user, alive: true, pending: replaying ? new Map() : null, replaying };
  if (!rooms.has(sub.userId)) rooms.set(sub.userId, new Set());
  rooms.get(sub.userId).add(sub);
  return sub;
}

/**
 * Go 1 subscriber. IDEMPOTENT: goi nhieu lan (req close + res close + loi mang)
 * chi co tac dung 1 lan => khong tru sai bo dem va khong xoa nham ket noi khac.
 * @returns {boolean} true neu lan goi nay thuc su xoa
 */
function removeSubscriber(sub) {
  if (!sub || sub.removed) return false;
  sub.removed = true;
  sub.alive = false;
  const set = rooms.get(sub.userId);
  if (!set) return true;
  set.delete(sub);
  if (!set.size) {
    rooms.delete(sub.userId);
    require('./notify-bridge').unwatch(sub.userId);
  }
  return true;
}

/** So ket noi dang mo cua 1 user (nhieu tab / nhieu thiet bi). */
function connectionCount(userId) {
  const set = rooms.get(asNumericId(userId));
  return set ? set.size : 0;
}

function totalConnections() {
  let n = 0;
  for (const set of rooms.values()) n += set.size;
  return n;
}

/** Danh sach user_id dang co it nhat 1 ket noi (de quet outbox dung pham vi). */
function connectedUserIds() {
  const out = [];
  for (const [userId, set] of rooms.entries()) if (set.size) out.push(userId);
  return out;
}

// A detached stream must reconnect. Otherwise heartbeats can keep a tab
// apparently live after its subscription has already been removed.
function disconnectStream(res) {
  try { if (res && !res.destroyed && !res.writableEnded) res.destroy?.(); } catch { /* socket closed */ }
}

/** Ghi 1 frame SSE cho 1 subscriber. Tra false neu ket noi da hong. */
function writeFrame(sub, { id, event, data }) {
  if (!sub.alive) return false;
  try {
    const res = sub.res;
    // Kiem tra TRUOC khi ghi: neu socket da dong thi write() nem/bo qua im lang
    // va ket noi chet se ton tai vo thoi han neu khong bi phat hien.
    if (!res || res.writableEnded || res.destroyed || (res.socket && res.socket.destroyed)) {
      sub.alive = false;
      return false;
    }
    let frame = '';
    if (id != null) frame += `id: ${id}\n`;
    if (event) frame += `event: ${event}\n`;
    frame += `data: ${JSON.stringify(data == null ? {} : data)}\n\n`;
    if (res.writableNeedDrain) {
      disconnectStream(res);
      sub.alive = false;
      return false;
    }
    if (res.write(frame) === false && !sub.replaying && !sub.drainWait) {
      sub.drainWait = waitForDrain(res).then(ok => {
        sub.drainWait = null;
        if (!ok) removeSubscriber(sub);
      });
    }
    return true;
  } catch {
    sub.alive = false;
    disconnectStream(sub.res);
    return false;
  }
}

/**
 * Phat 1 su kien toi MOI ket noi cua 1 user. Khong bao gio nem:
 * loi mang cua 1 tab khong duoc lam hong transaction nghiep vu da commit.
 * @returns {number} so ket noi da ghi thanh cong
 */
function publish(userId, event, data) {
  const set = rooms.get(asNumericId(userId));
  if (!set || !set.size) return 0;
  let sent = 0;
  for (const sub of [...set]) {
    if (!sub.alive) { removeSubscriber(sub); continue; }
    if (sub.replaying && event === 'notification') {
      // The initial snapshot and concurrent delivery overlap. Drain once replay finishes.
      if (sub.pending.size >= 1000 && !sub.pending.has(data.id)) { disconnectStream(sub.res); removeSubscriber(sub); continue; }
      sub.pending.set(data.id, data);
      sent++;
      continue;
    }
    if (event === 'notification' && sub.historyThrough != null && BigInt(data.id) <= BigInt(sub.historyThrough)) {
      // Already represented by this connection's REST snapshot. A late commit
      // still warrants a fresh snapshot, but must not trigger sound or a badge increment.
      if (!sub.syncQueued) {
        sub.syncQueued = true;
        queueMicrotask(() => {
          sub.syncQueued = false;
          if (sub.alive && !writeFrame(sub, { event: 'inbox-sync', data: {} })) removeSubscriber(sub);
        });
      }
      sent++;
      continue;
    }
    if (writeFrame(sub, { id: data && data.id, event, data })) sent++;
    else removeSubscriber(sub);
  }
  return sent;
}

/**
 * Dong toan bo ket noi cua 1 user (dung khi token bi thu hoi / doi mat khau / logout).
 *
 * LOI CU (da sua): truoc day ham xoa het subscriber ROI moi `return set.size`
 * => luon tra ve 0, nen khong the biet da dong bao nhieu ket noi. Gio dem TRUOC
 * khi xoa va tra ve so thuc.
 */
function closeUser(userId, reason = 'revoked', family = null) {
  const set = rooms.get(asNumericId(userId));
  if (!set) return 0;
  const subs = [...set].filter(sub => !family || sub.user?.sid === family);
  const closed = subs.length;
  for (const sub of subs) {
    // Bao cho client biet phien bi thu hoi de no khong reconnect vo han.
    try { writeFrame(sub, { event: 'session', data: { reason } }); } catch { /* da dong */ }
    try { sub.res.end(); } catch { /* da dong */ }
    removeSubscriber(sub);
  }
  return closed;
}

/** Dong tat ca (graceful shutdown). */
function closeAll() {
  for (const userId of [...rooms.keys()]) closeUser(userId, 'shutdown');
  rooms.clear();
}

/** Ghi chuoi tho (vd heartbeat ': ping') — tra false neu ket noi da dong. */
function writeRaw(res, text) {
  try {
    if (!res || res.writableEnded || res.destroyed || (res.socket && res.socket.destroyed)) return false;
    if (res.writableNeedDrain) { disconnectStream(res); return false; }
    res.write(text);
    return true;
  } catch { disconnectStream(res); return false; }
}

// Replay can await drain. Live publishers never block other users behind a slow tab.
function waitForDrain(res, timeoutMs = 10000) {
  if (res.destroyed || res.writableEnded) return Promise.resolve(false);
  if (!res.writableNeedDrain) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (ok) => {
      clearTimeout(timer);
      res.off('drain', drained);
      res.off('close', closed);
      res.off('error', closed);
      resolve(ok);
    };
    const drained = () => finish(true);
    const closed = () => finish(false);
    const timer = setTimeout(() => { closed(); disconnectStream(res); }, timeoutMs);
    timer.unref?.();
    res.once('drain', drained);
    res.once('close', closed);
    res.once('error', closed);
  });
}

function invalidate(topic, permission, dept, ownerId) {
  const { roleHas } = require('./notify');
  const { canAccessDept } = require('./scope');
  for (const set of rooms.values()) for (const sub of set) {
    if (!sub.alive || !sub.user) continue;
    const own = ownerId && asNumericId(ownerId) === sub.userId;
    if (!own && (!roleHas(sub.user.role, permission) || !canAccessDept(sub.user, dept))) continue;
    if (!writeFrame(sub, { event: 'invalidate', data: { topic } })) removeSubscriber(sub);
  }
}

async function validateRoom(userId) {
  const room = rooms.get(userId);
  if (!room) return false;
  const identities = new Map();
  for (const sub of [...room]) {
    if (!sub.user?.role) continue;
    const key = JSON.stringify([sub.user.sid, sub.user.av, sub.user.role, sub.user.employee_code, sub.user.dept_code]);
    if (!identities.has(key)) identities.set(key, await require('./auth').isSessionStillValid(userId, sub.user.av, sub.user));
    const valid = identities.get(key);
    if (rooms.get(userId) !== room) return false;
    if (!valid) {
      if (room.has(sub)) {
        writeFrame(sub, { event:'session', data:{ reason:'revoked' } });
        removeSubscriber(sub);
        sub.res.end();
      }
      continue;
    }
  }
  return rooms.get(userId) === room && room.size > 0;
}

module.exports = { validateRoom, invalidate, waitForDrain, createSubscriber, removeSubscriber, publish, connectionCount, totalConnections, connectedUserIds, closeUser, closeAll, writeFrame, writeRaw };
