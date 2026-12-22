// perf-baseline.cjs — do p50/p95/p99 that cho cac endpoint nong (L4).
// Dung supertest tren app that + PostgreSQL that (khong mock).
// Chay: node scripts/perf-baseline.cjs [so_lan_moi_route]
'use strict';
require('../tests/setup');
const request = require('supertest');
const app = require('../src/server');

const N = Math.max(3, Number(process.argv[2] || 15));

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

async function login() {
  const r = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'Admin@123' });
  if (r.status !== 200) throw new Error('login that bai: ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 200));
  return r.body.data.token;
}

async function bench(label, agent, method, url, { body = null, token } = {}) {
  const times = [];
  let status = 0;
  for (let i = 0; i < N; i++) {
    const t0 = process.hrtime.bigint();
    let req = agent[method](url).set('Authorization', 'Bearer ' + token);
    if (body) req = req.send(body);
    const r = await req;
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    status = r.status;
    if (i > 0) times.push(ms); // bo lan dau (warm-up: pool, cache, plan)
  }
  times.sort((a, b) => a - b);
  const out = {
    route: `${method.toUpperCase()} ${url}`, status, n: times.length,
    p50: +pct(times, 50).toFixed(1), p95: +pct(times, 95).toFixed(1), p99: +pct(times, 99).toFixed(1),
    max: +(times[times.length - 1] || 0).toFixed(1),
  };
  console.log(JSON.stringify(out));
  return out;
}

(async () => {
  const token = await login();
  const agent = request(app);
  const results = [];
  results.push(await bench('health', agent, 'get', '/api/health'));
  results.push(await bench('overview', agent, 'get', '/api/departments/overview', { token }));
  results.push(await bench('sales-orders', agent, 'get', '/api/orders?limit=50', { token }));
  results.push(await bench('finance-debts', agent, 'get', '/api/debts?limit=50', { token }));
  results.push(await bench('notifications', agent, 'get', '/api/notifications?limit=50', { token }));
  results.push(await bench('ai-tasks', agent, 'get', '/api/ai/tasks?limit=50', { token }));
  results.push(await bench('products', agent, 'get', '/api/products?limit=50', { token }));
  const over = results.filter((r) => r.p95 > 200);
  console.log('\n# VUOT NGAN SACH p95>200ms: ' + (over.length ? over.map((r) => r.route + '=' + r.p95 + 'ms').join(', ') : 'khong'));
  process.exit(0);
})().catch((e) => { console.error('PERF FAIL:', e && e.stack || e); process.exit(1); });
