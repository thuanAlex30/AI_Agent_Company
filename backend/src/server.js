const express = require('express');
const cookieParser = require('cookie-parser');
require('dotenv').config();
require('./config'); // SEC-02 v7: fail-fast secrets ngay khi boot (prod thieu/yeu -> throw, khong khoi dong)
const { applySecurity, apiLimiter, csrfGuard } = require('./common/security');
const { errorHandler, ok } = require('./common/errors');
const { normalizeBodyError } = require('./common/validate');
const authRoutes = require('./routes/auth');
const salesRoutes = require('./routes/sales');
const supplyRoutes = require('./routes/supply');
const financeRoutes = require('./routes/finance');
const govRoutes = require('./routes/gov-min');
const hrRoutes = require('./routes/hr');
const helpdeskRoutes = require('./routes/helpdesk');
const marketingRoutes = require('./routes/marketing');
const overviewRoutes = require('./routes/overview');
const aiRoutes = require('./routes/ai');
const notificationRoutes = require('./routes/notifications');
const publicCatalog = require('./public/catalog');
const publicOrders = require('./public/orders');
const publicCustomer = require('./public/customer');
const publicLookup = require('./public/lookup');
const publicWebhook = require('./public/webhook');
const publicChat = require('./public/chat');

const app = express();
app.use(require('./common/logger').measureRequest);
app.use((req,res,next) => {
  if (!shuttingDown || ['/api/health','/api/ready'].includes(req.path)) return next();
  return res.set('Connection','close').status(503).json({ ok:false, error:{ code:'DRAINING', message:'Dịch vụ đang dừng.' } });
});
// PAY-01 FIX v7: webhook ky tren BYTE THO — mount express.raw() RIENG cho duong nay TRUOC json toan cuc
app.use('/api/public/payments/webhook', express.raw({ type: '*/*', limit: '100kb' }));
app.use(express.json({ limit: '1mb' }));
app.use(normalizeBodyError);
app.use(require('./common/validate').validateBody);
app.use(cookieParser());
applySecurity(app);
// Phase 6 (OPS-04): gan context `request_id` cho moi request => moi dong log
// deu co `[rid=...]` de truy vet xuyen suott.
app.use((req, res, next) => {
  const logger = require('./common/logger');
  logger.withRequest(req, () => next());
});
// Backend API-only (Frontend React chay rieng port 5173, proxy qua CORS + cookie).
// ERP noi bo dung apiLimiter (300/15p/IP). apiLimiter BO QUA /api/public.
// Storefront public co limiter rieng trong `public/limiters.js` (bucket rieng,
// khoa theo IP + fingerprint server phat) — khach dung chung wifi van khong bi 429.
app.use('/api/', apiLimiter);
// Phat fingerprint (cookie httpOnly) TRUOC moi limiter public, de bucket on
// dinh theo trinh duyet thay vi theo User-Agent (client tu dat duoc => bypass).
{
  const { ensureFp } = require('./public/limiters');
  app.use('/api/public', ensureFp);
}
// Phase 2 (P1-16): CSRF guard cho moi mutation (POST/PUT/PATCH/DELETE).
// Mount SAU public routes? KHONG — csrfGuard tu loai trung /api/public/*,
// /api/auth/login, /api/auth/refresh. Mount TRUOC cac router de bao ve toan bo.
app.use('/api/', csrfGuard);

// --- OPS-03: health endpoints ------------------------------------------------
// Liveness (/api/health): process con song -> luon 200. dung cho container restart.
// Readiness (/api/ready): process + DB (va dependency) san sang -> 503 neu DB loi.
// Healthcheck cu compose phai dung /api/ready de orchestrator khong coi
// service "san sang" khi DB chua san sang.
// Phase 5: version lay tu config.APP_VERSION (1 nguon) — FE doc /api/health.
const { APP_VERSION } = require('./config');
app.get('/api/health', (req, res) => ok(res, { status: 'up', service: 'backend', version: APP_VERSION, time: new Date().toISOString() }));
// A listening socket alone does not guarantee that the agent can query its database.
let agentProbe;
function agentReady() {
  if (!agentProbe || Date.now() >= agentProbe.until)
    agentProbe = { until:Date.now()+2000, result:probeAgent() };
  return agentProbe.result;
}
async function probeAgent() {
  const endpoint = new URL('/ready', process.env.AGENT_URL || 'http://localhost:3100');
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(1500), redirect: 'error' });
  if (!response.ok) { await response.body?.cancel(); return false; }
  const body = await response.json();
  return body?.ok === true && body?.checks?.db === true;
}

// One pending probe even with a saturated pool. The HTTP deadline also
// includes time waiting for a connection, before pg's query timer starts.
let databaseProbe;
async function probeDatabase() {
  const pool = require('./common/db').getPool();
  const check = text => pool.query({ text, query_timeout: 1800 });
  const checks = { db: false, schema: false };
  try {
    const { rows: [schema] } = await check(`SELECT to_regprocedure('bizops_workspace_changed()') IS NOT NULL AS events,
      to_regclass('bank_payment_allocations') IS NOT NULL AS ledger,
      to_regclass('scheduler_runs') IS NOT NULL AS jobs`);
    checks.db = true;
    await check('SELECT c.attempt_key, s.attempt_key, a.record_key, m.order_id, d.payable_key, d.payable_request, p.receipt_key, p.receipt_request, r.session_family, u.session_family FROM checkout_closed_attempts c, service_requests s, audit_log a, stock_moves m, debts d, purchase_orders p, refresh_tokens r, customer_sessions u LIMIT 0');
    checks.schema = !!(schema?.events && schema?.ledger && schema?.jobs);
  } catch (e) {
    require('./common/logger').error('readiness db fail', { code: e.code || 'DB_UNAVAILABLE' });
  }
  return checks;
}
async function databaseReady() {
  databaseProbe ??= probeDatabase().finally(() => { databaseProbe = null; });
  let timer;
  try {
    return await Promise.race([databaseProbe, new Promise(resolve => {
      timer = setTimeout(() => resolve({ db:false, schema:false }), 2500);
    })]);
  } finally { clearTimeout(timer); }
}

let schedulerFailed = false;
let shuttingDown = false;
app.get('/api/ready', async (req, res) => {
  res.set('Cache-Control','no-store');
  if (shuttingDown) return res.status(503).json({ok:false,status:'draining'});
  const [database, agent] = await Promise.all([
    databaseReady().catch(() => ({ db:false, schema:false })),
    agentReady().catch(() => false),
  ]);
  const checks = { ...database, agent, scheduler: !schedulerFailed };
  // DB la dependency BAT BUOC — backend khong the chay khong co DB.
  // Agent la dependency "soft" (degraded) — van ready de khong restart loop.
  if (require.main === module && process.env.DISABLE_CRON !== '1' && !schedulerFailed) {
    const state = require('./common/scheduler').schedulerStatus();
    checks.scheduler = state.enabled && !state.stopping &&
      !['overdue','reminders','alerts','tick','plan','sop'].some(job => state.last[job]?.status === 'failed');
  }
  // Preserve the ERP during a background job outage. Surface a degraded state.
  const ready = checks.db && checks.schema && !shuttingDown;
  // V19.3: public readiness CHI thong tin tien trinh + dependency boolean.
  // Khong expose queue depth, executor username/user id, DB error hay alerts:
  // nhung thong tin nay chi co tai /api/ai/control-tower (requirePerm ai.agents.read).
  return res.status(ready ? 200 : 503).json({
    ok: ready,
    status: ready ? (checks.agent && checks.scheduler ? 'ready' : 'degraded') : 'not_ready',
    service: 'backend',
    version: APP_VERSION,
    checks,
    time: new Date().toISOString(),
  });
});
app.get('/favicon.ico', (req, res) => res.status(204).end());
// Public storefront truoc (khong auth NV) — phai mount truoc cac router authenticate
app.use('/api/public', publicCatalog);
app.use('/api/public/customer', publicCustomer);
app.use('/api/public', publicOrders);
app.use('/api/public', publicLookup);
app.use('/api/public', publicWebhook);
app.use('/api/public', publicChat);
app.use('/api/auth', authRoutes);
app.use('/api', salesRoutes);
app.use('/api', supplyRoutes);
app.use('/api', financeRoutes);
app.use('/api', govRoutes);
app.use('/api', hrRoutes);
app.use('/api', helpdeskRoutes);
app.use('/api', marketingRoutes);
app.use('/api', overviewRoutes);
app.use('/api', aiRoutes);
app.use('/api', notificationRoutes);

app.use((req, res) => res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Khong tim thay API' } }));
app.use(errorHandler);

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  // One dedicated LISTEN session per backend. Small pools also need a
  // separate scheduler lock session. Workers share the normal backend pool.
  const poolMax = require('./db/database').buildPoolConfig().max;
  const copies = key => Number(process.env[key] || 1);
  const needed = copies('BACKEND_REPLICAS') * (poolMax + 1 + Number(poolMax <= 2 && process.env.DISABLE_CRON !== '1'))
    + copies('AGENT_REPLICAS') * Number(process.env.AGENT_PG_POOL_MAX || 10);
  require('./common/db').get(`SELECT current_setting('max_connections')::int -
    current_setting('superuser_reserved_connections')::int AS available`).then(({ available }) => {
    if (!Number.isSafeInteger(needed) || needed <= 0 || needed >= available)
      require('./common/logger').warn('PostgreSQL connection budget', { needed, available });
  }).catch(err => require('./common/logger').warn('PostgreSQL budget unavailable', { code:err.code }));
  if (process.env.DISABLE_CRON !== '1') {
    try { require('./common/scheduler').initScheduler(); } catch (e) { schedulerFailed = true; console.error('scheduler fail', e.message); }
  }
  // Dang ky 12 Department AI + Central Orchestrator vao ai_agents (idempotent).
  require('./modules/ai/orchestrator').ensureAgents()
    .then((r) => console.log('AI agents:', r))
    .catch((e) => console.error('AI agent register fail', e.message));
  const server = app.listen(PORT, () => console.log(`Backend chay tai http://localhost:${PORT}`));
  server.headersTimeout = 15000;
  server.requestTimeout = 60000;
  // Realtime da instance: LISTEN/NOTIFY chi de DANH THUC, outbox la nguon su that.
  // Khong bat duoc LISTEN => van chay che do quet dinh ky (degraded, khong mat thong bao).
  require('./common/notify-bridge').begin()
    .then((s) => console.log('notify-bridge:', s.mode))
    .catch((e) => console.error('notify-bridge fail', e.message));
  // OPS (Phase 3): graceful shutdown. Docker/Compose gui SIGTERM khi redeploy;
  // khong bat SIGTERM => process bi kill ngay => request dang chay bi cat giua
  // transaction VA pool khong dong ket noi sach.
  //  1. Ngung nhan request moi (server.close)
  //  2. Cho request dang chay xong (toi da GRACE_MS)
  //  3. Dong pool PostgreSQL
  //  4. Thoat 0 (hoac 1 neu qua han)
  const GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS || 15000);
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${signal} — ngung nhan request moi, cho toi da ${GRACE_MS}ms`);
    const force = setTimeout(() => {
      console.error('[shutdown] qua han cho request dang chay — thoat');
      process.exit(1);
    }, GRACE_MS);
    force.unref();

    // THU TU QUAN TRONG — loi cu: `closeAll()` nam TRONG callback cua
    // `server.close()`. Nhung `server.close()` chi goi callback khi MOI ket noi
    // da dong, ma SSE la ket noi dai han (khong bao gio tu dong) => callback
    // khong bao gio chay => server treo toi khi het GRACE_MS va exit 1.
    // Deployment nao cung bi "kill cung" thay vi graceful.
    //
    // Dung: dong SSE TRUOC de giai phong socket, roi moi dong server.
    try { require('./common/notify-hub').closeAll(); } catch (e) { console.error('close notify hub fail', e.message); }
    const background = Promise.allSettled([
      require('./common/notify-bridge').stop(),
      Promise.resolve().then(() => require('./common/scheduler').drainScheduler(Math.floor(GRACE_MS * .85))),
    ]);

    server.close(async () => {
      const results = await background;
      const drained = results.every(r => r.status === 'fulfilled' && r.value !== false);
      if (!drained) console.error('[shutdown] background jobs did not drain cleanly');
      try { await require('./db/database').closePool(); } catch {
        console.error('[shutdown] closePool failed');
        return process.exit(1);
      }
      clearTimeout(force);
      console.log('[shutdown] da dong server + pool');
      process.exit(drained ? 0 : 1);
    });
    // Chan cac ket noi dai han con lai (keep-alive / SSE cua instance khac
    // khong do hub quan ly) de callback tren chay ngay, khong cho het GRACE_MS.
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    const drain = setTimeout(() => {
      if (typeof server.closeAllConnections === 'function') {
        console.warn('[shutdown] con ket noi chua dong — dong cuong buc');
        server.closeAllConnections();
      }
    }, Math.floor(GRACE_MS * .9));
    drain.unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
module.exports = app;
