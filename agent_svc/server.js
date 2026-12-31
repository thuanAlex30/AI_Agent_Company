const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
if (process.env.NODE_ENV !== 'test') require('dotenv').config();
const cfg = require('./src/config');
const { ok, fail } = require('./src/errors');
const chatRoutes = require('./src/routes/chat');
const agent = require('./src/agent');

// PHASE 8 (D1): 1 nguon version o goc repo (file VERSION), khong hardcode.
const APP_VERSION = (() => {
  try {
    const fs = require('fs');
    const path = require('path');
    return fs.readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8').trim() || require('./package.json').version;
  } catch { return require('./package.json').version; }
})();

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(helmet());

// AVAIL-01 FIX v7: limiter TOAN CUC phai dem theo IP THAT cua khach (x-client-ip do backend gui).
// Neu dem theo req.ip, moi khach = 1 IP backend -> ca storefront bi chan (bug goc).
// Request noi bo (khong co x-client-ip) dem theo key dich vu (x-agent-key) de moi backend 1 bucket.
const isTest = process.env.NODE_ENV === 'test';
function clientKey(req) {
  // [S3] Chi tin x-client-ip khi kem agent-key hop le (backend gui).
  const ip = cfg.trustedClientIp(req);
  if (['GET','HEAD'].includes(req.method) && ['/health','/ready'].includes(req.path))
    return 'probe:' + ip;
  return ip;
}
app.use(rateLimit({
  windowMs: 5 * 60 * 1000, max: isTest ? 1000 : 120, standardHeaders: true, legacyHeaders: false,
  keyGenerator: clientKey,
}));
// Limiter rieng cho route noi bo (brief/skills) — theo key dich vu, khong theo IP khach
const internalLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, max: isTest ? 1000 : 60, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => cfg.checkInternalKey(req.headers['x-agent-key']) ? 'internal' : 'untrusted:' + req.ip,
});

app.get('/health', (req, res) => ok(res, { status: 'up', service: 'agent_svc', version: APP_VERSION, time: new Date().toISOString() }));
// AI availability: co cau hinh model khong, model nao, circuit co mo khong.
// Khong tra key/prompt. ERP hien thi "AI san sang / degraded" tu day.
app.get('/ai/status', internalLimiter, async (req, res) => {
  try {
    if (!cfg.checkInternalKey(req.headers['x-agent-key'])) {
      return res.status(401).json({ ok: false, error: { code: 'AUTH', message: 'Agent key khong hop le' } });
    }
    return ok(res, agent.aiStatus());
  } catch (e) { return fail(res, e); }
});
// OPS-03: readiness — kiem tra DB san sang (khong phai chi process con song).
let shuttingDown = false;
let readinessQuery;
async function databaseReady() {
  // Share only pending work and include pool acquisition in the probe budget.
  if (!readinessQuery) {
    let timer;
    const query = require('./src/runtime-ready').runtimeReady(require('./src/db').getPool())
      .catch(() => false);
    // pg bounds acquisition and discards timed-out query clients. Bound the
    // owner too, even if a driver callback fails to settle.
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), 2500); });
    readinessQuery = Promise.race([query, timeout]).finally(() => {
      clearTimeout(timer);
      readinessQuery = null;
    });
  }
  return readinessQuery;
}
app.get('/ready', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (shuttingDown) return res.status(503).json({ ok:false, status:'draining' });
  const checks = { db: await databaseReady().catch(() => false), ai: false };
  if (shuttingDown) return res.status(503).json({ ok:false, status:'draining' });
  // AI KHONG phai dieu kien de service ready (doanh nghiep van chay khi AI hong):
  // chi bao trang thai de backend/UI biet co degrade hay khong.
  try { checks.ai = agent.aiStatus().available; } catch { checks.ai = false; }
  const ready = checks.db;
  return res.status(ready ? 200 : 503).json({
    ok: ready,
    status: ready ? (checks.ai ? 'ready' : 'degraded') : 'not_ready',
    service: 'agent_svc',
    version: APP_VERSION,
    checks,
    time: new Date().toISOString(),
  });
});
app.use((req,res,next) => shuttingDown
  ? res.set('Connection','close').status(503).json({ ok:false, status:'draining' }) : next());
app.use('/', chatRoutes);
app.get('/brief', internalLimiter, async (req, res) => {
  try {
    if (!cfg.checkInternalKey(req.headers['x-agent-key'])) {
      return res.status(401).json({ ok: false, error: { code: 'AUTH', message: 'Agent key khong hop le' } });
    }
    if (req.query.include_agents === '1') {
      const report = await agent.runAgents(null);
      return ok(res, { ...report, markdown: require('./src/agents').renderBrief(report) });
    }
    return ok(res, { markdown: await agent.brief(null) });
  } catch (e) { return fail(res, e); }
});
app.get('/skills', internalLimiter, async (req, res) => {
  try {
    if (!cfg.checkInternalKey(req.headers['x-agent-key'])) {
      return res.status(401).json({ ok: false, error: { code: 'AUTH', message: 'Agent key khong hop le' } });
    }
    return ok(res, await agent.runAll(null));
  } catch (e) { return fail(res, e); }
});
// Chay 1 hoac nhieu agent chuyen mon: /agents?only=finance,sales
// Tra ve finding + hanh dong de xuat (agent_svc READ-ONLY, khong tu thuc thi).
app.get('/agents', internalLimiter, async (req, res) => {
  try {
    if (!cfg.checkInternalKey(req.headers['x-agent-key'])) {
      return res.status(401).json({ ok: false, error: { code: 'AUTH', message: 'Agent key khong hop le' } });
    }
    const only = req.query.only ? String(req.query.only).split(',').map((s) => s.trim()).filter(Boolean) : null;
    return ok(res, await agent.runAgents(null, only ? { only } : {}));
  } catch (e) { return fail(res, e); }
});

app.use((req, res) => res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Khong tim thay agent API' } }));

const PORT = process.env.AGENT_PORT || 3100;
if (require.main === module) {
  const server = app.listen(PORT, () => console.log(`Agent svc chay tai http://localhost:${PORT}`));
  // Phase 3 (OPS): graceful shutdown giong backend - ngung nhan request moi,
  // cho request dang chay xong (toi da GRACE_MS), dong pool roi thoat.
  const GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS || 15000);
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${signal} - ngung nhan request moi`);
    const force = setTimeout(() => { console.error('[shutdown] qua han - thoat'); process.exit(1); }, GRACE_MS);
    force.unref();
    server.close(async () => {
      try { await require('./src/db').closePool(); } catch {
        console.error('[shutdown] closePool failed');
        return process.exit(1);
      }
      clearTimeout(force);
      console.log('[shutdown] da dong server + pool');
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
module.exports = app;
