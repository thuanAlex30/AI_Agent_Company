'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const logger = require('../src/common/logger');
const { createPool } = require('../src/db/database');
const { qmarksToPg } = require('../src/common/db');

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
