// scheduler.js — NOI DUY NHAT duoc lap lich (verify enforce).
// Asia/Ho_Chi_Minh: 8h tai chinh, moi 5 phut SOP/AI, 8h05 brief, 3h30 don token, 2h backup tuy chon.
const cron = require('node-cron');
const { execFile } = require('child_process');
const path = require('path');
const logger = require('./logger');

const { businessDayVN, nowMinutesVN } = require('./time');

// Stable, independent advisory keys. Realtime and cron share only the AI lock.
const JOBS = { tick: 0, overdue: 1, reminders: 2, alerts: 3, sop: 4, brief: 5, plan: 6, cleanup: 7, backup: 8 };
const handles = [];
const active = new Map();
const last = new Map();
let stopping = false;
let kickQueued = false;

// A job holds one session for the advisory lock and borrows another for work.
// Keep capacity for business queries even when several schedules coincide.
const { buildPoolConfig } = require('../db/database');
const capacity = buildPoolConfig().max;
const maxLeaders = Math.max(1, Math.floor((capacity - 1) / 2));
const waiting = [];
let leaders = 0;
async function runWithCapacity(name, fn) {
  if (leaders >= maxLeaders) await new Promise((resolve) => waiting.push(resolve));
  else leaders += 1;
  try {
    if (!stopping) return await withLeader(client => stopping ? undefined : fn(client), name);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else leaders -= 1;
  }
}

async function withLeader(fn, name = 'tick') {
  if (!Object.hasOwn(JOBS, name)) throw new Error('Unknown cron job');
  const key = 918273645 + JOBS[name];
  // With one or two pool slots the leader must never occupy the connection
  // its job needs. runWithCapacity admits one job at a time on small pools.
  const standalone = capacity <= 2;
  const client = standalone ? new (require('pg').Client)(buildPoolConfig()) : await require('./db').getPool().connect();
  let held = false;
  let destroy = false;
  const onError = () => { destroy = true; };
  client.on('error', onError);
  try {
    if (standalone) await client.connect();
    // A lost reply can leave a session lock on the server. Never pool that session.
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [key])
      .catch(err => { destroy = true; throw err; });
    held = !!lock.rows[0]?.ok;
    if (!held) return null;
    const result = await fn(client);
    if (destroy) throw new Error('Scheduler lock connection lost');
    return result;
  } finally {
    try {
      if (held && !destroy) {
        const unlocked = await client.query('SELECT pg_advisory_unlock($1) AS ok', [key]);
        if (unlocked.rows[0]?.ok !== true) destroy = true;
      }
    } catch { destroy = true; }
    client.off('error', onError);
    if (standalone) await client.end();
    else client.release(destroy);
  }
}

// A running record may be reclaimed only after obtaining that job's session
// lock. A crash releases the lock. A completed window is never replayed.
async function runWindow(client, name, window, fn) {
  // We own the job's session lock. A prior process may have died in a
  // different window, which will never be claimed again by the current cron.
  await client.query(`UPDATE scheduler_runs SET status='failed', finished_at=NOW()
    WHERE job_name=$1 AND window_key<>$2 AND status='running'`, [name, window]);
  if (stopping) return;
  const claim = await client.query(
    `INSERT INTO scheduler_runs(job_name,window_key) VALUES($1,$2)
     ON CONFLICT(job_name,window_key) DO UPDATE
        SET attempts=scheduler_runs.attempts+1,status='running',started_at=NOW(),finished_at=NULL
      WHERE scheduler_runs.status IN ('running','failed') AND scheduler_runs.attempts < 5
     RETURNING attempts`, [name, window]);
  if (!claim.rows.length) {
    // The session lock proves no other runner owns this abandoned window.
    await client.query(`UPDATE scheduler_runs SET status='failed', finished_at=NOW()
      WHERE job_name=$1 AND window_key=$2 AND status='running' AND attempts>=5`, [name, window]);
    const row = await client.query('SELECT status,attempts FROM scheduler_runs WHERE job_name=$1 AND window_key=$2', [name, window]);
    const { status = 'unknown', attempts } = row.rows[0] || {};
    last.set(name, { window, status, attempt: attempts, terminal: status === 'failed' && attempts >= 5 });
    return;
  }
  const attempt = claim.rows[0].attempts;
  const started = performance.now();
  const finish = async (status) => {
    const result = await client.query(
      'UPDATE scheduler_runs SET status=$1,finished_at=NOW() WHERE job_name=$2 AND window_key=$3 AND attempts=$4 AND status=\'running\'',
      [status, name, window, attempt]);
    if (result.rowCount !== 1) throw new Error('Scheduler window ownership changed');
    last.set(name, { window, status, attempt, terminal: status === 'failed' && attempt >= 5,
      duration_ms:Math.round(performance.now()-started), finished_at: new Date().toISOString() });
  };
  try {
    if (stopping) throw new Error('Scheduler stopping');
    await fn();
  } catch (err) {
    await finish('failed');
    throw err;
  }
  // A lost completion acknowledgement must never overwrite a committed result.
  try { await finish('completed'); }
  catch (err) {
    last.set(name, { window, status: 'unknown', attempt });
    throw err;
  }
}

function runJob(name, window, fn) {
  if (stopping || active.has(name)) return;
  const previous = last.get(name);
  if (window && previous?.window === window && (previous.status === 'completed' || previous.terminal)) return;
  const work = runWithCapacity(name, (client) => window ? runWindow(client, name, window, fn) : fn())
    .catch((err) => {
      const current = last.get(name);
      if (!current || current === previous || current.window !== window)
        last.set(name, { window, status: 'failed', finished_at: new Date().toISOString() });
      logger.error('scheduler job failed', { name, window, code: err.code || 'JOB_FAILED' });
      return false;
    })
    .finally(() => active.delete(name));
  active.set(name, work);
  return work;
}

function schedulerStatus() {
  return { enabled: handles.length > 0, stopping, active: [...active.keys()], last: Object.fromEntries(last) };
}

async function drainScheduler(timeoutMs = 10000) {
  stopping = true;
  for (const handle of handles.splice(0)) handle.stop();
  let timer;
  try {
    return await Promise.race([
      Promise.allSettled([...active.values()]).then(results => results.every(r => r.status === 'fulfilled' && r.value !== false)),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * Don bang refresh_tokens: xoa token HET HAN hoac DA THU HOI qua 30 ngay
 * (giu 30 ngay de truy vet reuse).
 *
 * PHASE 8 (C6) BUG: dieu kien cu la `revoked IS NOT TRUE` (DAO nguoc!) => xoa
 * token dang SONG chi vi da tao > 30 ngay, trong khi token da thu hoi duoc giu
 * mai. Nay: chi xoa token DA THU HOI hoac HET HAN.
 *
 * Tach ham de test goi truc tiep (khong phai cho cron).
 */
async function cleanupRefreshTokens() {
  const { run, nowISO } = require('./db');
  const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
  // Migration 003 stores expires_at as local VN text, created_at is timestamptz.
  const now = nowISO();
  const r = await run(
    'DELETE FROM refresh_tokens WHERE expires_at < ? OR (revoked IS TRUE AND created_at < ?)',
    [now, cutoff]
  );
  if (r.changes) logger.info('cron 3h30: don refresh_tokens', { changes: r.changes });
  return r.changes;
}

/**
 * Quet tin hieu nghiep vu "nen chay dinh ky" va phat thong bao con THIEU:
 *   - Cong no sap den han / qua han  (onDebtDue)
 *   - Ton kho duoi nguong           (onStockLow)
 * Truoc day 2 hook nay da duoc dinh nghia trong notify.js nhung KHONG noi nao
 * goi => khong ai nhan duoc canh bao no/tan kho, va ai_events cung khong co
 * su kien debt_overdue/stock_low tu duong nghiep vu.
 *
 * Idempotent: moi thong bao co idempotency_key on dinh (theo doi tuong + moc),
 * nen chay moi 5 phut cung khong sinh trung.
 * Khong ghi nghiep vu: chi tao notification + outbox trong transaction rieng.
 */
async function pumpBusinessAlerts({ dueWindowDays = 3 } = {}) {
  const db = require('./db');
  const notify = require('./notify');
  const out = { debt_due: 0, debt_overdue: 0, stock_low: 0, flushed: 0 };
  const today = db.todayVN();
  const soon = db.businessDayVN(today, dueWindowDays);

  // Each page commits independently. The cursor advances only after commit.
  let afterId = 0;
  for (;;) {
    if (stopping) throw new Error('Debt alert batch interrupted by shutdown');
    const page = await db.tx(async (c) => {
      const rows = await c.query(
        `SELECT id, type, amount, paid, due_date, status, customer_id FROM debts
          WHERE status IN ('open','overdue') AND paid < amount AND due_date <= ? AND id > ?
          ORDER BY id LIMIT 200`, [soon, afterId]);
      let due = 0, overdue = 0;
      for (const debt of rows) {
        const kind = debt.due_date < today ? 'overdue' : 'due_soon';
        const r = await notify.onDebtDue(c, { debt, kind });
        if (kind === 'overdue') overdue += r.ids.length;
        else due += r.ids.length;
      }
      return { due, overdue, next: rows.length === 200 ? rows.at(-1).id : null };
    });
    out.debt_due += page.due;
    out.debt_overdue += page.overdue;
    if (page.next == null) break;
    afterId = page.next;
  }

  let afterSku = null;
  for (;;) {
    if (stopping) throw new Error('Stock alert batch interrupted by shutdown');
    const page = await db.tx(async (c) => {
      const rows = await c.query(
        `SELECT p.sku, p.name, p.stock_alert,
                COALESCE((SELECT SUM(s.qty) FROM stock_moves s WHERE s.product_sku=p.sku),0) AS stock
           FROM products p
          WHERE COALESCE((SELECT SUM(s2.qty) FROM stock_moves s2 WHERE s2.product_sku=p.sku),0) <= p.stock_alert
            AND (?::text IS NULL OR p.sku > ?)
          ORDER BY p.sku LIMIT 200`, [afterSku, afterSku]);
      let count = 0;
      for (const p of rows) {
        const r = await notify.onStockLow(c, { product: { id: null, sku: p.sku, name: p.name },
          stock: p.stock, threshold: p.stock_alert });
        count += r.ids.length;
      }
      return { count, next: rows.length === 200 ? rows.at(-1).sku : null };
    });
    out.stock_low += page.count;
    if (page.next == null) break;
    afterSku = page.next;
  }
  out.flushed = await notify.flushOutbox();
  return out;
}

/**
 * 1 buoc trong nhip AI: loi cua buoc nay KHONG duoc chan cac buoc sau.
 * Truoc day ca tick nam trong 1 try/catch => 1 cau SQL sai lam mat toan bo
 * viec xu ly su kien, thuc thi task, SLA, realtime, thong bao, graph.
 */
async function step(name, fn, out = null) {
  if (stopping) throw new Error('AI tick interrupted by shutdown');
  try {
    return await fn();
  } catch (e) {
    const code = e.code || 'JOB_STEP_FAILED';
    logger.error(`cron AI buoc "${name}" fail`, { code });
    if (out && typeof out === 'object') out[name] = { error: code };
    return null;
  }
}

/** Nhip AI day du, moi buoc doc lap. Dung chung cho cron 5 phut va realtime kick. */
async function runAiTick({ limit = null } = {}) {
  const out = { orchestrator: null, worker: null, sla: null, realtime: null, graph: null };
  await step('orchestrator', async () => {
    out.orchestrator = await require('../modules/ai/orchestrator').runOnce({
      limit: limit || Number(process.env.AI_MAX_EVENTS_PER_RUN || 20),
    });
  }, out);
  await step('worker', async () => {
    out.worker = await require('../modules/ai/worker').runOnce({ limit: Number(process.env.AI_MAX_TASKS_PER_RUN || 10) });
  }, out);
  await step('sla', async () => {
    out.sla = await require('../modules/ai/tasks').scanSlaBreaches();
  }, out);
  // F-02: task khong owner phai duoc phat hien/giao lai, khong nam im trong queue.
  await step('unowned', async () => {
    out.unowned = await require('../modules/ai/tasks').reconcileUnownedTasks();
  }, out);
  // F-08: vong doi snapshot context (het han -> expired -> archived). Idempotent.
  await step('snapshots', async () => {
    out.snapshots = await require('../modules/ai/snapshot-lifecycle').cleanup();
  }, out);
  await step('realtime', async () => {
    out.realtime = await require('../modules/ai/realtime').pumpAiNotifications();
  }, out);
  await step('graph', async () => {
    out.graph = await require('../modules/ai/business-graph').syncIncremental();
  }, out);
  return out;
}

/**
 * REALTIME KICK: sau khi transaction nghiệp vụ commit (event da ghi), xu ly
 * NGAY thay vi cho cron 5 phut. Khong bao gio duoc lam hong/cham response.
 * - Co khoa leader (withLeader) => khong chay chong voi cron hoac request khac.
 * - setImmediate => chay sau khi response da duoc gui.
 * - AI_REALTIME_KICK=0 de tat.
 */
function kickAiRealtime(reason = 'event') {
  if (stopping || kickQueued || active.has('tick') || process.env.AI_REALTIME_KICK === '0') return false;
  kickQueued = true;
  setImmediate(() => {
    kickQueued = false;
    runJob('tick', null, async () => {
      const out = await runAiTick({ limit: 5 });
      logger.info('realtime kick', { reason, claimed: out.orchestrator?.claimed, worked: out.worker?.claimed });
    });
  });
  return true;
}

async function morningBrief(day) {
  const data = await require('./agent-request').agentRequest('/brief?include_agents=1', {
    key: require('../config').AGENT_INTERNAL_KEY, timeoutMs: 90000,
  });
  if (!data.agents || !data.markdown) throw new Error('Incomplete agent brief');
  const orc = require('../modules/ai/orchestrator');
  let queued = 0;
  for (const [key, a] of Object.entries(data.agents)) {
    if (!a || !['critical', 'attention'].includes(a.status)) continue;
    const ev = await orc.emitEvent({
      event_type: 'agent_finding', entity_type: 'ai_agents', dept_code: a.dept || null, required: true,
      payload: { agent: key, status: a.status, findings: (a.findings || []).slice(0, 5),
        reasoning: a.reasoning || null, actions: (a.actions || []).slice(0, 5) },
      dedupe_key: `agent_finding:${key}:${day}`,
    });
    if (ev?.queued) queued += 1;
  }
  logger.info('cron 8h05: agent brief', { queued, length: data.markdown.length });
}

function runBackup() {
  return new Promise((resolve, reject) => {
    execFile('bash', [path.join(__dirname, '..', '..', 'scripts/backup.sh')],
      { timeout: 3600000, windowsHide: true }, (err) => err ? reject(err) : resolve());
  });
}

async function dailyJobs(now = new Date()) {
  const db = require('./db');
  const day = businessDayVN(now);
  const minutes = nowMinutesVN(now);
  const jobs = [];
  if (minutes >= 120 && minutes < 180 && process.env.BACKUP_IN_BACKEND === '1') {
    jobs.push(runJob('backup', day, runBackup));
  }
  if (minutes >= 210) jobs.push(runJob('cleanup', day, async () => {
    await cleanupRefreshTokens();
    await db.query("DELETE FROM scheduler_runs WHERE status<>'running' AND started_at < NOW() - INTERVAL '30 days'");
  }));
  if (minutes >= 480) {
    const finance = require('../modules/finance/service');
    jobs.push(runJob('overdue', day, () => db.tx((c) => finance.markOverdue(c))));
    jobs.push(runJob('reminders', day, async () => {
      let afterId = 0;
      let failures = 0;
      do {
        if (stopping) throw new Error('Reminder batch interrupted by shutdown');
        const batch = await db.tx(c => finance.remindAll(c, 'scheduler', null, { overdueOnly: true, afterId }));
        failures += batch.errors.filter(e => e.reason !== 'VALIDATION').length;
        afterId = batch.next;
      } while (afterId != null);
      if (failures) throw new Error('Failed reminders: ' + failures);
    }));
  }
  if (minutes >= 485) {
    jobs.push(runJob('brief', day, () => morningBrief(day)));
    jobs.push(runJob('plan', day, () => require('../modules/ai/orchestrator').seedDailyEvents()));
  }
  await Promise.all(jobs);
}

async function periodicJobs(now = new Date()) {
  const db = require('./db');
  const day = businessDayVN(now);
  const window = `${day}:${Math.floor(nowMinutesVN(now) / 5)}`;
  // The sweep also catches up missed/failed daily work, including after restart.
  await Promise.all([
    dailyJobs(now),
    runJob('sop', window, () => db.run(
      "UPDATE sop_tasks SET status='overdue' WHERE status IN ('todo','doing') AND due_date < ?", [day])),
    runJob('alerts', window, () => pumpBusinessAlerts()),
    runJob('tick', window, async () => {
      const out = await runAiTick();
      if (Object.values(out).some((part) => part?.error)) throw new Error('AI tick failed in one or more steps');
    }),
  ]);
}

function initScheduler() {
  if (handles.length) return;
  stopping = false;
  const options = { timezone: 'Asia/Ho_Chi_Minh' };
  const daily = () => dailyJobs().catch((err) => logger.error('cron daily failed', { msg: err.message }));
  const periodic = () => periodicJobs().catch((err) => logger.error('cron sweep failed', { msg: err.message }));
  handles.push(cron.schedule('0 8 * * *', daily, options));
  handles.push(cron.schedule('*/5 * * * *', periodic, options));
  if (process.env.BACKUP_IN_BACKEND === '1') handles.push(cron.schedule('0 2 * * *', daily, options));
  handles.push(cron.schedule('5 8 * * *', daily, options));
  handles.push(cron.schedule('30 3 * * *', daily, options));
  void periodic();
  logger.info('scheduler: cron VN active');
}

module.exports = { initScheduler, schedulerStatus, drainScheduler, withLeader, cleanupRefreshTokens,
  pumpBusinessAlerts, runAiTick, kickAiRealtime, dailyJobs, periodicJobs };
