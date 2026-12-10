// s2-csrf-cookie.test.js — [S2] csrfCookieOptions dung CUNG logic COOKIE_SECURE
// nhu cookieOptions; FE writeCsrf them Secure khi samesite=none (https).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const request = require('supertest');
const app = require('../src/server');
const fs = require('fs');
const path = require('path');

test('s2a: COOKIE_SECURE=1 => ca csrf_token lan access_token deu Secure', async () => {
  const prev = process.env.COOKIE_SECURE;
  process.env.COOKIE_SECURE = '1';
  try {
    const r = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'Admin@123' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const cookies = r.headers['set-cookie'] || [];
    const csrf = cookies.find((c) => c.startsWith('csrf_token='));
    assert.ok(csrf, 'phai co csrf_token cookie');
    assert.match(csrf, /;\s*Secure/i, 'csrf_token phai Secure khi COOKIE_SECURE=1: ' + csrf);
    const acc = cookies.find((c) => c.startsWith('access_token='));
    assert.match(acc, /;\s*Secure/i);
  } finally {
    if (prev === undefined) delete process.env.COOKIE_SECURE; else process.env.COOKIE_SECURE = prev;
  }
});

test('s2b: FE writeCsrf khong ghi cookie thieu Secure khi samesite=none', () => {
  const api = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'api.js'), 'utf8');
  assert.match(api, /secure/i, 'writeCsrf phai them Secure khi https/samesite=none');
  // Secure phai gan voi dieu kien samesite=none (ke ca khi tach bien trung gian).
  const hasCond = /sameSite === 'none'/.test(api) || /cookieSameSite\(\) === 'none'/.test(api);
  assert.ok(hasCond, 'writeCsrf phai kiem tra samesite=none truoc khi gan Secure');
  assert.match(api, /secure[^;\n]*samesite|sameSite[^;\n]*secure/i,
    'Secure phai duoc gan cung chuoi cookie voi samesite');
});
