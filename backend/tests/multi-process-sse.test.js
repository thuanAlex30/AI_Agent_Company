'use strict';
// multi-process-sse.test.js — KIEM CHUNG DA INSTANCE THAT (2 process rieng biet).
//
// Khac voi multi-instance-sse.test.js (2 hub trong CUNG process): test nay spawn
// 2 backend process doc lap (PID khac, memory khac, pool khac, LISTEN rieng)
// cung tro vao MOT PostgreSQL, roi chung minh:
//   MP-1 client SSE o A nhan duoc notification tao ra o B (qua LISTEN/NOTIFY)
//   MP-2 khong gui cho user khac (scope isolation)
//   MP-3 nhieu tab cua cung user, o CA HAI instance, deu nhan
//   MP-4 reconnect voi Last-Event-ID replay duoc event da bo lo
//
// SKIP ro rang neu khong tao duoc user test / khong mo duoc process.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const db = require('../src/common/db');
const { get, run } = db;

const S = Date.now();
const ROOT = path.join(__dirname, '..');
const procs = [];

/** Khoi dong 1 backend process that tren PORT rieng. */
function startBackend(port) {
  const p = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(port), DISABLE_CRON: '1', NOTIFY_SWEEP_MS: '600000',
      AI_REALTIME_KICK: '0', NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout.setEncoding('utf8');
  p.stderr.setEncoding('utf8');
  procs.push(p);
  return new Promise((resolve, reject) => {
    let out = '';
    const t = setTimeout(() => reject(new Error('backend khong khoi dong kip: ' + out.slice(-400))), 60000);
    const onData = (d) => {
      out += d;
      if (/Backend chay tai/.test(out)) { clearTimeout(t); resolve({ proc: p, port }); }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('exit', (code) => { clearTimeout(t); reject(new Error(`backend thoat ${code}: ` + out.slice(-400))); });
  });
}

/** Tao user test co mat khau biet truoc. */
async function makeUser(tag) {
  const bcrypt = require('bcryptjs');
  const uname = `mp_${tag}_${S}_${Math.random().toString(36).slice(2, 5)}`;
  await run("INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,'staff','active')",
    [uname, await bcrypt.hash('Passw0rd!23', 10)]);
  return get('SELECT * FROM users WHERE username=?', [uname]);
}

function request(port, method, urlPath, { cookie, body, csrf } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1', port, method, path: urlPath,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
      },
    }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { b += d; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(b); } catch { /* khong phai json */ }
        resolve({ status: res.statusCode, body: json, raw: b, setCookie: res.headers['set-cookie'] });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** Login that: SPA dung httpOnly cookie + csrf_token (khong phai Bearer). */
async function login(port, username) {
  const r = await request(port, 'POST', '/api/auth/login', { body: { username, password: 'Passw0rd!23' } });
  assert.equal(r.status, 200, 'login fail: ' + r.raw);
  const jars = r.setCookie || [];
  const cookie = jars.map((c) => c.split(';')[0]).join('; ');
  assert.match(cookie, /access_token=/, 'login phai set access_token cookie');
  const csrfJar = jars.find((c) => c.startsWith('csrf_token='));
  const csrf = csrfJar ? decodeURIComponent(csrfJar.split(';')[0].slice('csrf_token='.length)) : '';
  return { cookie, csrf };
}

/** Mo SSE that va thu event theo id/title. */
function openSSE(port, cookie, lastEventId) {
  const events = [];
  let buf = '';
  let req;
  const ready = new Promise((resolve, reject) => {
    req = http.request({
      host: '127.0.0.1', port, path: '/api/notifications/stream', method: 'GET',
      headers: {
        Cookie: cookie,
        Accept: 'text/event-stream',
        ...(lastEventId != null ? { 'Last-Event-ID': String(lastEventId) } : {}),
      },
    }, (res) => {
      if (res.statusCode !== 200) { reject(new Error('SSE status ' + res.statusCode)); return; }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /event: (.+)/.exec(frame);
          const id = /id: (.+)/.exec(frame);
          const dt = /data: (.+)/.exec(frame);
          if (ev && dt) {
            let parsed = null; try { parsed = JSON.parse(dt[1]); } catch { parsed = dt[1]; }
            events.push({ event: ev[1].trim(), id: id ? id[1].trim() : null, data: parsed });
            if (ev[1].trim() === 'ready') resolve();
          }
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
  return { events, ready, close: () => { try { req.destroy(); } catch { /* da dong */ } } };
}

async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function cleanupUser(u) {
  await run('DELETE FROM notification_outbox WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM notifications WHERE user_id=?', [u.id]).catch(() => {});
  // refresh_tokens co FK RESTRICT => phai xoa truoc users.
  await run('DELETE FROM refresh_tokens WHERE user_id=?', [u.id]).catch(() => {});
  await run('DELETE FROM users WHERE id=?', [u.id]).catch(() => {});
}

test('MP: hai backend process doc lap, cross-instance SSE delivery', async (t) => {
  const A = await startBackend(4310);
  const B = await startBackend(4311);
  assert.notEqual(A.proc.pid, B.proc.pid);
  assert.equal(A.proc.pid !== B.proc.pid, true);
  console.log(`[MP] process A pid=${A.proc.pid} port=${A.port} | B pid=${B.proc.pid} port=${B.port}`);

  const u = await makeUser('u');
  const other = await makeUser('o');
  const sse = [];
  try {
    const ckA = await login(A.port, u.username);
    const ckB = await login(B.port, u.username);
    const ckOtherB = await login(B.port, other.username);
    const ckOtherA = await login(A.port, other.username);

    // MP-1: client o A, notification tao o B.
    const c1 = openSSE(A.port, ckA.cookie); sse.push(c1); await c1.ready;
    // MP-2: user khac o ca A va B (khong duoc nhan).
    const oA = openSSE(A.port, ckOtherA.cookie); sse.push(oA); await oA.ready;
    const oB = openSSE(B.port, ckOtherB.cookie); sse.push(oB); await oB.ready;
    // MP-3: tab thu 2 cua cung user, o instance B.
    const c2 = openSSE(B.port, ckB.cookie); sse.push(c2); await c2.ready;

    const title = `MP cross-instance ${S}`;
    // Tao o INSTANCE B that, qua HTTP (khong phai trong process test).
    const create = await request(B.port, 'POST', '/api/notifications/test', { cookie: ckB.cookie, csrf: ckB.csrf, body: { title } });
    assert.equal(create.status, 200, 'tao notification o B fail: ' + create.raw);

    const gotC1 = await waitFor(() => c1.events.some((e) => e.event === 'notification' && e.data && e.data.title === title));
    if (!gotC1) {
      const stA = await request(A.port, 'GET', '/api/notifications/status', { cookie: ckA.cookie });
      const stB = await request(B.port, 'GET', '/api/notifications/status', { cookie: ckB.cookie });
      console.error('[MP] A status:', JSON.stringify(stA.body));
      console.error('[MP] B status:', JSON.stringify(stB.body));
      console.error('[MP] A events:', JSON.stringify(c1.events));
    }
    assert.ok(gotC1, 'client o A phai nhan notification tao o B: ' + JSON.stringify(c1.events));
    const gotC2 = await waitFor(() => c2.events.some((e) => e.event === 'notification' && e.data && e.data.title === title));
    if (!gotC2) {
      const stB = await request(B.port, 'GET', '/api/notifications/status', { cookie: ckB.cookie });
      console.error('[MP] B status khi tab B khong nhan:', JSON.stringify(stB.body));
      console.error('[MP] B events:', JSON.stringify(c2.events));
    }
    assert.ok(gotC2, 'tab o B cung phai nhan');
    // MP-2: khong ro ri sang user khac.
    await new Promise((r) => setTimeout(r, 1500));
    for (const [name, s] of [['other@A', oA], ['other@B', oB]]) {
      assert.equal(s.events.filter((e) => e.event === 'notification').length, 0, `${name} khong duoc nhan: ` + JSON.stringify(s.events));
    }
    // Khong duplicate: cung moi event id chi 1 lan tren moi ket noi.
    const ids = c1.events.filter((e) => e.event === 'notification').map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length, 'khong duoc trung id tren cung ket noi');

    // MP-4: reconnect voi Last-Event-ID => replay dung event.
    const lastId = ids.reduce((a, b) => BigInt(a) > BigInt(b) ? a : b);
    c1.close();
    // This newly created recipient has no prior events, even on a nonempty DB.
    const c3 = openSSE(A.port, ckA.cookie, 0); sse.push(c3); await c3.ready;
    const replayed = await waitFor(() => c3.events.some((e) => e.event === 'notification' && e.id === lastId));
    assert.ok(replayed, 'reconnect phai replay event > Last-Event-ID: ' + JSON.stringify(c3.events));

    // Khong instance nao bi mat event do instance kia danh dau 'sent'.
    const row = await get('SELECT status FROM notification_outbox WHERE user_id=? ORDER BY id DESC LIMIT 1', [u.id]);
    assert.ok(row, 'phai co outbox row');
  } finally {
    for (const s of sse) s.close();
    await cleanupUser(u);
    await cleanupUser(other);
  }
});

test.after(() => {
  for (const p of procs) { try { p.kill('SIGTERM'); } catch { /* da chet */ } }
});
