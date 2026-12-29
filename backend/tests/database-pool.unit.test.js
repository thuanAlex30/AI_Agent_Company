'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const logger = require('../src/common/logger');
const { createPool } = require('../src/db/database');
const { qmarksToPg } = require('../src/common/db');

test('V27 diagnostic counters close once and scrub nested credentials', () => {
  const input = { nested:[{ msg:'?proof=private&token=private', headers:{ cookie:'private' } }] };
  assert.ok(!JSON.stringify(logger.redactMeta(input)).includes('private'));
  const before = logger.httpMetrics();
  const res = new (require('node:events').EventEmitter)();
  logger.measureRequest({ method:'GET' },res,() => {});
  res.emit('finish');
  res.emit('close');
  const after = logger.httpMetrics();
  assert.equal(after.in_flight,before.in_flight);
  assert.equal(after.requests,before.requests+1);
  assert.equal(after.aborted,before.aborted);
});

test('V27 uncertain commit destroys the client without retrying the mutation', async t => {
  const db = require('../src/common/db');
  const pool = db.getPool();
  const error = Object.assign(new Error('connection closed'), { code:'ECONNRESET' });
  const release = t.mock.fn();
  const client = { release, query:async sql => { if (sql === 'COMMIT') throw error; } };
  const connect = t.mock.method(pool, 'connect', async () => client);
  await assert.rejects(db.tx(async () => 1), {code:'COMMIT_UNKNOWN',status:503});
  assert.equal(connect.mock.callCount(),1);
  assert.equal(release.mock.callCount(),1);
  assert.equal(release.mock.calls[0].arguments[0],error);
  const before = db.poolMetrics().unknownCommits;
  error.code = 'EPIPE';
  await assert.rejects(db.tx(async () => 1), {code:'COMMIT_UNKNOWN',status:503});
  assert.equal(connect.mock.callCount(),2);
  assert.equal(release.mock.callCount(),2);
  assert.equal(db.poolMetrics().unknownCommits,before+1);
});

test('rejects bad bind counts without including values, preserves large decimal identifiers', () => {
  assert.throws(() => qmarksToPg("SELECT ?::text, $1 -- ?", ['private']), e =>
    e.code === 'DB_BIND_MISMATCH' && !e.message.includes('private'));
  const types = require('../src/db/database').buildPoolConfig({}).types;
  for (const oid of [20,1700]) {
    const parse = types.getTypeParser(oid, 'text');
    assert.equal(parse('123'),123);
    assert.equal(parse('9007199254740993'),'9007199254740993');
  }
  assert.equal(types.getTypeParser(1700,'text')('1.000000000000000001'),'1.000000000000000001');
  assert.equal(require('../src/common/db').insertedId({lastInsertRowid:'9007199254740993'},'orders'),'9007199254740993');
});

test('binds FILTER and distinct comparisons while preserving PostgreSQL operators and quoted text', () => {
  const prefix = "WITH q AS (SELECT $1::jsonb AS doc, '?' AS \"?\", $$?$$, $tag$?$tag$, E'a\\'?' /* ? /* ? */ ? */) ";
  const sql = prefix + "SELECT COUNT(*) FILTER (WHERE x IS DISTINCT FROM /*?*/ ? AND y IS NOT DISTINCT FROM ?) OVER (), " +
    "CASE WHEN doc /* key */ ? ? THEN doc ?| ARRAY[?] ELSE doc ?& $2 END FROM q WHERE id=ANY(?) -- ?\n";
  assert.equal(qmarksToPg(sql), prefix + "SELECT COUNT(*) FILTER (WHERE x IS DISTINCT FROM /*?*/ $3 AND y IS NOT DISTINCT FROM $4) OVER (), " +
    "CASE WHEN doc /* key */ ? $5 THEN doc ?| ARRAY[$6] ELSE doc ?& $2 END FROM q WHERE id=ANY($7) -- ?\n");
  assert.equal(qmarksToPg('INSERT INTO t(x) VALUES(?) ON CONFLICT(x) DO UPDATE SET y=(SELECT ?) RETURNING ?'),
    'INSERT INTO t(x) VALUES($1) ON CONFLICT(x) DO UPDATE SET y=(SELECT $2) RETURNING $3');
});

test('idle pool errors retain a safe operational code without logging raw errors', async (t) => {
  const log = t.mock.method(logger, 'error', () => {});
  // Pool is lazy: no query/connect calls are made and no database is contacted.
  const pool = createPool({ PG_HOST: 'localhost', PG_USER: 'fixture', PG_DB: 'fixture_test' });
  try {
    pool.emit('error', Object.assign(new Error('connection with sensitive details'), { code: 'ECONNRESET' }));
    assert.equal(log.mock.callCount(), 1);
    assert.deepEqual(log.mock.calls[0].arguments, ['pg pool error', { code: 'ECONNRESET' }]);
    pool.emit('error', new Error('unknown connection failure'));
    assert.deepEqual(log.mock.calls[1].arguments, ['pg pool error', { code: 'UNKNOWN' }]);
  } finally { await pool.end(); }
});
