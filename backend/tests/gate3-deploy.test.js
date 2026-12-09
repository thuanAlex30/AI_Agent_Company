// gate3-deploy.test.js — PHASE 3 (GATE 3): B6, B7, D5, D6.
//
//   g3-1 (B6): TRUST_PROXY ho tro so hop, CIDR va 'false'; mac dinh an toan.
//   g3-2 (B6): X-Forwarded-For tu client KHONG doi duoc IP khi proxy khong tin.
//   g3-3 (B7): storefront/nginx.conf chi mo /api/public + /api/health, chan /api/ khac.
//   g3-4 (D5): docker-compose khong bat backend phu thuoc cung vao agent.
//   g3-5 (D6): co cau hinh TLS mau + HSTS + CSP o nginx frontend/storefront.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('g3-1: resolveTrustProxy ho tro hop/CIDR/false', () => {
  const { resolveTrustProxy } = require('../src/common/security');
  const prev = process.env.TRUST_PROXY;
  try {
    const cases = [
      [undefined, 'loopback'],
      ['loopback', 'loopback'],
      ['1', 1],
      ['2', 2],
      ['false', false],
      ['none', false],
      ['172.16.0.0/12', '172.16.0.0/12'],
      ['10.0.0.0/8,127.0.0.1', '10.0.0.0/8,127.0.0.1'],
    ];
    for (const [input, expected] of cases) {
      if (input === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = input;
      assert.deepEqual(resolveTrustProxy(), expected, 'TRUST_PROXY=' + input);
    }
  } finally {
    if (prev === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prev;
  }
});

test('g3-2: X-Forwarded-For gia khong doi duoc IP khi khong tin proxy', () => {
  const express = require('express');
  const request = require('supertest');
  const { applySecurity, clientIp } = require('../src/common/security');
  const prev = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = 'false';
  try {
    const app = express();
    applySecurity(app);
    app.get('/ip', (req, res) => res.json({ ip: clientIp(req) }));
    return request(app).get('/ip').set('X-Forwarded-For', '1.2.3.4').then((r) => {
      assert.notEqual(r.body.ip, '1.2.3.4', 'khong duoc tin XFF tu client: ' + r.body.ip);
    });
  } finally {
    if (prev === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prev;
  }
});

test('g3-3: storefront nginx chi mo /api/public (B7)', () => {
  const conf = read('storefront/nginx.conf');
  assert.match(conf, /location\s+\/api\/public\/\s*\{/, 'phai co location /api/public/');
  assert.match(conf, /location\s+\/api\/\s*\{[\s\S]*?return\s+404/, '/api/ khac phai 404');
  // Khong duoc proxy toan bo /api/ ra backend.
  const broadProxy = /location\s+\/api\/\s*\{[^}]*proxy_pass/.test(conf);
  assert.equal(broadProxy, false, 'khong duoc proxy toan bo /api/');
});

test('g3-4: agent la phu thuoc mem (D5)', () => {
  const compose = read('docker-compose.yml');
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => /^  backend:\s*$/.test(l));
  const nextSvc = lines.findIndex((l, i) => i > start && /^  [a-z0-9_-]+:\s*$/.test(l));
  const backendBlock = lines.slice(start, nextSvc).join('\n');
  assert.ok(start >= 0 && nextSvc > start, 'phai tim thay block backend');
  assert.match(backendBlock, /agent:\s*\n\s*condition:\s*service_started/,
    'backend chi doi agent service_started');
  assert.doesNotMatch(backendBlock, /agent:\s*\n\s*condition:\s*service_healthy/,
    'khong duoc doi agent service_healthy');
});

test('g3-5: TLS mau + HSTS + CSP (D6)', () => {
  const caddy = read('docs/deploy/Caddyfile.example');
  const nginxTls = read('docs/deploy/nginx-tls.conf.example');
  assert.match(caddy, /Strict-Transport-Security/);
  assert.match(caddy, /reverse_proxy/);
  assert.match(nginxTls, /listen 443 ssl/);
  assert.match(nginxTls, /Strict-Transport-Security/);
  for (const f of ['storefront/nginx.conf', 'frontend/nginx.conf']) {
    const c = read(f);
    assert.match(c, /Content-Security-Policy/, f + ' phai co CSP');
    assert.match(c, /Strict-Transport-Security/, f + ' phai co HSTS');
  }
});
