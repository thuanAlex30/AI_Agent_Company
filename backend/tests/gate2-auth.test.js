// gate2-auth.test.js — PHASE 2 (GATE 2): khoa hoi quy cho B1, B2, B4, B9, B10.
//
//   g2-1: 6 lan sai => locked_until = now + 15' (UTC), kiem o ca TZ=UTC va TZ=Asia/Ho_Chi_Minh
//   g2-2: token bi revoke vi session_limit => 401 nhung session KHAC van song
//   g2-3: token 'rotated' bi dung lai => thu hoi ca ho token
//   g2-4: refresh thieu CSRF => 403; login cookie KHONG tra refresh trong body
//   g2-5: JWT alg:none / secret mac dinh => 401
//   g2-6: doi role => access token cu bi tu choi
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
require('./setup');

const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const app = require('../src/server');
const db = require('../src/common/db');

async function mkUser(role = 'staff') {
  const uname = 'g2_' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
  const hash = await bcrypt.hash('Gate2@Passw0rd', 10);
  await db.run('INSERT INTO users(username,password_hash,role) VALUES(?,?,?)', [uname, hash, role]);
  return { username: uname, password: 'Gate2@Passw0rd', row: await db.get('SELECT * FROM users WHERE username=?', [uname]) };
}

// ---------------------------------------------------------------------------
test('V29 nested routers share only the current GET identity check', async t => {
  const u = await mkUser('sales');
  const auth = require('../src/common/auth');
  const session = await auth.login(u.username, u.password);
  const get = db.get;
  let checks = 0;
  t.mock.method(db, 'get', async (sql, ...args) => {
    if (sql.includes('s.session_family') && sql.includes('u.auth_version')) checks++;
    return get(sql, ...args);
  });
  const read = () => request(app).get('/api/notifications').set('Authorization', 'Bearer ' + session.token);
  await read().expect(200);
  assert.equal(checks, 1);
  await auth.logout(session.refresh);
  await read().expect(401);
  assert.equal(checks, 2);
});

test('V29 concurrent rotation detects reuse and logout follows only its own family', async () => {
  const u = await mkUser('sales');
  const auth = require('../src/common/auth');
  const login = () => auth.login(u.username, u.password);
  const me = s => request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + s.token);
  const first = await login();
  const pair = await Promise.allSettled([auth.refresh(first.refresh), auth.refresh(first.refresh)]);
  assert.equal(pair.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal((await me(pair.find(x => x.status === 'fulfilled').value)).status, 401);
  const a = await login();
  const b = await login();
  const next = await auth.refresh(a.refresh);
  await auth.logout(a.refresh);
  assert.equal((await me(next)).status, 401);
  assert.equal((await me(b)).status, 200);
});

// g2-1: khoa tai khoan 15 phut, dung o 2 timezone
// ---------------------------------------------------------------------------
test('V31 concurrent failures count once each and revoke previous sessions', async () => {
  const u = await mkUser();
  const auth = require('../src/common/auth');
  const session = await auth.login(u.username, u.password);
  await Promise.all(Array.from({ length:auth.LOCK_THRESHOLD }, () =>
    assert.rejects(auth.login(u.username, 'incorrect-password'), { code:'AUTH' })));
  const locked = await db.get('SELECT failed_attempts,locked_until FROM users WHERE id=?', [u.row.id]);
  assert.equal(locked.failed_attempts, auth.LOCK_THRESHOLD);
  assert.ok(new Date(locked.locked_until) > new Date());
  await db.run('UPDATE users SET locked_until=NULL WHERE id=?', [u.row.id]);
  await assert.rejects(auth.refresh(session.refresh), { code:'AUTH' });
});

test('g2-1: 6 lan sai => locked_until = now+15 phut (2 timezone)', async () => {
  const u = await mkUser();
  for (let i = 0; i < 6; i++) {
    const r = await request(app).post('/api/auth/login').send({ username: u.username, password: 'sai-mat-khau' });
    assert.equal(r.status, 401, 'lan sai ' + i + ' phai 401');
  }
  const row = await db.get('SELECT failed_attempts, locked_until FROM users WHERE id=?', [u.row.id]);
  assert.ok(row.locked_until, 'phai co locked_until sau 6 lan sai');
  const lockedStr = row.locked_until instanceof Date
    ? row.locked_until.toISOString()
    : (String(row.locked_until).includes('Z') || /[+-]\d{2}:?\d{2}$/.test(String(row.locked_until))
      ? new Date(row.locked_until).toISOString()
      : new Date(String(row.locked_until).replace(' ', 'T') + 'Z').toISOString());
  const diffMin = (new Date(lockedStr).getTime() - Date.now()) / 60000;
  assert.ok(diffMin > 10 && diffMin <= 15.5, 'locked_until phai ~15 phut nua, thuc te: ' + diffMin.toFixed(1));

  // Dang nhap dung trong luc khoa van bi tu choi.
  const blocked = await request(app).post('/api/auth/login').send({ username: u.username, password: u.password });
  assert.equal(blocked.status, 401, 'tai khoan dang khoa phai tu choi ke ca mat khau dung');

  // Kiem tra doc lap duoi 2 timezone: cung mot moc UTC phai cho cung ket qua.
  const script = `
    process.env.NODE_ENV='test';
    const { isExpired } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'common', 'db.js'))});
    const locked = ${JSON.stringify(lockedStr)};
    const now = ${JSON.stringify(new Date().toISOString())};
    process.stdout.write(String(isExpired(locked, now)));
  `;
  for (const tz of ['UTC', 'Asia/Ho_Chi_Minh']) {
    const out = execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: tz } }).toString();
    assert.equal(out, 'false', `TZ=${tz}: khoa con hieu luc phai la chua het han`);
  }
  await db.run("UPDATE users SET failed_attempts=0, failed_window_start=NULL, locked_until=NULL WHERE id=?", [u.row.id]);
});

// ---------------------------------------------------------------------------
// g2-2: session_limit khong thu hoi ca ho
// ---------------------------------------------------------------------------
test('g2-2: token bi session_limit => 401 nhung session khac van song', async () => {
  const u = await mkUser();
  const a = await request(app).post('/api/auth/login').send({ username: u.username, password: u.password });
  const b = await request(app).post('/api/auth/login').send({ username: u.username, password: u.password });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  // Gia lap token A bi thu hoi do vuot gioi han phien.
  const ra = a.headers['set-cookie'].find((c) => c.startsWith('refresh_token=')).split(';')[0].split('=')[1];
  await db.run("UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='session_limit' WHERE token_hash=?",
    [require('crypto').createHash('sha256').update(ra).digest('hex')]);

  const reuseA = await request(app).post('/api/auth/refresh').send({ refresh: ra });
  assert.equal(reuseA.status, 401, 'token session_limit phai 401');
  // Session B van phai song (KHONG bi thu hoi ca ho).
  const rb = b.headers['set-cookie'].find((c) => c.startsWith('refresh_token=')).split(';')[0].split('=')[1];
  const okB = await request(app).post('/api/auth/refresh').send({ refresh: rb });
  assert.equal(okB.status, 200, 'session khac phai con song: ' + JSON.stringify(okB.body));
});

// ---------------------------------------------------------------------------
// g2-3: token rotated bi dung lai => thu hoi ca ho
// ---------------------------------------------------------------------------
test('g2-3: dung lai token rotated => thu hoi ca ho token', async () => {
  const u = await mkUser();
  const r = await request(app).post('/api/auth/login').send({ username: u.username, password: u.password });
  const old = r.headers['set-cookie'].find((c) => c.startsWith('refresh_token=')).split(';')[0].split('=')[1];
  const first = await request(app).post('/api/auth/refresh').send({ refresh: old });
  assert.equal(first.status, 200);
  const second = await request(app).post('/api/auth/refresh').send({ refresh: old });
  assert.equal(second.status, 401, 'reuse phai 401');
  const alive = await db.all('SELECT id FROM refresh_tokens WHERE user_id=? AND revoked IS NOT TRUE', [u.row.id]);
  assert.equal(alive.length, 0, 'reuse phai thu hoi TOAN BO token cua user');
});

// ---------------------------------------------------------------------------
// g2-4: CSRF cho refresh + body khong chua token
// ---------------------------------------------------------------------------
test('g2-4: refresh thieu CSRF => 403; login khong tra refresh trong body', async () => {
  const u = await mkUser();
  // Che do cookie (khong phai test-mode Bearer) — day la hanh vi trinh duyet that.
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    const r = await request(app).post('/api/auth/login').send({ username: u.username, password: u.password });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // B4: khi dung cookie, body KHONG duoc chua refresh/token.
    assert.equal(r.body.data.refresh, undefined, 'body khong duoc chua refresh');
    assert.equal(r.body.data.token, undefined, 'body khong duoc chua access token');
    assert.ok(r.body.data.csrf_token, 'van phai tra csrf_token');

    const cookies = r.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
    const noCsrf = await request(app).post('/api/auth/refresh').set('Cookie', cookies).send({});
    assert.equal(noCsrf.status, 403, 'refresh thieu CSRF phai 403');
    const withCsrf = await request(app).post('/api/auth/refresh').set('Cookie', cookies)
      .set('X-CSRF-Token', r.body.data.csrf_token).send({});
    assert.equal(withCsrf.status, 200, JSON.stringify(withCsrf.body));
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

// ---------------------------------------------------------------------------
// g2-5: JWT alg:none / secret mac dinh => 401
// ---------------------------------------------------------------------------
test('g2-5: JWT alg:none va secret mac dinh deu bi tu choi', async () => {
  const u = await mkUser();
  const noneTok = jwt.sign({ sub: u.row.id, username: u.username, role: 'owner', av: 1 }, '', { algorithm: 'none' });
  const r1 = await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + noneTok);
  assert.equal(r1.status, 401, 'alg:none phai 401');

  const guessTok = jwt.sign({ sub: u.row.id, username: u.username, role: 'owner', av: 1 }, 'dev-secret-khong-dung-prod');
  const r2 = await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + guessTok);
  assert.equal(r2.status, 401, 'secret mac dinh doan duoc phai 401');
});

// ---------------------------------------------------------------------------
// g2-6: doi role => token cu bi tu choi
// ---------------------------------------------------------------------------
test('g2-6: doi role => access token cu bi tu choi', async () => {
  const u = await mkUser('sales');
  const r = await request(app).post('/api/auth/login').send({ username: u.username, password: u.password });
  assert.equal(r.status, 200);
  const token = r.body.data.token;
  const me1 = await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + token);
  assert.equal(me1.status, 200, 'token truoc khi doi role phai hop le');

  const { setUserRole } = require('../src/common/auth');
  await setUserRole(u.row.id, 'manager', 'gate2-admin');

  const me2 = await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + token);
  assert.equal(me2.status, 401, 'token cu phai bi tu choi sau khi doi role, thay ' + me2.status);
  const refresh = r.headers['set-cookie'].find(c => c.startsWith('refresh_token=')).split(';')[0].split('=')[1];
  await request(app).post('/api/auth/refresh').send({ refresh }).expect(401);
});
