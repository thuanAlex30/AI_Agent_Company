'use strict';
// iam-activation.test.js — kich hoat tai khoan bang token MOT LAN qua API that.
//
// Truoc day: user_activation_tokens duoc phat hanh nhung KHONG co route nao dung
// duoc => tai khoan provisioning nam pending vinh vien. Test nay khoa hanh vi:
//   iam-a1: token dung 1 lan => active, must_change_password=false, dang nhap duoc
//   iam-a2: dung lai token cu => tu choi
//   iam-a3: token het han => tu choi
//   iam-a4: token sai / khong ton tai => CUNG mot thong bao (khong lo tai khoan)
//   iam-a5: mat khau yeu => tu choi, tai khoan van pending
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const app = require('../src/server');
const db = require('../src/common/db');
const { get, run } = db;
const { hashToken } = require('../src/modules/iam/provision-service');

const S = Date.now();

async function pendingUser({ expired = false } = {}) {
  const uname = `act_${S}_${Math.random().toString(36).slice(2, 6)}`;
  const hash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  await run("INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,'staff','pending')", [uname, hash]);
  const u = await get('SELECT * FROM users WHERE username=?', [uname]);
  const raw = crypto.randomBytes(32).toString('base64url');
  const exp = new Date(Date.now() + (expired ? -3600 * 1000 : 3600 * 1000)).toISOString();
  await run('INSERT INTO user_activation_tokens(user_id, token_hash, expires_at) VALUES(?,?,?)', [u.id, hashToken(raw), exp]);
  return { user: u, token: raw, username: uname };
}

async function cleanup(fx) {
  await run('DELETE FROM user_activation_tokens WHERE user_id=?', [fx.user.id]);
  await run('DELETE FROM refresh_tokens WHERE user_id=?', [fx.user.id]).catch(() => {});
  await run('DELETE FROM users WHERE id=?', [fx.user.id]);
}

test('iam-a1: token dung 1 lan => tai khoan active va dang nhap duoc', async () => {
  const fx = await pendingUser();
  const PW = 'Activate#Passw0rd1';
  try {
    const r = await request(app).post('/api/auth/activate').send({ token: fx.token, password: PW });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const u = await get('SELECT account_status, must_change_password FROM users WHERE id=?', [fx.user.id]);
    assert.equal(u.account_status, 'active');
    assert.equal(u.must_change_password, false, 'da dat mat khau that => khong con buoc doi');
    const login = await request(app).post('/api/auth/login').send({ username: fx.username, password: PW });
    assert.equal(login.status, 200, 'phai dang nhap duoc bang mat khau vua dat: ' + JSON.stringify(login.body));
  } finally { await cleanup(fx); }
});

test('iam-a2: dung lai token cu => tu choi', async () => {
  const fx = await pendingUser();
  try {
    const first = await request(app).post('/api/auth/activate').send({ token: fx.token, password: 'Activate#Passw0rd1' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const again = await request(app).post('/api/auth/activate').send({ token: fx.token, password: 'Activate#Passw0rd2' });
    assert.equal(again.status, 400, 'token mot lan khong duoc dung lai');
  } finally { await cleanup(fx); }
});

test('iam-a3: token het han => tu choi, tai khoan van pending', async () => {
  const fx = await pendingUser({ expired: true });
  try {
    const r = await request(app).post('/api/auth/activate').send({ token: fx.token, password: 'Activate#Passw0rd1' });
    assert.equal(r.status, 400);
    const u = await get('SELECT account_status FROM users WHERE id=?', [fx.user.id]);
    assert.equal(u.account_status, 'pending');
  } finally { await cleanup(fx); }
});

test('iam-a4: token sai va token het han tra CUNG mot thong bao', async () => {
  const fx = await pendingUser({ expired: true });
  try {
    const bad = await request(app).post('/api/auth/activate').send({ token: 'khong-ton-tai', password: 'Activate#Passw0rd1' });
    const expired = await request(app).post('/api/auth/activate').send({ token: fx.token, password: 'Activate#Passw0rd1' });
    assert.equal(bad.status, expired.status);
    assert.equal(JSON.stringify(bad.body.message || bad.body.error), JSON.stringify(expired.body.message || expired.body.error),
      'khong duoc tiet lo token co ton tai hay khong');
  } finally { await cleanup(fx); }
});

test('iam-a5: mat khau yeu => tu choi, tai khoan van pending', async () => {
  const fx = await pendingUser();
  try {
    const r = await request(app).post('/api/auth/activate').send({ token: fx.token, password: '123' });
    assert.equal(r.status, 400);
    const u = await get('SELECT account_status FROM users WHERE id=?', [fx.user.id]);
    assert.equal(u.account_status, 'pending');
  } finally { await cleanup(fx); }
});
