// restore-drill.cjs — Drill backup/restore THAT tren database doc lap.
//
// Chung minh backup KHONG chi "tao file" ma RESTORE duoc va du lieu con dung:
//   1. pg_dump database nguon ra file custom-format (thu muc rieng, 0700).
//   2. Tao database DRILL RIENG cho lan chay nay (ten duy nhat).
//   3. pg_restore --exit-on-error vao DB drill.
//   4. Kiem tra schema, migration version, so dong tung bang quan trong
//      (so voi DB nguon), FK, index, sequence.
//   5. Cleanup CHI database do chinh lan chay nay tao ra.
//
// AN TOAN (fail-safe): day la cong cu co quyen tao/drop database.
//   - Phai opt-in: RUN_RESTORE_DRILL=1
//   - Ten DB drill duy nhat, KHONG dung `DROP DATABASE IF EXISTS`
//   - Khong bao gio drop DB nguon hay DB ton tai truoc do
//   - Restore/verify that bai => exit code != 0 (khong bao gio PASS)
//
// Chay: RUN_RESTORE_DRILL=1 node scripts/restore-drill.cjs
// Can: pg_dump/pg_restore/psql tren PATH hoac PG_BIN tro toi thu muc bin.
'use strict';
require('dotenv').config();
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('pg');

// Thu muc bin PostgreSQL: PG_BIN, hoac tu PATH.
const BIN = process.env.PG_BIN || '';
const SOURCE_DB = process.env.PG_DB;
const TIMEOUT_MS = Number(process.env.PG_DRILL_TIMEOUT_MS || 900000);
if (!Number.isSafeInteger(TIMEOUT_MS) || TIMEOUT_MS <= 0 || TIMEOUT_MS > 2147483647) {
  throw new Error('Invalid PG_DRILL_TIMEOUT_MS');
}

const conn = (db) => ({
  connectionTimeoutMillis: Math.min(10000, TIMEOUT_MS), statement_timeout: TIMEOUT_MS,
  host: process.env.PG_HOST, port: Number(process.env.PG_PORT || 5432),
  user: process.env.PG_USER, password: process.env.PG_PASSWORD, database: db,
});

const verifier = database => ({
  ...conn(database), host:process.env.PG_VERIFY_HOST, port:Number(process.env.PG_VERIFY_PORT || 5432),
  user:'restore_admin', password:process.env.PG_VERIFY_PASSWORD,
});
const agentRole = process.env.PG_AGENT_USER || 'agent_ro';
const backendRole = process.env.PG_BACKEND_USER || 'backend_rw';
const identity = 'SELECT system_identifier::text AS id FROM pg_catalog.pg_control_system()';
async function prepareRoles(admin) {
  const roles = new Set([process.env.PG_SOURCE_OWNER, process.env.PG_USER, agentRole, backendRole]);
  await admin.query('BEGIN');
  await admin.query('SELECT pg_advisory_xact_lock(827364521)');
  for (const role of roles) {
    if (!role || !/^[a-z_][a-z0-9_]{0,62}$/.test(role) || role === 'restore_admin') throw Error('Invalid ACL role');
    const {rows} = await admin.query('SELECT rolcanlogin,rolsuper FROM pg_roles WHERE rolname=$1',[role]);
    if (!rows.length) await admin.query(`CREATE ROLE "${role}" NOLOGIN`);
    else if (rows[0].rolcanlogin || rows[0].rolsuper) throw Error('Unsafe verification role');
  }
  await admin.query('COMMIT');
}

function run(bin, args) {
  // execFileSync + mang tham so: khong qua shell => khong the bi injection.
  const exe = BIN ? path.join(BIN, process.platform === 'win32' ? bin + '.exe' : bin) : bin;
  return execFileSync(exe, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
    // Password chi truyen qua env cho client, khong nam trong command line (log).
    env: { ...process.env, PGPASSWORD: bin === 'pg_restore' ? process.env.PG_VERIFY_PASSWORD : process.env.PG_PASSWORD },
  });
}

/** Ten database hop le: chi [a-z0-9_], bat dau bang chu cai, <= 63 ky tu. */
function assertSafeIdentifier(name) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(String(name || ''))) {
    throw new Error(`TU CHOI: ten database khong hop le: ${JSON.stringify(name)} (chi [a-z0-9_], bat dau bang chu cai)`);
  }
  if (['postgres', 'template0', 'template1'].includes(name)) {
    throw new Error(`TU CHOI: ${name} la database he thong PostgreSQL`);
  }
}

/** Ten drill duy nhat cho lan chay nay: khong bao gio trung mot DB co san. */
function uniqueDrillName() {
  const base = process.env.PG_DRILL_DB_PREFIX || 'bizops_restore_drill';
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return `${base}_${stamp}_${crypto.randomBytes(3).toString('hex')}`;
}

const checks = [];
function check(name, value, okResult) {
  checks.push({ name, value, ok: !!okResult });
  return okResult;
}

(async () => {
  // ---------- A. Opt-in bat buoc ----------
  if (process.env.RUN_RESTORE_DRILL !== '1') {
    console.error('[drill] TU CHOI: can RUN_RESTORE_DRILL=1 (thao tac tao/drop database)');
    process.exit(2);
  }
  if (!SOURCE_DB || !process.env.PG_HOST || !process.env.PG_USER) {
    console.error('[drill] TU CHOI: thieu PG_HOST/PG_USER/PG_DB');
    process.exit(2);
  }
  if (!process.env.PG_VERIFY_HOST || process.env.PG_VERIFY_HOST === process.env.PG_HOST ||
      !process.env.PG_VERIFY_PASSWORD || process.env.PG_VERIFY_PASSWORD === process.env.PG_PASSWORD ||
      !process.env.PG_SOURCE_OWNER) throw Error('Separate verification endpoint and source owner required');
  assertSafeIdentifier(SOURCE_DB);

  const DRILL_DB = uniqueDrillName();
  try { assertSafeIdentifier(DRILL_DB); } catch (e) { console.error(`[drill] ${e.message}`); process.exit(2); }
  if (DRILL_DB === SOURCE_DB) { console.error('[drill] TU CHOI: trung database nguon'); process.exit(2); }

  // Dump nam trong thu muc tam rieng, quyen han che (khong public).
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bizops-drill-'));
  const DUMP = path.join(workDir, 'backup.dump');
  try { fs.chmodSync(workDir, 0o700); } catch { /* windows: bo qua */ }

  // Chi drop database do CHINH lan chay nay tao ra.
  let ownedOid = null;
  const src = new Client(conn(SOURCE_DB));
  let exitCode = 1;

  let sourceId, targetId;
  const adminConn = async () => {
    const c = new Client(verifier('postgres'));
    try {
      await c.connect();
      const id = (await c.query(identity)).rows[0]?.id;
      if (!sourceId || !id || id === sourceId || (targetId && id !== targetId)) throw Error('Unsafe verification cluster');
      targetId = id;
      return c;
    } catch (err) { await c.end(); throw err; }
  };

  try {
    console.log(`[drill] source=${SOURCE_DB} drill=${DRILL_DB}`);

    // ---------- B. Kiem tra DB drill chua ton tai (khong dung IF EXISTS) ----------
    await src.connect();
    sourceId = (await src.query(identity)).rows[0]?.id;
    let admin = await adminConn();
    try {
      const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [DRILL_DB]);
      if (exists.rowCount) throw new Error('Drill database already exists');
    } finally { await admin.end(); }

    // ---------- C. Backup ----------
    // Compare counts against the exact MVCC snapshot read by pg_dump.
    await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = (await src.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    const t0 = Date.now();
    run('pg_dump', ['-h', process.env.PG_HOST, '-p', String(process.env.PG_PORT || 5432),
      '-U', process.env.PG_USER, '-d', SOURCE_DB, '--snapshot', snapshot, '-F', 'c', '--no-owner', '-f', DUMP]);
    if (!fs.existsSync(DUMP)) throw new Error('pg_dump khong tao file backup');
    const size = fs.statSync(DUMP).size;
    if (size < 1024) throw new Error(`file backup qua nho (${size} bytes) — nghi hong`);
    check('backup file > 1KB', `${(size / 1048576).toFixed(1)} MB`, true);
    console.log(`[drill] BACKUP OK ${(size / 1048576).toFixed(1)} MB trong ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    // Khong duoc chua secret ro rang trong dump.
    const markers = ['PG_PASSWORD', 'JWT_SECRET', '-----BEGIN'];
    const overlap = Math.max(...markers.map(k => k.length)) - 1;
    const found = new Set();
    let tail = Buffer.alloc(0);
    for await (const chunk of fs.createReadStream(DUMP)) {
      const bytes = Buffer.concat([tail, chunk]);
      for (const marker of markers) if (bytes.includes(marker)) found.add(marker);
      tail = bytes.subarray(-overlap);
    }
    const leaks = [...found];
    check('dump khong chua secret ro rang', leaks.join(',') || 'khong', leaks.length === 0);

    // ---------- D. Tao database drill ----------
    admin = await adminConn();
    try {
      await prepareRoles(admin);
      await admin.query(`CREATE DATABASE ${DRILL_DB} TEMPLATE template0 ALLOW_CONNECTIONS false`);
      ownedOid = (await admin.query('SELECT oid FROM pg_database WHERE datname=$1 AND NOT datallowconn AND pg_get_userbyid(datdba)=current_user', [DRILL_DB])).rows[0]?.oid;
      if (!ownedOid) throw new Error('Cannot verify drill ownership');
      await admin.query(`REVOKE ALL ON DATABASE ${DRILL_DB} FROM PUBLIC`);
      await admin.query(`ALTER DATABASE ${DRILL_DB} ALLOW_CONNECTIONS true`);
    } finally { await admin.end(); }
    console.log(`[drill] da tao ${DRILL_DB}`);

    // ---------- E. Restore (bat buoc thanh cong truoc khi verify) ----------
    const t1 = Date.now();
    let restoreFailed = null;
    try {
      // --exit-on-error: KHONG duoc tiep tuc nhu the restore da thanh cong.
      run('pg_restore', ['-h', process.env.PG_VERIFY_HOST, '-p', String(process.env.PG_VERIFY_PORT || 5432),
        '-U', 'restore_admin', '-d', DRILL_DB, '--no-owner', '--exit-on-error', '--single-transaction', DUMP]);
    } catch (e) {
      restoreFailed = 'pg_restore exit ' + (e.status ?? 'unknown');
    }
    if (restoreFailed) {
      // Restore loi => FAIL. Khong chay verification "cho co" roi bao PASS.
      console.error(`[drill] RESTORE FAIL: ${restoreFailed}`);
      throw new Error('restore that bai');
    }
    console.log(`[drill] RESTORE OK trong ${((Date.now() - t1) / 1000).toFixed(1)}s`);

    // ---------- F. Verification ----------
    const dst = new Client(verifier(DRILL_DB));
    try {
      await dst.connect();
      const one = async (c, sql, p) => (await c.query(sql, p)).rows[0];
      const tables = await one(dst, "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public'");
      check('schema: so bang', tables.n, tables.n >= 10);
      const srcTables = await one(src, "SELECT COUNT(*)::int n FROM information_schema.tables WHERE table_schema='public'");
      check('schema: du bang so voi nguon', `${tables.n}/${srcTables.n}`, tables.n === srcTables.n);

      const mig = await one(dst, 'SELECT COUNT(*)::int n FROM schema_migrations');
      const srcMig = await one(src, 'SELECT COUNT(*)::int n FROM schema_migrations');
      check('migration version', `${mig.n}/${srcMig.n}`, mig.n === srcMig.n && mig.n > 0);
      // Preserve object ACLs, including restrictions on SECURITY DEFINER functions.
      const grants = `SELECT relname, CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
        a.privilege_type, a.is_grantable FROM pg_class t CROSS JOIN LATERAL aclexplode(t.relacl) a
        WHERE t.relnamespace='public'::regnamespace AND a.grantee<>t.relowner AND t.relkind IN ('r','v','S','p')
        ORDER BY 1,2,3,4`;
      const sourceGrants = (await src.query(grants)).rows;
      const restoredGrants = (await dst.query(grants)).rows;
      check('table grants', restoredGrants.length, JSON.stringify(sourceGrants) === JSON.stringify(restoredGrants));
      const functions = `SELECT proname,has_function_privilege('public',oid,'EXECUTE') AS exposed
        FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
        ('agent_budget_reserve','agent_budget_release','agent_budget_settle') ORDER BY 1`;
      const restoredFunctions = (await dst.query(functions)).rows;
      check('restricted budget functions', restoredFunctions.length,
        restoredFunctions.length === 3 && restoredFunctions.every(f => !f.exposed));
      const ledger = 'SELECT version,checksum FROM schema_migrations ORDER BY version';
      check('migration checksums', mig.n, JSON.stringify((await src.query(ledger)).rows) === JSON.stringify((await dst.query(ledger)).rows));
      const invariants = fs.readFileSync(path.join(__dirname, '../docs/contract/invariants.sql'), 'utf8');
      const results = [await dst.query(invariants)].flat();
      const violations = results.reduce((n, result) => n + result.rows.length, 0);
      check('business invariants', violations, results.length > 0 && results.every(r => r.command === 'SELECT') && violations === 0);
      // Both readers use the same logical snapshot exported for pg_dump.
      for (const [name, sql] of [
        ['orders by state','SELECT payment_status,fulfillment_status,count(*)::text AS n,SUM(amount)::text AS total FROM orders GROUP BY 1,2 ORDER BY 1,2'],
        ...['approvals','ai_tasks','ai_events'].map(table => [table + ' by state',
          `SELECT status,count(*)::text AS n, SUM(id)::text AS ids FROM ${table} GROUP BY status ORDER BY status`]),
        ['payment totals','SELECT method,SUM(amount)::text AS total FROM payments GROUP BY method ORDER BY method'],
        ['refund settlement totals','SELECT evidence_type,verified,COUNT(*)::text AS n,SUM(amount)::text AS total FROM refund_settlement_evidence GROUP BY 1,2 ORDER BY 1,2'],
        ['debt totals','SELECT type,SUM(amount)::text AS billed,SUM(paid)::text AS paid FROM debts GROUP BY type ORDER BY type'],
        ['purchase quantities','SELECT purchase_order_id,sku,qty::text,received_qty::text FROM purchase_order_quantities ORDER BY purchase_order_id,sku'],
        ['finance replay records','SELECT operation,COUNT(*)::text AS n FROM finance_operations GROUP BY operation ORDER BY operation'],
        ['embedding spaces','SELECT embedding_space,COUNT(*)::text AS n FROM kb_chunks GROUP BY embedding_space ORDER BY embedding_space'],
        ['stock balances','SELECT product_sku,SUM(qty)::text AS qty FROM stock_moves GROUP BY product_sku ORDER BY product_sku'],
      ]) {
        const before = await src.query(sql);
        const after = await dst.query(sql);
        check(name, after.rowCount, JSON.stringify(before.rows) === JSON.stringify(after.rows));
      }

      // So dong tung bang quan trong: phai bang nguon (cung thoi diem doc).
      for (const t of ['users', 'employees', 'orders', 'approvals', 'stock_moves', 'payments',
        'notification_outbox', 'notification_outbox_archive',
        'purchase_orders', 'purchase_order_items', 'purchase_receipts', 'purchase_receipt_items',
        'debts', 'notifications', 'ai_tasks', 'ai_events', 'audit_log', 'resource_dept', 'products', 'customers']) {
        const a = await one(src, `SELECT COUNT(*)::int n FROM ${t}`);
        const b = await one(dst, `SELECT COUNT(*)::int n FROM ${t}`);
        check(`rows ${t}`, `${b.n}/${a.n}`, b.n === a.n);
      }

      // FK integrity that su: khong co con tro mo sau restore.
      const orphanOrders = await one(dst, `SELECT COUNT(*)::int n FROM orders o WHERE o.customer_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM customers c WHERE c.id=o.customer_id)`);
      check('FK orders.customer_id', orphanOrders.n, orphanOrders.n === 0);
      const orphanOutbox = await one(dst, `SELECT COUNT(*)::int n FROM notification_outbox x
        WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.id=x.notification_id)`);
      check('FK outbox.notification_id', orphanOutbox.n, orphanOutbox.n === 0);
      // Constraints + index duoc restore.
      const ngCons = await one(dst, 'SELECT COUNT(*)::int n FROM pg_constraint WHERE connamespace=\'public\'::regnamespace');
      const srcCons = await one(src, 'SELECT COUNT(*)::int n FROM pg_constraint WHERE connamespace=\'public\'::regnamespace');
      check('constraints', `${ngCons.n}/${srcCons.n}`, ngCons.n === srcCons.n);
      const ngIdx = await one(dst, "SELECT COUNT(*)::int n FROM pg_indexes WHERE schemaname='public'");
      const srcIdx = await one(src, "SELECT COUNT(*)::int n FROM pg_indexes WHERE schemaname='public'");
      check('indexes', `${ngIdx.n}/${srcIdx.n}`, ngIdx.n === srcIdx.n);
      // Sequences: nextval phai chay duoc (khong trung id sau khi restore).
      const seqs = (await dst.query("SELECT sequencename FROM pg_sequences WHERE schemaname='public' LIMIT 5")).rows;
      let seqOk = seqs.length > 0;
      for (const s of seqs) {
        try { await dst.query("SELECT nextval(format('public.%I', $1::text)::regclass)", [s.sequencename]); } catch { seqOk = false; }
      }
      check('sequences nextval duoc', seqs.length, seqOk);
      // Truy van nghiep vu doc that.
      const biz = await one(dst, `SELECT COUNT(*)::int n FROM orders WHERE status IS NOT NULL`);
      check('truy van nghiep vu orders', biz.n, biz.n > 0);
      {
        const agent = new Client(verifier(DRILL_DB));
        try {
          await agent.connect();
          await agent.query(`SET ROLE "${agentRole}"`);
          await agent.query('SELECT id FROM customers_public_view LIMIT 0');
          const rights = await one(agent, `SELECT NOT has_any_column_privilege('customers','SELECT')
            AND NOT has_any_column_privilege('debts','SELECT')
            AND has_function_privilege('agent_budget_release(date,text,text)','EXECUTE') AS ok`);
          check('restricted agent access', rights.ok, rights.ok);
        } finally { await agent.end(); }
      }
      // Backend runtime role doc duoc sau restore (khong chi admin).
      {
        const rw = new Client(verifier(DRILL_DB));
        try {
          await rw.connect();
          await rw.query(`SET ROLE "${backendRole}"`);
          const r = (await rw.query('SELECT COUNT(*)::int n FROM users')).rows[0];
          check('runtime role backend_rw doc duoc', r.n, r.n > 0);
        } finally { await rw.end().catch(() => {}); }
      }
    } finally {
      await dst.end();
    }
    // Toi day moi co bang chung restore + verify thanh cong.
    exitCode = 0;
  } catch (e) {
    console.error('[drill] FAIL:', e.code || e.status || 'verification error');
    exitCode = 1;
  } finally {
    await src.end().catch(() => { exitCode = 1; });
    // ---------- G. Cleanup: CHI database do lan chay nay tao ----------
    if (ownedOid) {
      try {
        const admin = await adminConn();
        try {
          const owned = await admin.query('SELECT 1 FROM pg_database WHERE datname=$1 AND oid=$2 AND pg_get_userbyid(datdba)=current_user', [DRILL_DB, ownedOid]);
          if (owned.rowCount) {
            await admin.query(`DROP DATABASE ${DRILL_DB}`);
            console.log(`[drill] da drop ${DRILL_DB}`);
          } else {
            console.error('[drill] CLEANUP FAIL: database ownership changed');
            exitCode = 1;
          }
        } finally { await admin.end(); }
      } catch (e) {
        // Khong giau: cleanup that bai la thong tin rieng admin phai xu ly.
        console.error(`[drill] CLEANUP FAIL: khong drop duoc ${DRILL_DB} (${e.message}) — can xu ly thu cong`);
        if (exitCode === 0) exitCode = 1;
      }
    }
    for (const clean of [() => fs.unlinkSync(DUMP), () => fs.rmdirSync(workDir)]) {
      try { clean(); } catch (e) {
        if (e.code !== 'ENOENT') {
          console.error('[drill] cleanup failed', e.code);
          exitCode = 1;
        }
      }
    }

    // ---------- H. Ket luan ----------
    const failed = checks.filter((c) => !c.ok);
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name} = ${c.value}`);
    if (exitCode === 0 && failed.length === 0 && checks.length) {
      console.log('[drill] DRILL PASS');
      exitCode = 0;
    } else {
      console.log(`[drill] DRILL FAIL (${failed.length} kiem tra khong dat)`);
      exitCode = 1;
    }
    process.exit(exitCode);
  }
})();
