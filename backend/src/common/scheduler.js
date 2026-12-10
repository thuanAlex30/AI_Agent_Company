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

/**
 * PID con song khong? `process.kill(pid, 0)` chi kiem tra su ton tai.
 * - ESRCH: khong con process do.
 * - EPERM: process ton tai nhung khac user => COI NHU CON SONG (an toan hon).
 */
function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}

async function withLeader(fn) {
  const db = require('./db');
  if (process.env.PG_HOST) {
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
  // SQLite: 1 process duy nhat theo file lock.
  const fs = require('fs');
  const lockPath = path.join(path.dirname(path.resolve(process.env.DATABASE_PATH || './data/bizops.db')), '.cron.lock');
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const fd = fs.openSync(lockPath, 'wx');
    try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    // Lock da ton tai: chu lock con song hay da chet?
    let holder = 0;
    try { holder = Number(fs.readFileSync(lockPath, 'utf8') || 0); } catch (e2) { holder = 0; }    // Dang chay trong CHINH process nay (goi long nhau) => khong chay tiep.
    if (holder === process.pid) return null;
    if (holder && isAlive(holder)) return null; // instance khac dang chay
    // Lock cu cua process DA CHET (hoac file rong) => don roi gianh lai.
    try { fs.unlinkSync(lockPath); } catch (e2) { if (e2.code !== 'ENOENT') return null; }
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try { fs.writeSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
    } catch (e2) { return null; } // instance khac gianh truoc
  }
  try {
    return await fn();
  } finally {
    try { fs.unlinkSync(lockPath); } catch (e) { void e; }
  }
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
      });
    } catch (e) { logger.error('cron sop fail', { msg: e.message }); }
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
    try {
      // brief qua agent_svc (HTTP) — backend khong giu rule/LLM, chi lap lich
      const url = process.env.AGENT_URL || 'http://localhost:3100';
      const cfgKeys = require('./config');
      const key = cfgKeys.AGENT_INTERNAL_KEY;
      const r = await fetch(url + '/brief', { headers: { 'x-agent-key': key } });
      const body = await r.json().catch(() => ({}));
      if (body.ok) logger.info('cron 8h05: brief tu agent', { len: String(body.data?.markdown || '').length });
      else logger.error('cron brief agent fail', { status: r.status });
    } catch (e) { logger.error('cron brief fail', { msg: e.message }); }
  }, { timezone: 'Asia/Ho_Chi_Minh' });

  // Phase 2 (P1-12) + Phase 8 (C6): don refresh_tokens (dieu kien dung chieu).
  cron.schedule('30 3 * * *', async () => {
    try {
      await withLeader(cleanupRefreshTokens);
    } catch (e) { logger.error('cron don refresh_tokens fail', { msg: e.message }); }
  }, { timezone: 'Asia/Ho_Chi_Minh' });

  logger.info('scheduler: cron VN active');
}

module.exports = { initScheduler, withLeader, cleanupRefreshTokens };
