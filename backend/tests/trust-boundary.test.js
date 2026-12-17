'use strict';
// trust-boundary.test.js — V17.957 F-07: dev identity header & trust boundaries.
//
// Lo hong truoc fix: authenticate() tin `x-user-code` chi vi NODE_ENV !== 'production'.
// Moi moi truong khac production (staging, demo, container quen dat NODE_ENV) deu
// nhan header nay tu BAT KY client nao => gia mao identity/tenant/department.
// Sau fix: phai BAT TUONG MINH (DEV_IDENTITY_HEADER=1), bi cam tuyet doi o production
// (config fail-fast), va header khong bao gio thay the authentication that.

const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const auth = require('../src/common/auth');

function fakeReq(headers = {}) {
  return { headers, cookies: {}, query: {}, params: {}, body: {} };
}

function runAuth(req) {
  return new Promise((resolve) => {
    auth.authenticate(req, {}, (err) => resolve(err || null));
  });
}

test('F07-001: production/khong bat => tu choi dev identity header (403)', async () => {
  // Mac dinh DEV_IDENTITY_HEADER khong bat trong test env.
  const err = await runAuth(fakeReq({ 'x-user-code': 'CEO' }));
  assert.ok(err, 'phai tra loi');
  assert.equal(err.status || err.statusCode, 403);
});

test('F07-002: header bi tu choi truoc khi xet token => khong dat req.userDev', async () => {
  const req = fakeReq({ 'x-user-code': 'CEO' });
  await runAuth(req);
  assert.equal(req.userDev, undefined, 'khong duoc gan identity tu header');
  assert.equal(req.user, undefined);
});

test('F07-003: gia mao user ID qua header khong co hieu luc', async () => {
  const err = await runAuth(fakeReq({ 'x-user-code': '1' }));
  assert.equal(err.status || err.statusCode, 403);
});

test('F07-004: gia mao tenant/phong ban qua header cung bi chan', async () => {
  const err = await runAuth(fakeReq({ 'x-user-code': 'sales:admin' }));
  assert.equal(err.status || err.statusCode, 403);
});

test('F07-005: khong co token that => van 401 (header khong thay the auth)', async () => {
  const err = await runAuth(fakeReq({}));
  assert.equal(err.status || err.statusCode, 401);
});

test('F07-006: token hop le van di qua binh thuong', async () => {
  // User RIENG cho test nay: `admin` bi cac suite khac khoa/doi mat khau khi chay
  // song song => khong duoc phu thuoc trang thai dung chung.
  const { run, get } = require('../src/common/db');
  const uname = `tb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  // password_hash that (dung cua admin) de loadAuthContext khong tu choi vi hash rong.
  const hash = (await get("SELECT password_hash h FROM users WHERE username='admin'"))?.h;
  await run("INSERT INTO users(username,password_hash,role,account_status) VALUES(?,?,'staff','active')", [uname, hash]);
  const user = await get('SELECT * FROM users WHERE username=?', [uname]);
  try {
    const token = auth.signAccess(user);
    const req = fakeReq({ authorization: `Bearer ${token}` });
    const err = await runAuth(req);
    assert.equal(err, null);
    assert.ok(req.user && req.user.id);
  } finally {
    await run('DELETE FROM users WHERE username=?', [uname]);
  }
});

test('F07-007: token gia mao (sai chu ky) bi tu choi', async () => {
  const bad = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6MX0.invalid-signature';
  const err = await runAuth(fakeReq({ authorization: `Bearer ${bad}` }));
  assert.equal(err.status || err.statusCode, 401);
});

test('F07-008: DEV_IDENTITY_HEADER mac dinh TAT trong config', () => {
  const cfg = require('../src/config');
  assert.equal(cfg.DEV_IDENTITY_ENABLED, false);
});

test('F07-009: trust proxy khong tin X-Forwarded-For tuy tien', () => {
  const { resolveTrustProxy } = require('../src/common/security');
  assert.equal(resolveTrustProxy(), 'loopback', 'mac dinh chi tin proxy loopback');
  const old = process.env.TRUST_PROXY;
  try {
    process.env.TRUST_PROXY = 'false';
    assert.equal(resolveTrustProxy(), false);
    process.env.TRUST_PROXY = '1';
    assert.equal(resolveTrustProxy(), 1);
  } finally {
    if (old === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = old;
  }
});
