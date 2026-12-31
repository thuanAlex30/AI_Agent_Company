// migrate.js — chay migration PostgreSQL va seed demo.
//
// PostgreSQL-only: chi con MOT he migration (`*.postgres.sql`).
//   - schema_migrations ghi version da ap dung => khong chay lai.
//   - Chay tuan tu theo danh sach, moi file trong 1 transaction.
//   - Advisory lock => 2 process khong the migrate cung luc.
//   - Seed demo CHI khi duoc yeu cau tuyet doi va khong phai production.
//
// File migration SQLite cu nam o migrations/legacy-sqlite/ (khong chay).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const { MIG_DIR, migrationFiles, fileVersion } = require('./migration-files');
const SEED_LOCK_KEY = 827364519;

/**
 * Tach SQL thanh TUNG statement (an toan voi string literal, comment,
 * dollar-quoted $$...$$ cua PostgreSQL, va trigger co ';' ben trong body).
 */
function splitStatements(sql) {
  const out = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let inDollar = false;
  let dollarTag = '';
  let inTrigger = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      buf += ch;
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      buf += ch;
      if (ch === '*' && next === '/') { buf += next; i++; inBlockComment = false; }
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'") {
        if (next === "'") { buf += next; i++; } else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      buf += ch;
      if (ch === '"') {
        if (next === '"') { buf += next; i++; } else inDouble = false;
      }
      continue;
    }
    if (inDollar) {
      buf += ch;
      if (ch === '$' && sql.startsWith(dollarTag, i)) {
        buf += sql.slice(i + 1, i + dollarTag.length);
        i += dollarTag.length - 1;
        inDollar = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') { inLineComment = true; buf += ch; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; buf += ch; continue; }
    if (ch === "'") { inSingle = true; buf += ch; continue; }
    if (ch === '"') { inDouble = true; buf += ch; continue; }
    if (ch === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) { inDollar = true; dollarTag = m[0]; buf += m[0]; i += m[0].length - 1; continue; }
    }
    buf += ch;

    if (!inTrigger) {
      const code = buf.replace(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
      if (/^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(code)) inTrigger = true;
    }
    if (ch === ';') {
      if (inTrigger) {
        if (/\bEND\s*;\s*$/i.test(buf) || /\bEXECUTE\s+(?:FUNCTION|PROCEDURE)\s+[^;]+\)\s*;\s*$/i.test(buf)) {
          const stmt = buf.trim();
          if (stmt) out.push(stmt);
          buf = '';
          inTrigger = false;
        }
        continue;
      }
      const stmt = buf.trim();
      if (stmt) out.push(stmt);
      buf = '';
      continue;
    }
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

/** Loai comment + khoang trang de error message de doc. */
function stmtLabel(stmt) {
  return stmt.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
}

// Loi "da ton tai" (chay lai migration tren DB da co schema) duoc bo qua;
// moi loi khac phai nem ra.
const IGNORABLE_PG = /(already exists|duplicate key value violates unique constraint)/i;

function fileChecksum(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(MIG_DIR, file))).digest('hex');
}

/**
 * Ap dung tat ca migration con thieu.
 * @param {object} [opts]
 * @param {import('pg').Pool} [opts.pool] pool co san (test); mac dinh tao tu env.
 */
async function migrate(opts = {}) {
  if (!opts.schemaOnly) require('dotenv').config();
  const { createPool, closePool } = require('../db/database');
  const ownPool = !opts.pool;
  const pool = opts.pool || createPool();

  const client = await pool.connect();
  try {
    // MIG-02/MIG-03: moi migration la 1 don vi nguyen tu va duoc khoa bang
    // advisory lock CUNG TRANSACTION. Toan bo DDL + dong version nam trong tx;
    // that bai => ROLLBACK (khong ghi version, khong de schema dang do).
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [SEED_LOCK_KEY]);
    if (opts.beforeSchema) await opts.beforeSchema(client);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP)'
    );
    await client.query(
      'ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT'
    );
    const { rows } = await client.query('SELECT version, checksum FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.version, r.checksum]));

    for (const file of migrationFiles()) {
      const ver = fileVersion(file);
      const sum = fileChecksum(file);
      if (applied.has(ver)) {
        // Migration da ap dung bi sua sau do => canh bao (khong tu chay lai).
        if (applied.get(ver) && applied.get(ver) !== sum) {
          console.warn(`CANH BAO: migration ${ver} da bi chinh sua sau khi ap dung (checksum khac). Khong chay lai.`);
        }
        console.log('Skip (da apply):', ver);
        continue;
      }
      const sql = fs.readFileSync(path.join(MIG_DIR, file), 'utf8');
      for (const stmt of splitStatements(sql)) {
        try {
          await client.query(stmt);
        } catch (e) {
          if (IGNORABLE_PG.test(String(e.message || ''))) {
            console.warn('Skip (da co):', stmtLabel(stmt));
            continue;
          }
          throw new Error(`[migrate] ${ver}: ${stmtLabel(stmt)}\n  -> ${e.message}`);
        }
      }
      await client.query(
        'INSERT INTO schema_migrations(version, checksum, applied_at) VALUES($1, $2, CURRENT_TIMESTAMP) ON CONFLICT(version) DO NOTHING',
        [ver, sum]
      );
      console.log('Migrated:', ver);
    }
    if (opts.beforeCommit) await opts.beforeCommit(client);
    await client.query('COMMIT');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (rbErr) {
      console.warn('migrate rollback fail:', String((rbErr && rbErr.message) || rbErr).slice(0, 200));
    }
    throw e;
  } finally {
    client.release();
    if (ownPool) await closePool();
  }

  if (opts.schemaOnly) return;
  // --- Seed: CHI chay khi duoc yeu cau tuyet doi ---
  // Production: tuyet doi khong seed.
  const explicit = process.argv.includes('--seed') || process.env.ALLOW_AUTO_SEED === '1';
  const isProd = process.env.NODE_ENV === 'production';
  // Production: chan seed demo ke ca khi goi `npm run seed:demo`. Chi mo khi
  // doi van hanh dat ALLOW_DEMO_SEED=1 (vi du: dung lai demo tren may that).
  if (isProd && process.env.ALLOW_DEMO_SEED !== '1') {
    console.warn('Seed skipped: production khong duoc seed demo (dat ALLOW_DEMO_SEED=1 neu that su can).');
  } else if (explicit) {
    const { get } = require('../common/db');
    // Kiem tra DUNG user seed ('admin'): nhieu file test chay song song tren
    // cung DB, COUNT(*) co the > 0 vi file khac da chen user => seed bi skip sai.
    const admin = await get("SELECT id FROM users WHERE username='admin'");
    if (!admin) await seedDemo();
    else console.log('Seed skipped (user admin da ton tai - seed idempotent, khong ghi de du lieu cu).');
  } else {
    console.log('Seed skipped (chi chay bang `npm run seed:demo` hoac ALLOW_AUTO_SEED=1).');
  }
}

// Tinh placeholder ngay trong JS (khong dung date('now') cua DB).
function seedDateValues() {
  const { businessDayVN, todayVN } = require('../common/db');
  const map = { __YM__: todayVN().slice(0, 7) };
  for (let i = 0; i <= 400; i++) {
    map[`__D_m${i}__`] = businessDayVN(-i);
    map[`__D_p${i}__`] = businessDayVN(i);
  }
  map.__D_0__ = businessDayVN(0);
  return map;
}

async function seedDemo() {
  const { createPool, closePool } = require('../db/database');
  const seedPath = path.join(__dirname, 'seeds/demo.sql');
  let sql = fs.readFileSync(seedPath, 'utf8');
  const adminHash = await bcrypt.hash('Admin@123', 10);
  const userHash = await bcrypt.hash('User@123', 10);
  sql = sql.replaceAll('__ADMIN_HASH__', adminHash).replaceAll('__USER_HASH__', userHash);

  const dates = seedDateValues();
  sql = sql.replace(/__D_[mp]?\d+__|__YM__/g, (tok) => {
    if (!(tok in dates)) throw new Error('Seed placeholder khong xac dinh: ' + tok);
    return "'" + dates[tok] + "'";
  });
  const leftover = sql.match(/__[A-Z0-9_]+__/g);
  if (leftover) throw new Error('Seed con placeholder chua thay: ' + [...new Set(leftover)].join(', '));

  const pool = createPool();
  const client = await pool.connect();
  try { await client.query(sql); } finally { client.release(); await closePool(); }

  // [L1] Seed chen du lieu SAU migration backfill => chay lai backfill
  // (idempotent, chi chen dong con thieu) ngay sau seed.
  const backfillFile = '010_backfill_scope_gaps.postgres.sql';
  const backfillPath = path.join(MIG_DIR, backfillFile);
  if (fs.existsSync(backfillPath)) {
    const backfillSql = fs.readFileSync(backfillPath, 'utf8');
    const pool2 = createPool();
    const client2 = await pool2.connect();
    try {
      for (const stmt of splitStatements(backfillSql)) {
        try { await client2.query(stmt); } catch (e) {
          if (!IGNORABLE_PG.test(String(e.message || ''))) throw e;
        }
      }
    } finally { client2.release(); await closePool(); }
  }
  console.log('Seeded demo.');
}

if (require.main === module) {
  migrate().then(() => { console.log('DB ready'); process.exit(0); })
    .catch((e) => { console.error('MIGRATE FAIL:', e.message); process.exit(1); });
}
module.exports = { migrate, splitStatements, migrationFiles };
