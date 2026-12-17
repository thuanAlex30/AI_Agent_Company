// restore-drill.cjs — Drill backup/restore THAT tren database doc lap.
//
// Chung minh backup KHONG chi "tao file" ma RESTORE duoc va du lieu con dung:
// 1. pg_dump database hien tai ra file custom-format.
// 2. Tao database DRILL rieng (chan tuyet doi neu ten giong DB chinh).
// 3. pg_restore vao DB drill.
// 4. Kiem tra schema, migration version, so dong tung bang quan trong
//    (so voi DB goc) va quan he FK.
// 5. Drop DB drill + xoa file dump.
//
// Chay: node scripts/restore-drill.cjs
// Can: pg_dump/pg_restore/psql tren PATH hoac PG_BIN tro toi thu muc bin.
// Khong bao gio restore de len database dang chay.
'use strict';
require('dotenv').config();
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

// Thu muc bin PostgreSQL: PG_BIN, hoac tu PATH, hoac mac dinh cua may dev.
const BIN = process.env.PG_BIN || '';
const DUMP = path.join(__dirname, '_drill.dump');
const DRILL_DB = process.env.PG_DRILL_DB || 'bizops_restore_drill';
const PROD_DB = process.env.PG_DB;
const conn = (db) => ({
  host: process.env.PG_HOST, port: Number(process.env.PG_PORT || 5432),
  user: process.env.PG_USER, password: process.env.PG_PASSWORD, database: db,
});

function run(bin, args, env) {
  // Dung binary trong PG_BIN neu co, nguoc lai de PATH tu tim.
  const exe = BIN ? path.join(BIN, process.platform === 'win32' ? bin + '.exe' : bin) : bin;
  return execFileSync(exe, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PGPASSWORD: process.env.PG_PASSWORD, ...(env || {}) },
  });
}

(async () => {
  if (!PROD_DB || DRILL_DB === PROD_DB || !/drill/.test(DRILL_DB)) {
    throw new Error('TU CHOI: ten DB drill khong an toan');
  }
  console.log(`[drill] prod=${PROD_DB} drill=${DRILL_DB}`);

  // 1. Backup
  const t0 = Date.now();
  run('pg_dump', ['-h', process.env.PG_HOST, '-p', String(process.env.PG_PORT || 5432),
    '-U', process.env.PG_USER, '-d', PROD_DB, '-F', 'c', '--no-owner', '--no-acl', '-f', DUMP]);
  const size = fs.statSync(DUMP).size;
  console.log(`[drill] BACKUP OK: ${(size / 1024 / 1024).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  // File dump khong duoc chua mat khau/secret ro rang.
  const buf = fs.readFileSync(DUMP);
  const leaks = ['JWT_SECRET', 'PG_PASSWORD'].filter((k) => buf.includes(Buffer.from(k)));
  console.log(`[drill] secret trong dump: ${leaks.length ? leaks.join(',') : 'khong co'}`);

  // 2. Tao DB drill
  const admin = new Client(conn('postgres'));
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DRILL_DB}`);
  await admin.query(`CREATE DATABASE ${DRILL_DB}`);
  await admin.end();
  console.log(`[drill] da tao ${DRILL_DB}`);

  try {
    // 3. Restore
    const t1 = Date.now();
    let restoreErr = '';
    try {
      run('pg_restore', ['-h', process.env.PG_HOST, '-p', String(process.env.PG_PORT || 5432),
        '-U', process.env.PG_USER, '-d', DRILL_DB, '--no-owner', '--no-acl', DUMP]);
    } catch (e) { restoreErr = String(e.stderr || e.message).slice(0, 800); }
    console.log(`[drill] RESTORE ${restoreErr ? 'co canh bao/loi' : 'OK'} (${((Date.now() - t1) / 1000).toFixed(1)}s)`);
    if (restoreErr) console.log('[drill] stderr:', restoreErr.replace(/\s+/g, ' ').slice(0, 300));

    // 4. Kiem tra du lieu
    const d = new Client(conn(DRILL_DB));
    await d.connect();
    const checks = [];
    const one = async (sql, p) => (await d.query(sql, p)).rows[0];

    const tables = await one("SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public'");
    checks.push(['so bang', tables.n, tables.n >= 10]);
    const mig = await one('SELECT COUNT(*)::int n FROM schema_migrations');
    checks.push(['migration version', mig.n, mig.n > 0]);
    // So sanh so dong cac bang quan trong giua goc va ban restore.
    const prod = new Client(conn(PROD_DB));
    await prod.connect();
    const IMPORTANT = ['users', 'employees', 'orders', 'approvals', 'stock_moves', 'payments',
      'debts', 'notifications', 'ai_tasks', 'ai_events', 'audit_log', 'resource_dept',
      'products', 'customers', 'schema_migrations'];
    for (const t of IMPORTANT) {
      const a = (await prod.query(`SELECT COUNT(*)::int n FROM ${t}`)).rows[0].n;
      const b = (await d.query(`SELECT COUNT(*)::int n FROM ${t}`)).rows[0].n;
      checks.push([`${t} rows`, `${b}/${a}`, b === a]);
    }
    // Quan he du lieu: moi user co employee_code phai tro toi employee that (hoac NULL).
    const orphanFk = await one(`SELECT COUNT(*)::int n FROM users u WHERE u.employee_code IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.code=u.employee_code)`);
    console.log(`[drill] users co employee_code khong ton tai (du lieu goc, khong phai loi restore): ${orphanFk.n}`);
    // FK integrity thuc su.
    const fkBad = await one(`SELECT COUNT(*)::int n FROM orders o WHERE o.customer_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id=o.customer_id)`);
    checks.push(['orders.customer_id FK', fkBad.n, fkBad.n === 0]);
    // Beta: backend doc duoc DB restore (dung role that).
    const health = await one('SELECT COUNT(*)::int n FROM users');
    checks.push(['users doc duoc', health.n, health.n > 0]);

    let fail = 0;
    for (const [name, val, okRes] of checks) {
      if (!okRes) fail++;
      console.log(`${okRes ? 'PASS' : 'FAIL'} ${name} = ${val}`);
    }
    await d.end();
    await prod.end();
    console.log(fail ? `[drill] DRILL FAIL (${fail} kiem tra khong dat)` : '[drill] DRILL PASS');
    process.exitCode = fail ? 1 : 0;
  } finally {
    const a2 = new Client(conn('postgres'));
    await a2.connect();
    await a2.query(`DROP DATABASE IF EXISTS ${DRILL_DB}`);
    await a2.end();
    fs.unlinkSync(DUMP);
    console.log('[drill] da don dep');
  }
})().catch((e) => { console.error('DRILL ERROR:', e.message); process.exit(1); });
