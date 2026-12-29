// notifications-stream.test.js — INTEGRATION test cho kenh SSE qua HTTP THAT.
//
// Vi sao can file rieng: bo test `notifications.test.js` chi kiem tra ham
// `notify`/`hub` o muc don vi. Loi P0 da xay ra (subscriber bi xoa ngay sau khi
// mo ket noi vi `req.on('close')`) KHONG THE phat hien bang cach goi ham —
// phai mo mot ket noi HTTP that va quan sat ket noi con song hay khong.
//
// Cac kich ban:
//   1. Ket noi mo -> van song sau khi vao event loop (khong bi cleanup som).
//   2. User A nhan thong bao cua A, KHONG nhan cua B.
//   3. Nhieu tab cung user -> tat ca deu nhan.
//   4. Client dong -> subscriber duoc giai phong (khong ro ri).
//   5. closeUser tra ve SO ket noi that (loi cu: luon tra 0).
//   6. Logout dong stream.
//   7. Server shutdown dong het, khong con subscriber.
//   8. Reconnect voi Last-Event-ID phat lai thong bao bi lo.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const http = require('node:http');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/server');
const { get, run, all } = require('../src/common/db');
const hub = require('../src/common/notify-hub');
const notify = require('../src/common/notify');

const S = Date.now();

async function mkUser({ username, role, empCode, dept }) {
  const hash = await bcrypt.hash('Stream@12345', 8);
  await run('INSERT INTO employees(code,name,dept_code,title,status) VALUES(?,?,?,?,?)',
    [empCode, 'NV ' + empCode, dept, 'Nhan vien', 'active']);
  await run('INSERT INTO users(employee_code,username,password_hash,role) VALUES(?,?,?,?)',
    [empCode, username, hash, role]);
  const u = await get('SELECT * FROM users WHERE username=?', [username]);
  const r = await request(app).post('/api/auth/login').send({ username, password: 'Stream@12345' });
  assert.equal(r.status, 200, 'login fail: ' + JSON.stringify(r.body));
  return { id: Number(u.id), token: r.body.data.token };
}

/**
 * Mo 1 ket noi SSE THAT toi server, tra ve bo dieu khien.
 * Dung http.request truc tiep (khong qua supertest) de giu socket mo lau dai.
 */
function openStream(token) {
  return new Promise((resolve, reject) => {
    const port = app.get('__testPort');
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/notifications/stream', method: 'GET',
      headers: { Authorization: 'Bearer ' + token, Accept: 'text/event-stream' },
    }, (res) => {
      let buf = '';
      const frames = [];
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (raw.startsWith(':')) continue;      // heartbeat/comment
          const ev = /^event: (.+)$/m.exec(raw);
          const dt = /^data: (.+)$/m.exec(raw);
          frames.push({ event: ev ? ev[1] : null, data: dt ? JSON.parse(dt[1]) : null });
        }
      });
      resolve({ res, frames, status: res.statusCode, close: () => req.destroy() });
    });
    req.on('error', reject);
    req.end();
  });
}

/** Cho toi khi dieu kien dung (poll ngan, khong sleep co dinh). */
async function waitFor(fn, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

let server;
let port;
test.before(async () => {
  // Server that tren cong ngau nhien — can thiet de HTTP keep-alive hoat dong
  // dung nhu production (supertest dong socket sau moi request).
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  app.set('__testPort', port);
});
test.after(async () => {
  hub.closeAll();
  await new Promise((r) => server.close(r));
});

test('SSE: ket noi van SONG sau khi mo (khong bi cleanup ngay)', async () => {
  const u = await mkUser({ username: `st_alive_${S}`, role: 'sales', empCode: `STA-${S}`, dept: 'sales' });
  const st = await openStream(u.token);
  assert.equal(st.status, 200);
  // Doi vai vong event loop + 400ms: neu cleanup gan sai lifecycle thi
  // subscriber da bi xoa ngay tai day (day chinh la loi P0 cu).
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(hub.connectionCount(u.id), 1, 'ket noi phai con trong hub sau khi mo');
  // Va thuc su nhan duoc du lieu qua socket that.
  const got = await waitFor(() => st.frames.some((f) => f.event === 'ready'));
  assert.ok(got, 'phai nhan su kien ready qua HTTP');
  st.close();
  await waitFor(() => hub.connectionCount(u.id) === 0);
  assert.equal(hub.connectionCount(u.id), 0, 'dong client => phai giai phong subscriber');
});

test('SSE: chi nhan thong bao cua CHINH MINH (khong lo sang user khac)', async () => {
  const a = await mkUser({ username: `st_a_${S}`, role: 'sales', empCode: `STA2-${S}`, dept: 'sales' });
  const b = await mkUser({ username: `st_b_${S}`, role: 'sales', empCode: `STB2-${S}`, dept: 'sales' });
  const sa = await openStream(a.token);
  const sb = await openStream(b.token);
  await waitFor(() => sa.frames.length && sb.frames.length);

  // Phat rieng cho A.
  hub.publish(a.id, 'notification', { id: 777001, title: 'chi cua A' });
  await waitFor(() => sa.frames.some((f) => f.data && f.data.id === 777001));
  assert.ok(sa.frames.some((f) => f.data && f.data.id === 777001), 'A phai nhan');
  assert.ok(!sb.frames.some((f) => f.data && f.data.id === 777001), 'B KHONG duoc nhan');

  sa.close(); sb.close();
});

test('SSE: nhieu tab cung user -> tat ca deu nhan', async () => {
  const u = await mkUser({ username: `st_tabs_${S}`, role: 'manager', empCode: `STT-${S}`, dept: 'sales' });
  const t1 = await openStream(u.token);
  const t2 = await openStream(u.token);
  const t3 = await openStream(u.token);
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 3), 'phai co 3 ket noi');

  hub.publish(u.id, 'notification', { id: 777002, title: 'ca 3 tab' });
  for (const t of [t1, t2, t3]) {
    assert.ok(await waitFor(() => t.frames.some((f) => f.data && f.data.id === 777002)),
      'moi tab phai nhan');
  }
  t1.close(); t2.close(); t3.close();
  await waitFor(() => hub.connectionCount(u.id) === 0);
});

test('hub.closeUser tra ve SO KET NOI THAT (loi cu: luon tra 0)', async () => {
  const u = await mkUser({ username: `st_close_${S}`, role: 'sales', empCode: `STC-${S}`, dept: 'sales' });
  const s1 = await openStream(u.token);
  const s2 = await openStream(u.token);
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 2));

  const closed = hub.closeUser(u.id, 'test_revoke');
  assert.equal(closed, 2, 'phai tra ve 2 (truoc day tra 0 vi set.size da bi xoa)');
  assert.equal(hub.connectionCount(u.id), 0);

  // Client phai nhan 'session' de biet khong duoc reconnect vo han.
  assert.ok(await waitFor(() => s1.frames.some((f) => f.event === 'session')),
    'client phai duoc bao phien bi thu hoi');
  s1.close(); s2.close();
});

test('SSE: logout dong stream cua user do', async () => {
  const u = await mkUser({ username: `st_logout_${S}`, role: 'sales', empCode: `STL-${S}`, dept: 'sales' });
  const st = await openStream(u.token);
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 1));

  const other = await request(app).post('/api/auth/login').send({ username: `st_logout_${S}`, password:'Stream@12345' }).expect(200);
  const second = await openStream(other.body.data.token);
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 2));
  const lo = await request(app).post('/api/auth/logout')
    .set('Authorization', 'Bearer ' + u.token)
    .send({ refresh: 'dummy-refresh-to-trigger-path' });
  assert.equal(lo.status, 200, JSON.stringify(lo.body));

  const gone = await waitFor(() => hub.connectionCount(u.id) === 1, 2000);
  await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + u.token).expect(401);
  await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + other.body.data.token).expect(200);
  second.close();
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 0));
  assert.ok(gone, 'logout phai dong ket noi realtime (neu khong, token chet ma stream van song)');
  st.close();
});

test('V29 slow SSE subscriber cannot block another tab or leak drain listeners', async () => {
  const slow = new (require('node:events').EventEmitter)();
  slow.write = () => { slow.writableNeedDrain = true; return false; };
  slow.destroy = () => slow.emit('close');
  const id = 987654321;
  const sub = hub.createSubscriber({userId:id,res:slow});
  const other = hub.createSubscriber({userId:id,res:{write:()=>true}});
  try {
    assert.equal(hub.publish(id, 'notice', {}), 2);
    const pending = sub.drainWait;
    assert.equal(hub.publish(id, 'notice', {}), 1);
    await pending;
    assert.equal(hub.connectionCount(id), 1);
    assert.equal(slow.eventNames().length, 0);
  } finally { hub.removeSubscriber(sub); hub.removeSubscriber(other); }
});

test('SSE: server shutdown dong het, khong de lai subscriber', async () => {
  const u = await mkUser({ username: `st_down_${S}`, role: 'sales', empCode: `STD-${S}`, dept: 'sales' });
  await openStream(u.token);
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 1));
  hub.closeAll();
  assert.equal(hub.totalConnections(), 0, 'closeAll phai xoa sach moi subscriber');
});

test('SSE: reconnect voi Last-Event-ID phat lai thong bao bi lo', async () => {
  const u = await mkUser({ username: `st_replay_${S}`, role: 'sales', empCode: `STR-${S}`, dept: 'sales' });
  // Tao 2 thong bao that trong DB.
  const out = await notify.notify(null, [u.id], {
    eventType: 'system.test', category: 'system', priority: 'low',
    title: 'replay 1', body: 'x', idempotencyKey: `replay1:${S}:${u.id}`,
  });
  await notify.flushOutbox();
  const firstId = Number(out.ids[0]);
  assert.ok(firstId > 0);
  await notify.notify(null, [u.id], {
    eventType: 'system.test', category: 'system', priority: 'low',
    title: 'replay 2', body: 'y', idempotencyKey: `replay2:${S}:${u.id}`,
  });
  await notify.flushOutbox();

  // Ket noi lai nhu the da nhan toi `firstId` truoc khi mat mang.
  const st = await new Promise((resolve, reject) => {
    const rq = http.request({
      host: '127.0.0.1', port, path: '/api/notifications/stream', method: 'GET',
      headers: {
        Authorization: 'Bearer ' + u.token, Accept: 'text/event-stream',
        'Last-Event-ID': String(firstId),
      },
    }, (res) => {
      let buf = ''; const frames = [];
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 2);
          if (raw.startsWith(':')) continue;
          const ev = /^event: (.+)$/m.exec(raw);
          const dt = /^data: (.+)$/m.exec(raw);
          frames.push({ event: ev ? ev[1] : null, data: dt ? JSON.parse(dt[1]) : null });
        }
      });
      resolve({ frames, close: () => rq.destroy() });
    });
    rq.on('error', reject);
    rq.end();
  });

  const replayed = await waitFor(() => st.frames.filter((f) => f.event === 'notification').length >= 1);
  assert.ok(replayed, 'phai phat lai thong bao moi hon Last-Event-ID');
  const ids = st.frames.filter((f) => f.event === 'notification').map((f) => f.data.id);
  assert.ok(!ids.includes(firstId), 'khong phat lai chinh thong bao da nhan');
  st.close();
});

test('SSE: replay nhieu hon MOT batch (tran 200) khong bo sot event', async () => {
  // Loi cu: replay chi chay MOT lan voi LIMIT 50 => client bo lo >50 event mat vinh vien.
  const u = await mkUser({ username: `st_batch_${S}`, role: 'sales', empCode: `STB-${S}`, dept: 'sales' });
  // Tao 260 notification (nhieu hon 1 batch) truc tiep trong DB cho nhanh.
  const N = 260;
  await run(`INSERT INTO notifications(user_id,event_type,category,priority,title,idempotency_key)
    SELECT ?, 'system.test', 'system', 'low', 'batch-'||g, 'stbatch:${S}:'||g
      FROM generate_series(1,?) g`, [u.id, N]);
  const rows = await all('SELECT id FROM notifications WHERE user_id=? ORDER BY id', [u.id]);
  assert.equal(rows.length, N);
  const firstId = Number(rows[0].id);
  const lastId = Number(rows[N - 1].id);

  const frames = await new Promise((resolve, reject) => {
    const rq = http.request({
      host: '127.0.0.1', port, path: '/api/notifications/stream', method: 'GET',
      headers: { Authorization: 'Bearer ' + u.token, Accept: 'text/event-stream', 'Last-Event-ID': String(firstId - 1) },
    }, (res) => {
      let buf = ''; const out = [];
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 2);
          if (raw.startsWith(':')) continue;
          const ev = /^event: (.+)$/m.exec(raw);
          const id = /^id: (.+)$/m.exec(raw);
          if (ev && id) out.push({ event: ev[1], id: Number(id[1]) });
        }
      });
      resolve({ out, close: () => rq.destroy() });
    });
    rq.on('error', reject);
    rq.end();
  });
  const got = await waitFor(() => frames.out.filter((f) => f.event === 'notification').length >= N);
  assert.ok(got, `phai replay du ${N} event, nhan duoc ${frames.out.length}`);
  const ids = frames.out.filter((f) => f.event === 'notification').map((f) => f.id);
  // Khong bo sot event nao trong khoang (firstId-1, lastId].
  assert.deepEqual(ids, rows.map((r) => Number(r.id)), 'phai nhan dung thu tu, khong thieu, khong trung');
  frames.close();
});

test('SSE: user bi khoa -> heartbeat dong ket noi (kiem tra phien dinh ky)', async () => {
  const u = await mkUser({ username: `st_lock_${S}`, role: 'sales', empCode: `STK-${S}`, dept: 'sales' });
  const st = await openStream(u.token);
  assert.ok(await waitFor(() => hub.connectionCount(u.id) === 1));

  // Kiem tra ham duoc dung boi heartbeat phai bao "khong con hop le".
  const auth = require('../src/common/auth');
  assert.equal(await auth.isSessionStillValid(u.id, 1), true, 'phien binh thuong phai hop le');
  await auth.lockUser(u.id, 'test-admin', 5);
  assert.equal(await auth.isSessionStillValid(u.id, 1), false, 'user bi khoa => khong hop le');
  st.close();
});
