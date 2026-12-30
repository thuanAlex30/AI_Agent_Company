// db.js — truy cap database cua Agent service: CHI PostgreSQL.
//
// Truoc day file nay co 2 nhanh SQLite + PostgreSQL (better-sqlite3 + file .db).
// Nay chi con PostgreSQL, ket noi qua Pool cua goi `pg` voi cau hinh tu
// DATABASE_URL hoac bo bien PG*.
//
// Agent la service RIENG: o production nen ket noi bang role co quyen toi
// thieu (vai tro `bizops_agent`), khong dung tai khoan quan tri cua backend.
// Cac thao tac ghi nghiep vu nhạy cam (tai chinh, luong, phan quyen, audit)
// phai di qua Backend API co xac thuc, khong ghi truc tiep tu Agent.
'use strict';

const { Pool } = require('pg');
const { AsyncLocalStorage } = require('async_hooks');
if (process.env.NODE_ENV !== 'test') require('dotenv').config();

// Store transaction: ham module-level trong tx phai dung CUNG client.
const txStore = new AsyncLocalStorage();
let pgPool = null;

function tzParts(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const g = (t) => parts.find((p) => p.type === t).value;
  return { y: g('year'), m: g('month'), d: g('day'), hh: g('hour'), mm: g('minute'), ss: g('second') };
}

/** Ngay nghiep vu theo gio VN: 'YYYY-MM-DD'. */
function todayVN() {
  const t = tzParts();
  return `${t.y}-${t.m}-${t.d}`;
}

/** Date "moc" tai thoi diem hien tai theo gio VN. */
function nowVN() {
  const t = tzParts();
  return new Date(Number(t.y), Number(t.m) - 1, Number(t.d), Number(t.hh), Number(t.mm), Number(t.ss));
}

/** Ngay nghiep vu +/− N ngay, theo gio VN. */
function businessDayVN(offsetDays = 0) {
  const t = tzParts();
  const dt = new Date(Date.UTC(Number(t.y), Number(t.m) - 1, Number(t.d)) + offsetDays * 86400000);
  return dt.toISOString().slice(0, 10);
}
function sinceVN(days = 30) { return businessDayVN(-Math.abs(days)); }

/** Timestamp chuan cho DB: 'YYYY-MM-DD HH:mm:ss' (gio VN). */
function nowISO() {
  const t = tzParts();
  return `${t.y}-${t.m}-${t.d} ${t.hh}:${t.mm}:${t.ss}`;
}

/** Mo ta cau hinh dang dung, DA loai bo mat khau (dung khi bao loi). */
function describeConfig(env = process.env) {
  if (env.DATABASE_URL) {
    try {
      const u = new URL(env.DATABASE_URL);
      return `postgresql://${u.username ? u.username + '@' : ''}${u.host}${u.pathname}`;
    } catch { return 'DATABASE_URL (khong parse duoc)'; }
  }
  return `postgresql://${env.PG_USER || '?'}@${env.PG_HOST || '?'}:${env.PG_PORT || 5432}/${env.PG_DB || '?'}`;
}

function hasConfig(env = process.env) {
  if (env.DATABASE_URL) return true;
  return Boolean(env.PG_HOST && env.PG_USER && env.PG_DB);
}

function getPool() {
  if (!pgPool) {
    if (!hasConfig()) {
      throw new Error(
        'Thieu cau hinh PostgreSQL: dat DATABASE_URL, hoac PG_HOST/PG_USER/PG_DB ' +
        '(va PG_PASSWORD neu can).'
      );
    }
    const positive = (raw, fallback) => {
      const n = Number(raw);
      return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : fallback;
    };
    const statementMs = positive(process.env.PG_STATEMENT_TIMEOUT_MS, 15000);
    const common = {
      max: positive(process.env.PG_POOL_MAX, 10),
      idleTimeoutMillis: positive(process.env.PG_IDLE_TIMEOUT_MS, 30000),
      allowExitOnIdle: process.env.NODE_ENV === 'test',
      connectionTimeoutMillis: positive(process.env.PG_CONN_TIMEOUT_MS, 5000),
      lock_timeout: positive(process.env.PG_LOCK_TIMEOUT_MS, 5000),
      idle_in_transaction_session_timeout: positive(process.env.PG_TX_IDLE_MS, 30000),
      statement_timeout: statementMs,
      query_timeout: Math.min(statementMs + 1500, 2147483647),
      // PARITY backend (PG-TYPE-01): pg tra BIGINT/NUMERIC dang chuoi, con code
      // nghiep vu so sanh bang so => gan parser de giong hanh vi da test.
      types: {
        getTypeParser: (oid, format) => {
          if (format === 'binary') return require('pg').types.getTypeParser(oid, format);
          if (oid === 1082) return value => value;
          if (oid === 20 || oid === 1700) {
            return value => {
              if (value == null) return null;
              const n = Number(value);
              return Number.isSafeInteger(n) && /^-?\d+(?:\.0+)?$/.test(value) ? n : value;
            };
          }
          if ([21, 23, 700, 701].includes(oid)) {
            return (v) => (v === null ? null : Number(v));
          }
          if (oid === 16) {
            return (v) => (v === null ? null : v === 't' || v === 'true' || v === true);
          }
          return require('pg').types.getTypeParser(oid, format);
        },
      },
    };
    pgPool = process.env.DATABASE_URL
      ? new Pool({ ...common, connectionString: process.env.DATABASE_URL })
      : new Pool({
        ...common,
        host: process.env.PG_HOST,
        port: Number(process.env.PG_PORT || 5432),
        user: process.env.PG_USER,
        password: process.env.PG_PASSWORD,
        database: process.env.PG_DB,
      });
    pgPool.on('error', err => console.error('pg pool error', /^[A-Z0-9_]{2,24}$/.test(err.code) ? err.code : 'DB_UNAVAILABLE'));
  }
  return pgPool;
}

/** Dong pool (test/graceful shutdown). */
async function closePool() {
  if (!pgPool) return;
  const p = pgPool;
  pgPool = null;
  await p.end();
}

// normalize tieng Viet: NFD + map d/D (mau chuan v6.1)
function norm(s = '') {
  return String(s).toLowerCase().normalize('NFD')
    .replace(/[đ]/g, 'd').replace(/[Đ]/g, 'd')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Chuyen `?` thanh `$n` (quy uoc viet SQL cua cac module). */
const BEFORE_VALUE = new Set([
  'LIKE', 'ILIKE', 'IN', 'AND', 'OR', 'NOT', 'IS', 'BETWEEN', 'VALUES', 'VALUE',
  'SET', 'WHERE', 'HAVING', 'LIMIT', 'OFFSET', 'THEN', 'ELSE', 'WHEN', 'CASE',
  'ON', 'USING', 'TO', 'SELECT', 'BY', 'INTERVAL', 'SIMILAR', 'ESCAPE', 'FROM',
  'RETURNING', 'AGAINST', 'OVER', 'FILTER', 'PARTITION', 'DISTINCT', 'ALL', 'AT',
]);

function qmarksToPg(sql, params) {
  const s = String(sql);
  if (!s.includes('?') && !/\$\d/.test(s) && !params?.length) return s;
  // Track the last significant token, not the final character of a comment.
  // Reserve native parameters even when they occur after a question mark.
  const token = /--[^\r\n]*|\/\*|[eE]?'|"|\$(?:[A-Za-z_]\w*)?\$|\$\d+|[A-Za-z_][\w$]*|\d+|@\?|\?[?|&]|\S/g;
  const parts = [];
  let start = 0;
  let maxParam = 0;
  let operand = false;
  let match;
  while ((match = token.exec(s))) {
    const t = match[0];
    if (t.startsWith('--')) continue;
    if (t === '/*') {
      let depth = 1;
      let i = token.lastIndex;
      while (depth && i < s.length) {
        if (s.startsWith('/*', i)) { depth++; i += 2; }
        else if (s.startsWith('*/', i)) { depth--; i += 2; }
        else i++;
      }
      token.lastIndex = i;
      continue;
    }
    if (t.endsWith("'") || t === '"') {
      const quote = t.at(-1);
      let i = token.lastIndex;
      while (i < s.length) {
        const ch = s[i++];
        if (ch === '\\' && t.length === 2) i++;
        else if (ch === quote) {
          if (s[i] !== quote) break;
          i++;
        }
      }
      token.lastIndex = i;
      operand = true;
    } else if (t.startsWith('$') && t.endsWith('$') && t.length > 1) {
      const end = s.indexOf(t, token.lastIndex);
      token.lastIndex = end < 0 ? s.length : end + t.length;
      operand = true;
    } else if (/^\$\d/.test(t)) {
      maxParam = Math.max(maxParam, Number(t.slice(1)));
      operand = true;
    } else if (t === '?' && !operand) {
      parts.push(s.slice(start, match.index));
      start = token.lastIndex;
      operand = true;
    } else {
      operand = t === ')' || t === ']' || (/^\w/.test(t) && !BEFORE_VALUE.has(t.toUpperCase()));
    }
  }
  if (params !== undefined && (!Array.isArray(params) || params.length !== maxParam + parts.length))
    throw new AppError('DB_BIND_MISMATCH', 'Số tham số truy vấn không khớp.', 500);
  return parts.map((part, i) => part + '$' + (maxParam + i + 1)).join('') + s.slice(start);
}

async function query(sql, params = []) {
  const txConn = txStore.getStore();
  if (txConn) return txConn.query(sql, params);
  const r = await getPool().query(qmarksToPg(sql, params), params);
  return r.rows;
}
async function get(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}
async function all(sql, params = []) { return query(sql, params); }

const NO_ID_TABLES = new Set([
  'products', 'departments', 'resource_dept', 'schema_migrations',
]);

/** Lay ten bang dich cua cau lenh INSERT/UPDATE/DELETE. */
function targetTable(sql) {
  const s = String(sql).trim();
  let m = /^\s*insert\s+into\s+["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?/i.exec(s);
  if (m) return m[1].toLowerCase();
  m = /^\s*update\s+["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?/i.exec(s);
  if (m) return m[1].toLowerCase();
  m = /^\s*delete\s+from\s+["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?/i.exec(s);
  if (m) return m[1].toLowerCase();
  return null;
}

function withReturning(sql) {
  const s = String(sql).trim();
  if (/\breturning\b/i.test(s)) return s;
  if (!/^\s*(insert|update|delete)\b/i.test(s)) return s;
  const t = targetTable(s);
  if (t && NO_ID_TABLES.has(t)) return s;
  return s.replace(/\s*$/, '') + ' RETURNING id';
}

/** Them FOR UPDATE cho SELECT trong transaction (row-level lock). */
function withForUpdate(sql) {
  const s = String(sql).trim();
  if (/\bfor\s+update\b/i.test(s)) return s;
  if (!/^\s*select\b/i.test(s)) return s;
  return s.replace(/\s*$/, '') + ' FOR UPDATE';
}

const { AppError } = require('./errors');

/** Lay ID ban ghi vua tao — fail-fast, khong fallback ORDER BY id DESC. */
function insertedId(r, table, label = '') {
  const id = r?.lastInsertRowid;
  if (!(typeof id === 'number' ? Number.isSafeInteger(id) && id > 0 :
    typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n)) {
    throw new AppError('INTERNAL', `Khong lay duoc id ban ghi vua tao${label ? ' (' + label + ')' : ''}`, 500);
  }
  return Number.isSafeInteger(Number(id)) ? Number(id) : id;
}

async function run(sql, params = []) {
  const txConn = txStore.getStore();
  if (txConn) return txConn.run(sql, params);
  const r = await getPool().query(qmarksToPg(withReturning(sql), params), params);
  return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id };
}

async function tx(fn) {
  if (txStore.getStore()) throw new AppError('TX_NESTED', 'Nested transaction', 409);
  const client = await getPool().connect();
  let discard = false, active = false, committing = false, pending = 0;
  const onError = () => { discard = true; };
  client.on?.('error', onError);
  async function execute(sql, params) {
    if (!active) throw new AppError('TX_CLOSED', 'Transaction closed', 409);
    if (discard) throw new AppError('DB_UNAVAILABLE', 'Database unavailable', 503);
    pending++;
    try {
      return await client.query(qmarksToPg(sql, params), params);
    } catch (error) {
      if (error.message === 'Query read timeout') discard = true;
      throw error;
    } finally { pending--; }
  }
  try {
    await client.query('BEGIN');
    active = true;
    const conn = {
      query: (s, p = []) => execute(s, p).then((r) => r.rows),
      get: async (s, p = []) => (await conn.query(s, p))[0] || null,
      run: async (s, p = []) => {
        const r = await execute(withReturning(s), p);
        return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id };
      },
      lock: async (s, p = []) => {
        const r = await execute(withForUpdate(s), p);
        return r.rows[0] || null;
      },
    };
    const out = await txStore.run(conn, () => fn(conn));
    active = false;
    if (pending) throw new AppError('TX_PENDING', 'Transaction has unfinished queries', 500);
    if (discard) throw new AppError('DB_UNAVAILABLE', 'Database timeout', 503);
    committing = true;
    const result = await client.query('COMMIT');
    committing = false;
    if (result.command === 'ROLLBACK') throw new AppError('TX_ABORTED', 'Transaction aborted', 500);
    return out;
  } catch (e) {
    active = false;
    const rejected = e.severity === 'ERROR' && /^[0-9A-Z]{5}$/.test(e.code || '') && !/^(08|57P|40003)/.test(e.code);
    if (committing && !rejected) {
      discard = true;
      throw new AppError('COMMIT_UNKNOWN', 'Chưa xác định kết quả giao dịch. Kiểm tra trước khi thử lại.', 503);
    }
    if (pending || discard || e.message === 'Query read timeout') discard = true;
    else {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
    }
    throw e;
  } finally {
    client.removeListener?.('error', onError);
    client.release(discard);
  }
}

module.exports = {
  query, get, all, run, tx, norm, nowVN, todayVN, businessDayVN, sinceVN, nowISO,
  withReturning, targetTable, withForUpdate, insertedId, NO_ID_TABLES, tzParts,
  getPool, closePool, hasConfig, describeConfig, qmarksToPg,
};
