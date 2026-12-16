// scheduler.js — NOI DUY NHAT duoc lap lich (verify enforce).
// 4 cron Asia/Ho_Chi_Minh: 8h markOverdue+remindAll, */5 sop overdue, 2h backup, 8h05 brief.
const cron = require('node-cron');
const { execFile } = require('child_process');
const path = require('path');
const logger = require('./logger');

/**
 * PHASE 8 (C6): LEADER ELECTION cho cron.
 *
 * Truoc day moi instance backend deu lap lich => 2 container = markOverdue/
 * remindAll/backup chay 2 lan (nhac no 2 tin, backup ghi de nhau).
 *
 * - PostgreSQL: `pg_try_advisory_lock(key)` — chi 1 session giu duoc khoa.
 * - SQLite: file lock (create-exclusive) giong bootstrap-lock.
 *
 * Ham `run` chi thuc thi khi gianh duoc quyen; nho giai phong sau khi xong.
 */
const CRON_LOCK_KEY = 918273645;

async function withLeader(fn) {
  const db = require('./db');
  // FAIL-CLOSED: khong giu duoc advisory lock thi KHONG chay (khong duoc chay
  // khong khoa, vi se lap lai dung loi "cron chay 2 lan" ma ham nay sinh ra de sua).
  const client = await db.getPool().connect();
  try {
    const r = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [CRON_LOCK_KEY]);
    if (!r.rows[0] || !r.rows[0].ok) return null; // instance khac dang chay
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [CRON_LOCK_KEY]).catch(() => {});
    }
  } finally { client.release(); }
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
  const { run, toUtcDateTime } = require('./db');
  const cutoff = toUtcDateTime(new Date(Date.now() - 30 * 86400000));
  const now = new Date().toISOString();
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
  const soon = new Date(Date.now() + dueWindowDays * 86400000).toISOString().slice(0, 10);

  await db.tx(async (c) => {
    // 1) Cong no CON MO co han: qua han (< hom nay) hoac sap den han (<= hom nay+N).
    const debts = await c.query(
      `SELECT id, type, amount, paid, due_date, status, customer_id FROM debts
        WHERE status IN ('open','overdue') AND due_date IS NOT NULL AND paid < amount AND due_date <= ?
        ORDER BY due_date ASC LIMIT 200`, [soon]
    );
    for (const d of debts) {
      const overdue = String(d.due_date).slice(0, 10) < today;
      const kind = overdue ? 'overdue' : 'due_soon';
      const r = await notify.onDebtDue(c, { debt: d, kind });
      if (overdue) out.debt_overdue += r.ids.length; else out.debt_due += r.ids.length;
    }

    // 2) Ton kho duoi nguong: ton = tong stock_moves, nguong = products.stock_alert.
    const lows = await c.query(
      `SELECT p.sku, p.name, p.stock_alert,
              COALESCE((SELECT SUM(s.qty) FROM stock_moves s WHERE s.product_sku=p.sku),0) AS stock
         FROM products p
        WHERE COALESCE((SELECT SUM(s2.qty) FROM stock_moves s2 WHERE s2.product_sku=p.sku),0) <= p.stock_alert
        ORDER BY p.sku LIMIT 200`
    );
    for (const p of lows) {
      // products khoa chinh la sku (khong co id) => entity_id de trong, danh theo SKU.
      const r = await notify.onStockLow(c, { product: { id: null, sku: p.sku, name: p.name }, stock: Number(p.stock || 0), threshold: Number(p.stock_alert || 0) });
      out.stock_low += r.ids.length;
    }
  });
  out.flushed = await notify.flushOutbox();
  return out;
}

/**
 * 1 buoc trong nhip AI: loi cua buoc nay KHONG duoc chan cac buoc sau.
 * Truoc day ca tick nam trong 1 try/catch => 1 cau SQL sai lam mat toan bo
 * viec xu ly su kien, thuc thi task, SLA, realtime, thong bao, graph.
 */
async function step(name, fn, out = null) {
  try {
    return await fn();
  } catch (e) {
    logger.error(`cron AI buoc "${name}" fail`, { msg: String(e.message || e).slice(0, 300) });
    if (out && typeof out === 'object') out[name] = { error: String(e.message || e).slice(0, 200) };
    return null;
  }
}

/** Nhip AI day du, moi buoc doc lap. Dung chung cho cron 5 phut va realtime kick. */
async function runAiTick({ limit = null } = {}) {
  const out = { orchestrator: null, worker: null, sla: null, realtime: null, alerts: null, graph: null };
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
  await step('alerts', async () => {
    out.alerts = await pumpBusinessAlerts();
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
  if (String(process.env.AI_REALTIME_KICK || '1') === '0') return false;
  setImmediate(() => {
    withLeader(async () => {
      const out = await runAiTick({ limit: 5 });
      logger.info('realtime kick', { reason, claimed: out.orchestrator?.claimed ?? null, worked: out.worker?.claimed ?? null });
    }).catch((e) => logger.warn('realtime kick fail', { reason, msg: String(e.message || e).slice(0, 200) }));
  });
  return true;
}

function initScheduler() {
  cron.schedule('0 8 * * *', async () => {
    try {
      await withLeader(async () => {
        const { tx } = require('./db');
        const financeService = require('../modules/finance/service');
        await tx(async (conn) => {
          const m = await financeService.markOverdue(conn);
          const r = await financeService.remindAll(conn, 'scheduler');
          logger.info('cron 8h07: markOverdue+remindAll', { ...m, ...r });
        });
      });
    } catch (e) { logger.error('cron 8h fail', { msg: e.message }); }
  }, { timezone: 'Asia/Ho_Chi_Minh' });

  cron.schedule('*/5 * * * *', async () => {
    try {
      await withLeader(async () => {
        const { run, businessDayVN } = require('./db');
        const r = await run("UPDATE sop_tasks SET status='overdue' WHERE status IN ('todo','doing') AND due_date IS NOT NULL AND due_date < ?", [businessDayVN()]);
        if (r.changes) logger.info('cron 5p: sop overdue', { changes: r.changes });
        // AI TICK: moi buoc doc lap (xem runAiTick). Cron la LUOI AN TOAN cho
        // event bi sot; duong chinh la realtime kick sau khi commit.
        const out = await runAiTick();
        const { orchestrator: orc, worker: work, sla, realtime: pushed, alerts, graph: graphSync, unowned } = out;
        if ((orc && orc.claimed) || (work && work.claimed) || (sla && sla.checked)
          || (pushed && (pushed.tasks || pushed.fallback || pushed.recovery))
          || (alerts && (alerts.debt_due || alerts.debt_overdue || alerts.stock_low))
          || (unowned && (unowned.recovered || unowned.escalated))
          || (graphSync && !graphSync.skipped && (graphSync.nodes || graphSync.edges))) {
          logger.info('cron AI tick', { orc, work, sla, pushed, alerts, unowned, graph: graphSync });
        }
      });
    } catch (e) { logger.error('cron sop/AI tick fail', { msg: e.message }); }
  }, { timezone: 'Asia/Ho_Chi_Minh' });

  // OPS-04: backup KHONG chay trong container backend nua.
  // node:20-alpine khong co bash/pg_dump -> execFile('bash') fail ngay.
  // Backup chay bang service rieng (`backup` trong docker-compose) tren
  // image co tool, luu vao volume persistent. O day chi ghi log de nho.
  if (process.env.BACKUP_IN_BACKEND === '1') {
    cron.schedule('0 2 * * *', async () => {
      execFile('bash', [path.join(__dirname, '..', '..', 'scripts/backup.sh')], (err, stdout, stderr) => {
        if (err) logger.error('cron backup fail', { msg: err.message });
        else logger.info('cron 2h: backup xong');
      });
    }, { timezone: 'Asia/Ho_Chi_Minh' });
    logger.warn('scheduler: backup cron bat trong backend (BACKUP_IN_BACKEND=1)');
  } else {
    logger.info('scheduler: backup chay boi service rieng (docker-compose: backup)');
  }

  cron.schedule('5 8 * * *', async () => {
    const url = process.env.AGENT_URL || 'http://localhost:3100';
    const key = require('./config').AGENT_INTERNAL_KEY;
    try {
      // brief qua agent_svc (HTTP) — backend khong giu rule/LLM, chi lap lich
      const r = await fetch(url + '/brief', { headers: { 'x-agent-key': key } });
      const body = await r.json().catch(() => ({}));
      if (body.ok) logger.info('cron 8h05: brief tu agent', { len: String(body.data?.markdown || '').length });
      else logger.error('cron brief agent fail', { status: r.status });
    } catch (e) { logger.error('cron brief fail', { msg: e.message }); }

    // P0-08: brief phai co HANH DONG, khong chi la van ban. Lay bao cao dieu
    // hanh co cau truc (finding + hanh dong de xuat) va ghi thanh su kien
    // dieu hanh de Central AI tao plan/task. Loi o day khong lam hong brief.
    try {
      const ar = await fetch(url + '/agents', { headers: { 'x-agent-key': key } });
      const ab = await ar.json().catch(() => ({}));
      if (!ab.ok) {
        logger.error('cron agents brief fail', { status: ar.status });
      } else {
        const orc = require('../modules/ai/orchestrator');
        const agents = ab.data?.agents || {};
        let queued = 0;
        for (const [k, a] of Object.entries(agents)) {
          if (!a || !['critical', 'attention'].includes(a.status)) continue;
          const ev = await orc.emitEvent({
            event_type: 'agent_finding', entity_type: 'ai_agents', entity_id: null, dept_code: a.dept || null,
            payload: { agent: k, status: a.status, findings: (a.findings || []).slice(0, 5), reasoning: a.reasoning || null, actions: (a.actions || []).slice(0, 5) },
            dedupe_key: `agent_finding:${k}:${require('./db').todayVN()}`,
          });
          if (ev && ev.queued) queued += 1;
        }
        logger.info('cron 8h05: agent brief -> events', { queued, summary: ab.data?.summary || null });
      }
    } catch (e2) { logger.error('cron agents brief fail', { msg: e2.message }); }

    // Central AI tao ke hoach dieu hanh va giao viec that (plan -> task).
    try {
      await withLeader(async () => {
        const out = await require('../modules/ai/orchestrator').seedDailyEvents();
        logger.info('cron 8h05: AI ke hoach dieu hanh', out);
      });
    } catch (e) { logger.error('cron AI plan fail', { msg: e.message }); }
  }, { timezone: 'Asia/Ho_Chi_Minh' });

  // AI ORCHESTRATOR TICK (event-driven, khong chi dua vao cron): xu ly su kien
  // dieu hanh + quet SLA. Cron chi la nhip; su kien duoc day tu nghiep vu.
  // Da GOP vao cron 5 phut o tren de khong them cron moi (dung 5 cron VN).

  // Phase 2 (P1-12) + Phase 8 (C6): don refresh_tokens (dieu kien dung chieu).
  cron.schedule('30 3 * * *', async () => {
    try {
      await withLeader(cleanupRefreshTokens);
    } catch (e) { logger.error('cron don refresh_tokens fail', { msg: e.message }); }
  }, { timezone: 'Asia/Ho_Chi_Minh' });

  logger.info('scheduler: cron VN active');
}

module.exports = { initScheduler, withLeader, cleanupRefreshTokens, pumpBusinessAlerts, runAiTick, kickAiRealtime };
