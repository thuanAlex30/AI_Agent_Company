// database.js — ket noi PostgreSQL DUY NHAT cua backend.
//
// Vi sao tach rieng: truoc day db.js tron lan 2 dialect (SQLite + PostgreSQL)
// trong cung file, nen khong the chung minh "he thong chi con mot database".
// File nay chi con mot duong: PostgreSQL Pool. Moi thu lien quan den file
// database (.db, better-sqlite3) da bi loai bo khoi runtime.
//
// Cau hinh (uu tien DATABASE_URL, sau do la bo bien PG*):
//   DATABASE_URL=postgresql://user:password@host:5432/bizops
//   PG_HOST / PG_PORT / PG_USER / PG_PASSWORD / PG_DB
//
// Nguyen tac:
//   - Thieu cau hinh => nem loi NGAY (khong khoi dong o trang thai "gia vo da
//     ket noi database").
//   - Khong bao gio log mat khau / chuoi ket noi co bi mat.
//   - Pool co timeout ket noi, idle va statement timeout.
//   - Co graceful shutdown (end pool) de test/process thoat sach.
'use strict';

const { Pool } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');

// Store transaction: cac ham module-level (run/get/query/all) goi trong tx
// phai di qua CUNG mot client, khong duoc lay connection khac trong pool.
const txStore = new AsyncLocalStorage();

let pool = null;

/** Mo ta cau hinh dang dung, DA loai bo mat khau (dung de log khi loi). */
function describeConfig(env = process.env) {
  if (env.DATABASE_URL) {
    try {
      const u = new URL(env.DATABASE_URL);
      return `postgresql://${u.username ? u.username + '@' : ''}${u.host}${u.pathname}`;
    } catch {
      return 'DATABASE_URL (khong parse duoc)';
    }
  }
  return `postgresql://${env.PG_USER || '?'}@${env.PG_HOST || '?'}:${env.PG_PORT || 5432}/${env.PG_DB || '?'}`;
}

/** Co du cau hinh ket noi PostgreSQL chua. */
function hasConfig(env = process.env) {
  if (env.DATABASE_URL) return true;
  return Boolean(env.PG_HOST && env.PG_USER && env.PG_DB);
}

function buildPoolConfig(env = process.env) {
  const positive = (raw, fallback) => Number.isSafeInteger(Number(raw)) && Number(raw) > 0 && Number(raw) <= 2147483647 ? Number(raw) : fallback;
  const statementMs = positive(env.PG_STATEMENT_TIMEOUT_MS, 15000);
  const common = {
    max: positive(env.PG_POOL_MAX, 10),
    // Test workers can exit once every checked-out client has been released.
    allowExitOnIdle: env.NODE_ENV === 'test',
    idleTimeoutMillis: positive(env.PG_IDLE_TIMEOUT_MS, 30000),
    connectionTimeoutMillis: positive(env.PG_CONN_TIMEOUT_MS, 5000),
    lock_timeout: positive(env.PG_LOCK_TIMEOUT_MS, 5000),
    idle_in_transaction_session_timeout: positive(env.PG_TX_IDLE_MS, 30000),
    statement_timeout: statementMs,
    // The server cannot enforce its statement deadline during a network stall.
    query_timeout: Math.min(statementMs + 1500, 2147483647),
    // PG-TYPE-01: driver `pg` mac dinh tra BIGINT/NUMERIC/INT4/INT8 dang CHUOI
    // (de khong mat do chinh xac). Cac module nghiep vu lai so sanh bang so
    // (`r1.id === r2.id`, `Number(debt.amount)`), nen giu parser tra Number /
    // Boolean giong het hanh vi cu da duoc test chap nhan.
    // Rieng NUMERIC tien te: xem ghi chu o docs/05-database.md.
    types: {
      getTypeParser: (oid, format) => {
        // DATE is a calendar day, not a timestamp. Preserve the database day across time zones.
        if (oid === 1082 && format !== 'binary') return value => value;
        // 20=int8, 21=int2, 23=int4, 1700=numeric, 700=float4, 701=float8
        if (format !== 'binary' && (oid === 20 || oid === 1700)) {
          return value => {
            if (value == null) return null;
            const n = Number(value);
            return Number.isSafeInteger(n) && /^-?\d+(?:\.0+)?$/.test(value) ? n : value;
          };
        }
        if (format !== 'binary' && [21, 23, 700, 701].includes(oid)) {
          return (v) => (v === null ? null : Number(v));
        }
        // 16=bool
        if (oid === 16) {
          return (v) => (v === null ? null : v === 't' || v === 'true' || v === true);
        }
        return require('pg').types.getTypeParser(oid, format);
      },
    },
  };
  if (env.DATABASE_URL) return { ...common, connectionString: env.DATABASE_URL };
  return {
    ...common,
    host: env.PG_HOST,
    port: Number(env.PG_PORT || 5432),
    user: env.PG_USER,
    password: env.PG_PASSWORD,
    database: env.PG_DB,
  };
}

/** Tao pool moi (khong cache) — dung cho migration/script can pool rieng. */
function createPool(env = process.env) {
  if (!hasConfig(env)) {
    throw new Error(
      'Thieu cau hinh PostgreSQL: dat DATABASE_URL, hoac PG_HOST/PG_USER/PG_DB ' +
      '(va PG_PASSWORD neu can).'
    );
  }
  const p = new Pool(buildPoolConfig(env));
  // Loi tren idle client (vd server restart) khong duoc lam crash process.
  p.on('error', (e) => {
    try {
      // Keep operational signal without logging raw connection errors/credentials.
      const code = typeof e?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(e.code) ? e.code : 'UNKNOWN';
      require('../common/logger').error('pg pool error', { code });
    } catch { /* logger fail -> bo qua, khong crash */ }
  });
  return p;
}

/** Pool dung chung cua process. */
function getPool() {
  if (!pool) {
    pool = createPool();
  }
  return pool;
}

/** Dong pool (graceful shutdown / test cleanup). */
async function closePool() {
  if (!pool) return;
  const p = pool;
  pool = null;
  await p.end();
}

async function ping() {
  const r = await getPool().query('SELECT 1 AS ok');
  return r.rows[0]?.ok === 1;
}

module.exports = {
  txStore, hasConfig, describeConfig, buildPoolConfig, createPool, getPool, closePool, ping,
};
