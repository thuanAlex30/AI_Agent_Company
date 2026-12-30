// db.js — API truy cap database DUY NHAT cua backend (PostgreSQL only).
//
// Truoc day file nay chua ca 2 nhanh SQLite + PostgreSQL. Nay chi con
// PostgreSQL: ket noi o ./database.js, con day la lop tien ich giu API cu
// (`query/get/all/run/tx`) cho cac module nghiep vu khong phai sua.
//
// Cac "parity" cu (them RETURNING id, doi `?` thanh `$n`, FOR UPDATE...) van
// duoc giu vi chung la quy uoc API ma module dang dua vao, khong con la
// nhanh dialect.
'use strict';

const { AppError } = require('../common/errors');
const Time = require('../common/time');
const { txStore, getPool, closePool } = require('../db/database');
require('dotenv').config();

// ---------------------------------------------------------------------------
// Thoi gian nghiep vu: mot nguon duy nhat (common/time.js, Asia/Ho_Chi_Minh).
// ---------------------------------------------------------------------------
function todayVN() { return Time.businessDayVN(new Date(), 0); }
function nowVN() {
  const t = Time.vnParts();
  return new Date(Number(t.y), Number(t.m) - 1, Number(t.d), Number(t.hh), Number(t.mm), Number(t.ss));
}
function businessDayVN(a = 0, b = 0) {
  if (a instanceof Date || typeof a === 'string') return Time.businessDayVN(a, b || 0);
  if (typeof a === 'number') return Time.businessDayVN(new Date(), a);
  return Time.businessDayVN(a || new Date(), b || 0);
}
function sinceVN(days = 30) { return Time.businessDayVN(new Date(), -Math.abs(days)); }
function nowISO() {
  const t = Time.vnParts();
  return `${t.y}-${t.m}-${t.d} ${t.hh}:${t.mm}:${t.ss}`;
}
function toSqlDateTime(d = new Date()) {
  const t = Time.vnParts(d);
  return `${t.y}-${t.m}-${t.d} ${t.hh}:${t.mm}:${t.ss}`;
}
function toUtcDateTime(d = new Date()) {
  return new Date(d).toISOString().slice(0, 19).replace('T', ' ');
}
function nowPlusMinutesISO(min = 15) {
  return toUtcDateTime(new Date(Date.now() + min * 60000));
}
function isExpired(value, now) {
  if (arguments.length < 2 || now === undefined) return Time.isExpired(value, new Date());
  return Time.isExpired(value, now);
}

// ---------------------------------------------------------------------------
// Tien ich SQL
// ---------------------------------------------------------------------------

/** Nhan dien loi UNIQUE constraint (idempotency key trung) => tra ban ghi cu. */
function isUniqueViolation(err) {
  if (!err) return false;
  if (err.code === '23505') return true;
  return /unique constraint|duplicate key/i.test(String(err.message || ''));
}

/** Normalize tieng Viet: NFD + map d/D. */
function norm(s = '') {
  return String(s).toLowerCase().normalize('NFD')
    .replace(/[đ]/g, 'd').replace(/[Đ]/g, 'd')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Chuyen `?` thanh `$n` co hieu string literal / identifier / comment / toan
 * tu JSONB (`?`, `?|`, `?&`, `??`...). Day la quy uoc viet SQL cua toan bo
 * module: cu phap SQL van viet voi `?`, adapter doi sang PostgreSQL.
 */
const BEFORE_VALUE = new Set([
  'LIKE', 'ILIKE', 'IN', 'AND', 'OR', 'NOT', 'IS', 'BETWEEN', 'VALUES', 'VALUE',
  'SET', 'WHERE', 'HAVING', 'LIMIT', 'OFFSET', 'THEN', 'ELSE', 'WHEN', 'CASE',
  'ON', 'USING', 'TO', 'SELECT', 'BY', 'INTERVAL', 'SIMILAR', 'ESCAPE', 'FROM',
  'RETURNING', 'AGAINST', 'OVER', 'FILTER', 'PARTITION', 'DISTINCT', 'ALL', 'AT',
]);

function qmarksToPg(sql, params, tokens) {
  const s = String(sql);
  if (!tokens && !s.includes('?') && !/\$\d/.test(s) && !params?.length) return s;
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
    if (tokens) tokens.push(t === '"' ? '"' : t.toLowerCase());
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

const NO_ID_TABLES = new Set([
  'finance_operations', 'purchase_order_items', 'purchase_receipt_items', 'scheduler_runs',
  'products',          // khoa: sku
  'departments',       // khoa: code
  'resource_dept',     // khoa: (table_name, record_id)
  'schema_migrations', // khoa: version
  'login_throttles',   // khoa: (username, ip)
  'ai_task_deps',      // khoa: (task_id, depends_on) - khong co cot id
  'ai_agents',         // khoa: key - khong co cot id (ensureAgents insert that bai)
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

// Cac cot BIGINT "dinh danh nguoi" (created_by / requester / decided_by...).
// Quy uoc: created_by = ID (so), actor = USERNAME (text). Gia tri chuoi
// username khong duoc ghi vao cot so => chuan hoa ve null.
const NUMERIC_ID_COLUMNS = {
  approvals: ['requester', 'decided_by'],
  attendance: ['employee_id'],
  attendance_log: ['employee_id'],
  campaigns: [],
  contracts: ['created_by'],
  customers: ['owner_employee_id'],
  debts: ['created_by'],
  departments: ['head_employee_id'],
  employees: [],
  expenses: ['created_by'],
  it_incidents: ['assignee'],
  leads: ['owner_employee_id'],
  orders: ['employee_id', 'created_by'],
  purchase_orders: ['created_by'],
  qa_checks: ['checker'],
  quotes: ['created_by'],
  refresh_tokens: ['user_id'],
  resource_dept: ['owner_employee_id'],
  risks: ['owner'],
  sop_tasks: ['owner'],
  stock_moves: ['created_by'],
  tickets: ['assignee'],
  trainings: ['employee_id'],
};

function normalizeIdParam(table, column, value) {
  if (value === undefined || value === null) return null;
  const cols = NUMERIC_ID_COLUMNS[table];
  if (!cols || !cols.includes(column)) return value;
  if (typeof value === 'number') {
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw new AppError('VALIDATION', 'ID vượt giới hạn an toàn.', 400);
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const t = value.trim();
    if (!t) return null;
    if (/^\d+$/.test(t)) return asNumericId(t);
    return null;
  }
  return null;
}

function normalizeParamsForSql(sql, params) {
  if (!params || !params.length) return params;
  const s = String(sql).trim();
  const table = targetTable(s);
  if (!table || !NUMERIC_ID_COLUMNS[table]) return params;
  const cols = NUMERIC_ID_COLUMNS[table];
  if (!cols.length) return params;

  const out = params.slice();
  if (/^\s*update\b/i.test(s)) {
    const re = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*\?/g;
    let m;
    let idx = 0;
    while ((m = re.exec(s)) && idx < out.length) {
      const col = m[1].toLowerCase();
      if (cols.includes(col)) out[idx] = normalizeIdParam(table, col, out[idx]);
      idx++;
    }
    return out;
  }

  const colList = /^\s*insert\s+into\s+[\w"`]+\s*\(([^)]*)\)/i.exec(s);
  if (!colList) return out;
  const names = colList[1].split(',').map((x) => x.trim().replace(/["`]/g, '').toLowerCase());
  const valuesPart = s.slice(colList.index + colList[0].length);
  const tokens = [];
  const tokRe = /\?|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$\d+/g;
  let tm;
  while ((tm = tokRe.exec(valuesPart))) tokens.push(tm[0]);

  let colIdx = 0;
  let paramIdx = 0;
  for (const tok of tokens) {
    if (colIdx >= names.length) break;
    const col = names[colIdx];
    colIdx++;
    if (tok !== '?') continue;
    if (paramIdx >= out.length) break;
    if (cols.includes(col)) out[paramIdx] = normalizeIdParam(table, col, out[paramIdx]);
    paramIdx++;
  }
  return out;
}

/** Them `RETURNING id` de `run()` luon tra id ban ghi vua ghi (bang co cot id). */
function withReturning(sql) {
  const s = String(sql).trim();
  if (/\breturning\b/i.test(s)) return s;
  if (!/^\s*(insert|update|delete)\b/i.test(s)) return s;
  const t = targetTable(s);
  if (t && NO_ID_TABLES.has(t)) return s;
  return s.replace(/\s*$/, '') + ' RETURNING id';
}

/** Them `FOR UPDATE` cho SELECT trong transaction (row-level lock). */
function withForUpdate(sql) {
  const s = String(sql).trim();
  if (/\bfor\s+update\b/i.test(s)) return s;
  if (!/^\s*select\b/i.test(s)) return s;
  return s.replace(/\s*$/, '') + ' FOR UPDATE';
}

/** ID ban ghi vua tao — fail-fast, KHONG fallback ORDER BY id DESC. */
function insertedId(r, table, label = '') {
  const id = asNumericId(r?.lastInsertRowid);
  if (id == null) {
    throw new AppError('INTERNAL', `Khong lay duoc id ban ghi vua tao${label ? ' (' + label + ')' : ''}`, 500);
  }
  return id;
}

// ---------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------

async function query(sql, params = []) {
  const txConn = activeTransaction();
  if (txConn) return txConn.query(sql, params);
  const r = await getPool().query(qmarksToPg(sql, params), params);
  return r.rows;
}
async function get(sql, params = []) {
  const rows = await query(sql, params);
  return rows[0] || null;
}
async function all(sql, params = []) { return query(sql, params); }

async function run(sql, params = []) {
  const txConn = activeTransaction();
  if (txConn) return txConn.run(sql, params);
  const p = normalizeParamsForSql(sql, params);
  try {
    const r = await getPool().query(qmarksToPg(withReturning(sql), p), p);
    return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id };
  } catch (e) {
    // An autocommit write can finish after the response deadline.
    if (e.message === 'Query read timeout' || e.message === 'Connection terminated unexpectedly' ||
        ['ECONNRESET','EPIPE','08007','40003'].includes(e.code)) throw unknownCommit();
    throw e;
  }
}

/** Tra ve gia tri so hop le neu `v` la so nguyen duong, nguoc lai null. */
function asNumericId(v) {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 ? v : null;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    if (Number.isSafeInteger(n)) return n > 0 ? n : null;
    const digits = t.replace(/^0+/, '');
    return digits.length < 19 || (digits.length === 19 && digits <= '9223372036854775807') ? digits : null;
  }
  return null;
}

/** Tim 1 ban ghi theo `id` (so) HOAC `code` (chuoi) — chi so sanh id khi la so. */
async function findByIdOrCode(dbOrConn, table, value, opts = {}) {
  const cols = opts.cols || '*';
  const idCol = opts.idCol || 'id';
  const codeCol = opts.codeCol || 'code';
  if (table !== 'services' || idCol !== 'id' || codeCol !== 'code' ||
      (cols !== '*' && !cols.split(',').every(col => ['id','code','name','type','price','unit','description','is_published'].includes(col.trim()))))
    throw new AppError('VALIDATION', 'Trường tra cứu không hợp lệ.', 400);
  const numId = asNumericId(value);
  const raw = value == null ? null : String(value).trim();
  if (numId != null) {
    const byId = await dbOrConn.get(`SELECT ${cols} FROM ${table} WHERE ${idCol}=?`, [numId]);
    if (byId) return byId;
  }
  if (raw) return dbOrConn.get(`SELECT ${cols} FROM ${table} WHERE ${codeCol}=?`, [raw]);
  return null;
}

// ---------------------------------------------------------------------------
// Transaction
// ---------------------------------------------------------------------------
function activeTransaction() {
  const context = txStore.getStore();
  if (context && !context.active) throw new AppError('TX_CLOSED', 'Giao dịch đã đóng.', 409);
  return context || null;
}
let transactionRetries = 0;
let transactionFailures = 0;
let unknownCommits = 0;
function unknownCommit() {
  unknownCommits++;
  return new AppError('COMMIT_UNKNOWN', 'Chưa xác định kết quả. Kiểm tra lại bằng mã giao dịch cũ.', 503);
}
const mutationGuard = new (require('node:async_hooks').AsyncLocalStorage)();
async function tx(fn, opts = {}) {
  const parent = activeTransaction();
  if (parent) return parent.savepoint(fn);
  // Only a caller that can safely replay its whole callback may opt in.
  // A process-wide retry setting alone cannot authorize a replay.
  const retries = opts.retries ?? (opts.replaySafe === true ? Number(process.env.PG_TX_RETRIES ?? 2) : 0);
  const maxRetries = Number.isSafeInteger(retries) ? Math.min(5, Math.max(0, retries)) : 0;
  const budget = Number(opts.timeoutMs ?? process.env.PG_TX_TIMEOUT_MS);
  const deadline = Date.now() + (Number.isSafeInteger(budget) && budget > 0 ? budget : 60000);
  function checkDeadline() {
    if (opts.signal?.aborted || Date.now() >= deadline)
      throw new AppError('TX_TIMEOUT', 'Giao dịch đã hết thời gian.', 503);
  }
  for (let attempt = 0; ; attempt++) {
    checkDeadline();
    const client = await getPool().connect();
    const afterRelease = [];
    // mot client = mot lan BEGIN/COMMIT/ROLLBACK va CHI 1 lan release. Khong
    // goi release o nhanh catch/retry (finally ben duoi da lo phan bo).
    let released = false, committing = false, active = false, pending = 0, broken = false;
    const onError = () => { broken = true; };
    client.on?.('error', onError);
    const execute = async (sql, params) => {
      if (!active || released || committing) throw new AppError('TX_CLOSED', 'Giao dịch đã đóng.', 409);
      if (broken) throw new AppError('DB_UNAVAILABLE', 'Kết nối đã đóng.', 503);
      checkDeadline();
      pending++;
      try {
        return await client.query(sql, params);
      } catch (err) {
        if (err.message === 'Query read timeout') broken = true;
        throw err;
      } finally { pending--; }
    };
    const releaseOnce = (err) => {
      if (released) return;
      released = true;
      client.removeListener?.('error', onError);
      client.release(err || broken || undefined);
    };
    try {
      await client.query('BEGIN');
      let spSeq = 0;
      const conn = {
        // Denied security decisions must survive even a caller's outer rollback.
        afterRelease(callback) {
          if (!active || released) throw new AppError('TX_CLOSED', 'Giao dịch đã đóng.', 409);
          afterRelease.push(callback);
        },
        query: async (s, p = []) => (await execute(qmarksToPg(s, p), p)).rows,
        all: (s, p = []) => conn.query(s, p),
        get: async (s, p = []) => (await conn.query(s, p))[0] || null,
        run: async (s, p = []) => {
          const np = normalizeParamsForSql(s, p);
          const r = await execute(qmarksToPg(withReturning(s), np), np);
          return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id };
        },
        lock: async (s, p = []) => {
          const r = await execute(qmarksToPg(withForUpdate(s), p), p);
          return r.rows[0] || null;
        },
        /** Savepoint: 1 buoc loi khong lam abort ca transaction. */
        savepoint: async (inner) => {
          const sp = `sp_${Date.now().toString(36)}_${(spSeq++).toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`.replace(/[^a-zA-Z0-9_]/g, '_');
          await execute(`SAVEPOINT ${sp}`);
          try {
            const out = await inner(conn);
            await execute(`RELEASE SAVEPOINT ${sp}`);
            return out;
          } catch (e) {
            await execute(`ROLLBACK TO SAVEPOINT ${sp}`);
            await execute(`RELEASE SAVEPOINT ${sp}`);
            throw e;
          }
        },
        /** Insert idempotent: 1 cau lenh, khong "INSERT roi bat UNIQUE roi SELECT". */
        insertIdempotent: async (table, row, keyCol = 'idempotency_key') => {
          const cols = Object.keys(row || {});
          if (!['orders', 'payments', 'transactions'].includes(table) ||
              keyCol !== (table === 'transactions' ? 'bank_ref' : 'idempotency_key') ||
              !cols.every(name => /^[a-z_][a-z0-9_]*$/.test(name))) {
            throw new AppError('VALIDATION', 'Đích ghi giao dịch không hợp lệ.', 400);
          }
          if (!cols.length) throw new AppError('VALIDATION', 'insertIdempotent can row khong rong', 400);
          if (!cols.includes(keyCol)) throw new AppError('VALIDATION', `insertIdempotent thieu khoa ${keyCol}`, 400);
          const vals = cols.map((k) => row[k]);
          const ph = cols.map(() => '?').join(',');
          const returning = NO_ID_TABLES.has(String(table).toLowerCase()) ? '' : ' RETURNING id';
          const sql = qmarksToPg(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${ph}) ON CONFLICT(${keyCol}) DO NOTHING${returning}`);
          const np = normalizeParamsForSql(`INSERT INTO ${table}(${cols.join(',')}) VALUES(${ph})`, vals);
          const r = await execute(sql, np);
          if (r.rowCount === 1) {
            const id = asNumericId(r.rows[0]?.id);
            return { id, deduped: false, row: r.rows[0] || null };
          }
          const sel = await execute(`SELECT * FROM ${table} WHERE ${keyCol}=$1`, [row[keyCol]]);
          const found = sel.rows[0] || null;
          return { id: asNumericId(found?.id), deduped: true, row: found };
        },
      };
      // Ham module-level trong tx phai dung cung client (khong lay connection khac).
      active = conn.active = true;
      let out;
      try {
        const guard = mutationGuard.getStore();
        if (guard) await guard(conn);
        out = await txStore.run(conn, () => fn(conn));
      }
      finally { active = conn.active = false; }
      if (pending) throw new AppError('TX_PENDING', 'Giao dịch còn truy vấn chưa hoàn tất.', 500);
      if (broken) throw new AppError('DB_UNAVAILABLE', 'Kết nối đã đóng.', 503);
      checkDeadline();
      committing = true;
      const result = await client.query('COMMIT');
      committing = false;
      if (result.command === 'ROLLBACK') throw new AppError('TX_ABORTED', 'Giao dịch đã bị hủy.', 500);
      return out;
    } catch (e) {
      transactionFailures++;
      // A transport failure after COMMIT was sent is not evidence of rollback.
      const serverRejected = (e.severity === 'ERROR' && /^[0-9A-Z]{5}$/.test(e.code || '') &&
        !/^(08|57P|40003)/.test(e.code)) || ['40001', '40P01'].includes(e.code);
      if (committing && !serverRejected) {
        releaseOnce(e);
        throw unknownCommit();
      }
      // The socket may still be busy after pg's client-side read deadline.
      // Discard it instead of queueing a rollback behind an unresponsive query.
      if (pending || broken || e.message === 'Query read timeout') {
        releaseOnce(e);
        throw new AppError('DB_UNAVAILABLE', 'Dịch vụ dữ liệu tạm thời không khả dụng.', 503);
      }
      let rollbackError = null;
      try { await client.query('ROLLBACK'); } catch (rbErr) { rollbackError = rbErr; }
      const sqlState = String((e && e.code) || '');
      const retryable = (sqlState === '40P01' || sqlState === '40001') && !rollbackError && attempt < maxRetries;
      if (retryable && !opts.signal?.aborted && Date.now() + 10 * 2 ** attempt + 20 < deadline) {
        transactionRetries++;
        try { require('../common/logger').warn('pg tx retry', { attempt: attempt + 1, code: sqlState }); } catch (logErr) { void logErr; }
        releaseOnce();
        await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt + Math.random() * 20));
        continue;
      }
      // Client da o trang thai hong sau ROLLBACK that bai => tra ve pool kem error
      // de pg huy no. Khong retry tren connection hong.
      if (rollbackError) releaseOnce(rollbackError);
      throw rollbackError || e;
    } finally {
      releaseOnce();
      for (const callback of afterRelease) await callback();
    }
  }
}

module.exports = {
  mutationGuard,
  query, get, all, run, tx, norm, insertedId,
  nowVN, todayVN, businessDayVN, sinceVN, nowPlusMinutesISO, nowISO,
  toSqlDateTime, toUtcDateTime, isExpired,
  isUniqueViolation,
  findByIdOrCode, asNumericId,
  withReturning, targetTable, normalizeParamsForSql, normalizeIdParam,
  NUMERIC_ID_COLUMNS, NO_ID_TABLES,
  qmarksToPg,
  poolMetrics() {
    const pool = getPool();
    const max = pool.options.max;
    return { total:pool.totalCount, idle:pool.idleCount, waiting:pool.waitingCount, max,
      utilization:(pool.totalCount-pool.idleCount)/max, transactionRetries, transactionFailures, unknownCommits };
  },
  getPool, closePool,
};
