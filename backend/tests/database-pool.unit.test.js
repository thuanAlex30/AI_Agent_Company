'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const logger = require('../src/common/logger');
const { createPool } = require('../src/db/database');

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
