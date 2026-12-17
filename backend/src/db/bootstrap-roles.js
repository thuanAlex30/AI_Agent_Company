// bootstrap-roles.js — BOOTSTRAP PostgreSQL least privilege (backend_rw / agent_ro).
//
// VAN DE: `src/db/roles.sql` da dinh nghia quyen least-privilege, nhung truoc day
// KHONG co gi chay no. Docker Compose chay backend bang role bootstrap toan quyen
// (PG_USER), agent dung `agent_ro` nhung role nay chua chac ton tai => hoac agent
// khong ket noi duoc, hoac (neu ai do cap quyen rong cho chay) agent thanh role
// toan quyen. Quyen that trong deployment khong duoc chung minh.
//
// CACH LAM: script nay la buoc release DUY NHAT, idempotent:
//   1. Ket noi bang role bootstrap/admin (PG_USER) de tao role (can CREATEROLE).
//   2. Chay `roles.sql` (NGUON SU THAT duy nhat cua quyen) voi tham so thay cho
//      cac bien psql `:'agent_pw'`, `:"db"` => khong chep lai danh sach quyen.
//   3. Xac minh QUYEN THAT bang each ket noi DUOI CHINH role do va thu truy van
//      (khong tin information_schema mot minh).
//
// Su dung:
//   node src/db/bootstrap-roles.js            # ap dung (sau khi migrate)
//   node src/db/bootstrap-roles.js --check    # chi xac minh, khong thay doi
//   node src/db/bootstrap-roles.js --dry-run  # in cac lenh se chay
//
// Bien moi truong:
//   PG_HOST/PG_PORT/PG_USER/PG_PASSWORD/PG_DB   role bootstrap (admin)
//   PG_AGENT_PASSWORD                          mat khau agent_ro (bat buoc)
//   PG_BACKEND_PASSWORD                        mat khau backend_rw (bat buoc)
//   PG_AGENT_USER / PG_BACKEND_USER             ten role (mac dinh agent_ro/backend_rw)
//
// KHONG log mat khau. Thieu bien => fail-fast (khong chay voi mac dinh yeu).
'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { splitStatements } = require('./migrate');

const AGENT_ROLE = process.env.PG_AGENT_USER || 'agent_ro';
const BACKEND_ROLE = process.env.PG_BACKEND_USER || 'backend_rw';
const ROLES_SQL = path.join(__dirname, 'roles.sql');

const args = process.argv.slice(2);
const CHECK_ONLY = args.includes('--check');
const DRY_RUN = args.includes('--dry-run');

/** Cau hinh ket noi (khong log mat khau). */
function connConfig(user, password) {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    if (user) u.username = user;
    if (password) u.password = password;
    return { connectionString: u.toString() };
  }
  return {
    host: process.env.PG_HOST || 'localhost',
    port: Number(process.env.PG_PORT || 5432),
    user,
    password,
    database: process.env.PG_DB || 'bizops',
  };
}

/** Thay bien psql (:'x' / :"x") bang literal PostgreSQL an toan. */
function renderRolesSql(sql, { dbName, agentPw, backendPw }) {
  const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  const ident = (v) => '"' + String(v).replace(/"/g, '""') + '"';
  const lines = String(sql).split(/\r?\n/);
  const out = [];
  // roles.sql dung khoi psql `\if :{?db} \set db ... \else ... \endif` de tu lay
  // ten DB. O day db LUON duoc truyen vao, nen giu nhanh `\else` va bo nhanh `\if`.
  let inIf = false;
  let inElse = false;
  for (const line of lines) {
    const t = line.trim();
    if (/^\\if\b/.test(t)) { inIf = true; inElse = false; continue; }
    if (/^\\else\b/.test(t)) { inElse = true; continue; }
    if (/^\\endif\b/.test(t)) { inIf = false; inElse = false; continue; }
    if (/^\\set\b/.test(t) || /^\\connect\b/.test(t)) continue;
    if (inIf && !inElse) continue; // nhanh "chua biet db": khong dung
    out.push(line);
  }
  return out.join('\n')
    .replace(/:'agent_pw'/g, lit(agentPw))
    .replace(/:'backend_pw'/g, lit(backendPw))
    .replace(/:"db"/g, ident(dbName));
}

/** Chay roles.sql tren connection admin. */
async function applyRoles(client, opts) {
  const raw = fs.readFileSync(ROLES_SQL, 'utf8');
  const sql = renderRolesSql(raw, opts);
  const stmts = splitStatements(sql);
  for (const stmt of stmts) {
    const label = stmt.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (DRY_RUN) { console.log('[dry-run]', label); continue; }
    try {
      await client.query(stmt);
    } catch (e) {
      throw new Error(`[bootstrap] FAIL: ${label}\n  -> ${e.message}`);
    }
  }
  return stmts.length;
}

/**
 * Xac minh QUYEN THAT bang cach ket noi duoi chinh role va thu truy van.
 * Khong tin information_schema: thu that moi biet that.
 */
async function verify(admin, { agentPw, backendPw }) {
  const dbName = admin.database;
  const results = [];
  const push = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

  // --- Kiem tra bang catalog: agent KHONG doc duoc bang nhay cam ---
  const sensitive = ['users', 'refresh_tokens', 'user_activation_tokens', 'login_throttles',
    'employees', 'attendance', 'debts', 'payments', 'transactions', 'expenses', 'budgets',
    'notification_outbox', 'import_batches', 'provisioning_batches', 'pay_webhook_logs'];
  for (const t of sensitive) {
    const { rows } = await admin.query('SELECT has_table_privilege($1,$2,$3) AS p', [AGENT_ROLE, t, 'SELECT']);
    push(`catalog: ${AGENT_ROLE} KHONG duoc SELECT ${t}`, rows[0].p === false, `has_table_privilege=${rows[0].p}`);
  }
  // --- backend phai thao tac duoc nghiep vu ---
  for (const t of ['orders', 'payments', 'users']) {
    const { rows } = await admin.query('SELECT has_table_privilege($1,$2,$3) AS p', [BACKEND_ROLE, t, 'INSERT,UPDATE,DELETE']);
    push(`catalog: ${BACKEND_ROLE} co DML tren ${t}`, rows[0].p === true, `has_table_privilege=${rows[0].p}`);
  }
  // --- Khong role nao duoc la superuser / tao role ---
  const { rows: roleRows } = await admin.query(
    'SELECT rolname, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = ANY($1)',
    [[AGENT_ROLE, BACKEND_ROLE]]
  );
  for (const r of roleRows) {
    push(`catalog: ${r.rolname} khong superuser/createrole/createdb`,
      !r.rolsuper && !r.rolcreaterole && !r.rolcreatedb, JSON.stringify(r));
  }

  // --- Thu that: ket noi duoi tung role ---
  const probe = async (label, user, password, sql, expectOk) => {
    const c = new Client({ ...connConfig(user, password) });
    try {
      await c.connect();
      try {
        await c.query(sql);
        push(label, expectOk === true, 'truy van THANH CONG');
      } catch (e) {
        const denied = /permission denied|insufficient_privilege/i.test(String(e.message));
        push(label, expectOk === false && denied, `bi tu choi (${e.code || e.message})`);
      }
    } catch (e) {
      push(label, false, `khong ket noi duoc: ${e.message}`);
    } finally {
      await c.end().catch(() => {});
    }
  };

  await probe(`live: ${AGENT_ROLE} doc orders`, AGENT_ROLE, agentPw, 'SELECT id FROM orders LIMIT 1', true);
  await probe(`live: ${AGENT_ROLE} KHONG doc users (password_hash)`, AGENT_ROLE, agentPw, 'SELECT password_hash FROM users LIMIT 1', false);
  await probe(`live: ${AGENT_ROLE} KHONG sua orders`, AGENT_ROLE, agentPw, "UPDATE orders SET fulfillment_status=fulfillment_status WHERE id=(SELECT id FROM orders LIMIT 1)", false);
  await probe(`live: ${AGENT_ROLE} KHONG xoa audit_log`, AGENT_ROLE, agentPw, 'DELETE FROM audit_log WHERE id < 0', false);
  await probe(`live: ${BACKEND_ROLE} doc users`, BACKEND_ROLE, backendPw, 'SELECT id FROM users LIMIT 1', true);

  return { db: dbName, results };
}

async function main() {
  const agentPw = process.env.PG_AGENT_PASSWORD;
  const backendPw = process.env.PG_BACKEND_PASSWORD;
  if (!CHECK_ONLY && !DRY_RUN && (!agentPw || !backendPw)) {
    throw new Error('[bootstrap] thieu PG_AGENT_PASSWORD / PG_BACKEND_PASSWORD (khong dung mat khau mac dinh)');
  }
  if (agentPw && agentPw === backendPw) {
    throw new Error('[bootstrap] PG_AGENT_PASSWORD phai KHAC PG_BACKEND_PASSWORD (khong dung chung role quyen)');
  }

  const admin = new Client(connConfig(process.env.PG_USER || 'postgres', process.env.PG_PASSWORD));
  await admin.connect();
  try {
    const dbName = admin.database;
    if (!CHECK_ONLY) {
      const n = await applyRoles(admin, { dbName, agentPw, backendPw });
      console.log(`[bootstrap] roles.sql: ${n} statement ${DRY_RUN ? '(dry-run)' : 'da ap dung'}`);
    }
    if (!DRY_RUN) {
      const { results } = await verify(admin, { agentPw: agentPw || '', backendPw: backendPw || '' });
      const failed = results.filter((r) => !r.ok);
      for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.detail})`);
      if (failed.length) throw new Error(`[bootstrap] ${failed.length} kiem tra quyen THAT BAI`);
      console.log(`[bootstrap] OK: ${results.length} kiem tra quyen deu dat`);
    }
  } finally {
    await admin.end().catch(() => {});
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { renderRolesSql, applyRoles, verify, AGENT_ROLE, BACKEND_ROLE };
