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
const rooms = new Map();
let seq = 0;

/** Tao 1 subscriber (1 ket noi SSE). */
function createSubscriber({ userId, res }) {
  const sub = { id: ++seq, userId: Number(userId), res, alive: true };
  if (!rooms.has(sub.userId)) rooms.set(sub.userId, new Set());
  rooms.get(sub.userId).add(sub);
  return sub;
}

function removeSubscriber(sub) {
  const set = rooms.get(sub.userId);
  if (!set) return;
  set.delete(sub);
  if (!set.size) rooms.delete(sub.userId);
}

/** So ket noi dang mo cua 1 user (nhieu tab / nhieu thiet bi). */
function connectionCount(userId) {
  const set = rooms.get(Number(userId));
  return set ? set.size : 0;
}

function totalConnections() {
  let n = 0;
  for (const set of rooms.values()) n += set.size;
  return n;
}

/** Ghi 1 frame SSE cho 1 subscriber. Tra false neu ket noi da hong. */
function writeFrame(sub, { id, event, data }) {
  try {
    let frame = '';
    if (id != null) frame += `id: ${id}\n`;
    if (event) frame += `event: ${event}\n`;
    frame += `data: ${JSON.stringify(data == null ? {} : data)}\n\n`;
    sub.res.write(frame);
    return true;
  } catch {
    sub.alive = false;
    return false;
  }
}

/**
 * Phat 1 su kien toi MOI ket noi cua 1 user. Khong bao gio nem:
 * loi mang cua 1 tab khong duoc lam hong transaction nghiep vu da commit.
 * @returns {number} so ket noi da ghi thanh cong
 */
function publish(userId, event, data) {
  const set = rooms.get(Number(userId));
  if (!set || !set.size) return 0;
  let sent = 0;
  for (const sub of [...set]) {
    if (!sub.alive) { removeSubscriber(sub); continue; }
    if (writeFrame(sub, { id: data && data.id, event, data })) sent++;
    else removeSubscriber(sub);
  }
  return sent;
}

/** Dong toan bo ket noi cua 1 user (dung khi token bi thu hoi / doi mat khau). */
function closeUser(userId, reason = 'revoked') {
  const set = rooms.get(Number(userId));
  if (!set) return 0;
  for (const sub of [...set]) {
    try { writeFrame(sub, { event: 'session', data: { reason } }); sub.res.end(); } catch { /* da dong */ }
    removeSubscriber(sub);
  }
  return set.size;
}

/** Dong tat ca (graceful shutdown). */
function closeAll() {
  for (const userId of [...rooms.keys()]) closeUser(userId, 'shutdown');
  rooms.clear();
}

module.exports = { createSubscriber, removeSubscriber, publish, connectionCount, totalConnections, closeUser, closeAll, writeFrame };
