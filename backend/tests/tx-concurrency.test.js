// tx-concurrency.test.js — TX-01 + DB-04 + P1-01
//   TX-01: SQLite transaction tren connection dung chung khong duoc de
//           request khac chen vao giua BEGIN/COMMIT (cross-request contamination).
//   DB-04: run() phai tra ID dung cua record vua ghi (khong fallback "last row").
//   P1-01: caller phai nhan dung ID cua record minh tao khi insert song song.
//
// BUG (PG-DB-05): test nay TAO probe table bang `better-sqlite3` TRUC TIEP.
// Tren PostgreSQL:
//   - `new Database(DB_PATH)` tao mo file SQLite rong (khong phai DB PG)
//   - `CREATE TABLE` chay tren file rieng -> bang probe khong ton tai trong PG
//   - `db.run('INSERT INTO tx_probe_xxx')` -> PG nem "relation does not exist"
// => 4 test (tx01 x2, db04 x2) FAIL tren job `backend-postgres`.
// FIX: tao/drop probe table qua ADAPTER (db.run) => cung dialect voi DB dang test.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');

const ID_DDL = 'BIGSERIAL PRIMARY KEY';

test('scope is applied before CTE, FILTER, OR, nested reads and union, preserving binds', async () => {
  const { scopedList } = require('../src/common/scope');
  const sql = `WITH picked AS (SELECT ?::int AS marker, o.* FROM orders o WHERE o.id>? OR TRUE)
    SELECT COUNT(*) FILTER (WHERE marker=?) AS n FROM picked
    UNION ALL SELECT COUNT(*) FROM (SELECT id FROM orders) x`;
  const mgr = { role:'manager',dept_code:'sales' };
  const expected = await db.get("SELECT COUNT(*) AS n FROM orders o JOIN resource_dept r ON r.table_name='orders' AND r.record_id=o.id WHERE r.dept_code=ANY(?::text[])", [['sales','marketing','cskh']]);
  assert.deepEqual(await scopedList(null,mgr,'orders',sql,[7,0,7]),[expected,expected]);
  assert.deepEqual(await scopedList(null,{role:'leader'},'orders',sql,[7,0,7]),[]);
  await assert.rejects(scopedList(null,mgr,'orders','SELECT * FROM orders UNION ALL SELECT * FROM public.orders'),{code:'FORBIDDEN'});
});

test('V27 scopes joined and nested resources independently and rejects unknown sources', async () => {
  const { scopedList } = require('../src/common/scope');
  const user = { role:'manager', dept_code:'sales' };
  const query = `SELECT COUNT(*) AS n, (SELECT COUNT(*) FROM debts) AS visible
    FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE c.id IS NOT NULL`;
  const expected = await db.get(`SELECT COUNT(*) AS n, (SELECT COUNT(*) FROM debts d JOIN resource_dept rd
    ON rd.table_name='debts' AND rd.record_id=d.id AND rd.dept_code=ANY($1::text[])) AS visible
    FROM orders o JOIN customers c ON c.id=o.customer_id
    JOIN resource_dept a ON a.table_name='orders' AND a.record_id=o.id AND a.dept_code=ANY($1::text[])
    JOIN resource_dept b ON b.table_name='customers' AND b.record_id=c.id AND b.dept_code=ANY($1::text[])`,
    [['sales','marketing','cskh']]);
  assert.deepEqual(await scopedList(null,user,'orders',query), [expected]);
  for (const other of ['public.debts','users','employees','ai_tasks']) {
    await assert.rejects(scopedList(null,user,'orders','SELECT * FROM orders CROSS JOIN '+other), {code:'FORBIDDEN'});
    await assert.rejects(scopedList(null,user,'orders','SELECT * FROM orders, '+other), {code:'FORBIDDEN'});
  }
});

test('V27 transaction deadline and abort roll back before commit', async () => {
  const controller = new AbortController();
  await assert.rejects(db.tx(async c => {
    await c.get('SELECT 1');
    controller.abort();
  }, { signal:controller.signal }), {code:'TX_TIMEOUT'});
  await assert.rejects(db.tx(c => c.get('SELECT pg_sleep(0.03)'), { timeoutMs:10 }), {code:'TX_TIMEOUT'});
});

test('V31 unsafe callbacks are never replayed by process defaults', async () => {
  const saved = process.env.PG_TX_RETRIES;
  process.env.PG_TX_RETRIES = '4';
  let calls = 0;
  try {
    await assert.rejects(db.tx(async c => {
      calls++;
      await c.query("DO $$ BEGIN RAISE EXCEPTION 'test' USING ERRCODE='40001'; END $$");
    }), { code: '40001' });
    assert.equal(calls, 1);
  } finally {
    if (saved === undefined) delete process.env.PG_TX_RETRIES;
    else process.env.PG_TX_RETRIES = saved;
  }
});

test('SQLSTATE 40001 retries the entire transaction once and 40P01 stops at the budget', async () => {
  let calls = 0;
  const row = await db.tx(async c => {
    if (++calls === 1) await c.query("DO $$ BEGIN RAISE EXCEPTION 'test' USING ERRCODE='40001'; END $$");
    return c.get('SELECT ?::int AS value', [42]);
  }, { retries: 1 });
  assert.equal(calls, 2);
  assert.equal(row.value, 42);
  calls = 0;
  await assert.rejects(db.tx(async c => {
    calls++;
    await c.query("DO $$ BEGIN RAISE EXCEPTION 'test' USING ERRCODE='40P01'; END $$");
  }, { retries: 1 }), { code: '40P01' });
  assert.equal(calls, 2);
});

test('aborted commit is reported and nested failure rolls back only its savepoint', async () => {
  await assert.rejects(db.tx(async c => {
    await assert.rejects(c.get('SELECT 1/0'), { code:'22012' });
  }), { code:'TX_ABORTED' });
  await db.tx(async c => {
    await assert.rejects(db.tx(inner => inner.get('SELECT 1/0')), { code:'22012' });
    assert.equal((await c.get('SELECT 1 AS n')).n, 1);
  });
});

test('scheduler leader leaves a single pool slot available', async () => {
  const scheduler = require('../src/common/scheduler');
  const row = await scheduler.withLeader(() => db.get('SELECT 42 AS n'));
  assert.equal(row.n, 42);
});

async function makeProbeTable(prefix) {
  const table = prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  await db.run(`CREATE TABLE IF NOT EXISTS ${table} (id ${ID_DDL}, tag TEXT NOT NULL)`);
  return table;
}
async function dropProbeTable(table) {
  await db.run(`DROP TABLE IF EXISTS ${table}`);
}

// --- TX-01: contamination test ---------------------------------------------
// A mo transaction roi "doi" (await) giua cac lenh.
// B la mot REQUEST RIENG (goi tu ngoai scope cua A) ghi doc lap trong khi A
// dang mo transaction.
// Neu khong serialize, B nam trong transaction cua A va bi A rollback xoa.
// Khi da serialize, B phai BI (block) cho den khi A ket thuc roi moi ghi —
// va du lieu cua B phai con nguyen.
test('tx01: rollback cua request A khong xoa du lieu ghi cua request B', async () => {
  const table = await makeProbeTable('tx_probe_');

  let signalB = null;
  const bSignal = new Promise((res) => { signalB = res; });
  let bFinished = false;

  // A: transaction mo, cho B bat dau, roi rollback.
  const a = db.tx(async (c) => {
    await c.run(`INSERT INTO ${table}(tag) VALUES(?)`, ['A-inside']);
    // Danh dau "A dang mo transaction" va cho phep B chay (B chay o scope khac).
    signalB();
    await new Promise((r) => setTimeout(r, 60));
    throw new Error('A rollback intentionally');
  }).catch((e) => ({ err: e }));

  // B: request rieng — chay o ngoai scope cua A (khong inherit ALS store cua A).
  await bSignal;
  const b = db.run(`INSERT INTO ${table}(tag) VALUES(?)`, ['B-outside'])
    .then((r) => { bFinished = true; return r; });

  const aResult = await a;
  assert.ok(aResult.err, 'A phai throw de rollback');
  await b;
  assert.ok(bFinished, 'B phai chay xong');

  const rows = await db.all(`SELECT tag FROM ${table} WHERE tag=?`, ['B-outside']);
  assert.equal(rows.length, 1, 'Du lieu cua B phai con sau khi A rollback');
  const inside = await db.all(`SELECT tag FROM ${table} WHERE tag=?`, ['A-inside']);
  assert.equal(inside.length, 0, 'A rollback phai bo toan bo du lieu cua A');

  await dropProbeTable(table);
});

// --- TX-01 (PG): transaction rollback KHONG lam mat du lieu tx khac ----------
// Tren PostgreSQL, 2 transaction tren 2 connection deu co the chay song song;
// rollback cua A KHONG duoc xoa du lieu da COMMIT cua B.
// (Test "serialize tuan tu" cua SQLite da bi xoa cung voi nhanh SQLite: tren
//  PostgreSQL cac transaction chay SONG SONG la hanh vi dung, khong phai loi.)
test('tx01: rollback cua request A khong xoa du lieu da commit cua request B', async () => {
  const table = await makeProbeTable('tx_probe_pg_');

  let signalB = null;
  const bSignal = new Promise((res) => { signalB = res; });

  const a = db.tx(async (c) => {
    await c.run(`INSERT INTO ${table}(tag) VALUES(?)`, ['A-inside']);
    signalB();
    await new Promise((r) => setTimeout(r, 80));
    throw new Error('A rollback intentionally');
  }).catch((e) => ({ err: e }));

  await bSignal;
  // B chay o connection khac (module-level run) -> commit rieng.
  await db.run(`INSERT INTO ${table}(tag) VALUES(?)`, ['B-outside']);

  const aResult = await a;
  assert.ok(aResult.err, 'A phai throw de rollback');

  const rows = await db.all(`SELECT tag FROM ${table} WHERE tag=?`, ['B-outside']);
  assert.equal(rows.length, 1, 'Du lieu da commit cua B phai con sau khi A rollback');
  const inside = await db.all(`SELECT tag FROM ${table} WHERE tag=?`, ['A-inside']);
  assert.equal(inside.length, 0, 'A rollback phai bo toan bo du lieu cua A');

  await dropProbeTable(table);
});

// --- DB-04 / P1-01: insert ID dung -----------------------------------------
test('db04: run() tra ID cua record vua ghi (khong phai record cuoi cung)', async () => {
  const table = await makeProbeTable('tx_id_');

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const r = await db.run(`INSERT INTO ${table}(tag) VALUES(?)`, ['tag-' + i]);
    assert.ok(r.lastInsertRowid, 'run() phai tra lastInsertRowid');
    ids.push(Number(r.lastInsertRowid));
  }
  const unique = new Set(ids);
  assert.equal(unique.size, ids.length, 'Moi lan insert phai tra ID khac nhau');
  for (let i = 1; i < ids.length; i++) {
    assert.ok(ids[i] > ids[i - 1], 'ID phai tang dan');
  }

  const last = await db.get(`SELECT tag FROM ${table} WHERE id=?`, [ids[ids.length - 1]]);
  assert.equal(last.tag, 'tag-4', 'ID phai tro dung ban ghi vua ghi');

  await dropProbeTable(table);
});

// --- DB-04: insert song song, moi caller nhan dung ID ------------------------
test('db04: insert song song — moi caller nhan dung ID cua record minh tao', async () => {
  const table = await makeProbeTable('tx_par_');

  const N = 20;
  const results = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      db.run(`INSERT INTO ${table}(tag) VALUES(?)`, ['tag-' + i]).then((r) => ({ i, id: Number(r.lastInsertRowid) }))
    )
  );

  for (const { i, id } of results) {
    const row = await db.get(`SELECT tag FROM ${table} WHERE id=?`, [id]);
    assert.ok(row, 'ID ' + id + ' phai ton tai');
    assert.equal(row.tag, 'tag-' + i, 'Caller ' + i + ' nhan ID ' + id + ' cua ban ghi khac');
  }
  const all = await db.all(`SELECT id FROM ${table}`);
  assert.equal(all.length, N);

  await dropProbeTable(table);
});
