'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { testDatabaseEnv, unitTestEnv } = require('../scripts/test-target.cjs');

test('integration bootstrap requires explicit, test-named PostgreSQL target', () => {
  const pg = { PG_HOST: 'localhost', PG_USER: 'test-user', PG_DB: 'bizops_test' };
  assert.deepEqual(testDatabaseEnv(pg), { ...pg, NODE_ENV: 'test', DATABASE_URL: '' });
  for (const env of [{}, { ...pg, PG_DB: 'bizops' }, { ...pg, PG_DB: 'contest' }, { PG_DB: 'bizops_test' }]) {
    assert.throws(() => testDatabaseEnv(env), /Integration tests require explicit PostgreSQL settings/);
  }
});

test('DATABASE_URL takes precedence and rejects ambiguous targets without leaking credentials', () => {
  const pg = { PG_HOST: 'localhost', PG_USER: 'test-user', PG_DB: 'bizops_test' };
  const url = 'postgresql://demo:dummy-password@localhost/bizops_test';
  assert.equal(testDatabaseEnv({ DATABASE_URL: url }).DATABASE_URL, url);
  for (const invalid of [
    'postgresql://demo:dummy-password@localhost/bizops',
    'postgresql://demo:dummy-password@localhost/bizops_test?database=bizops',
    'postgresql://demo:dummy-password@localhost/',
    'not-a-url',
  ]) {
    assert.throws(() => testDatabaseEnv({ ...pg, DATABASE_URL: invalid }), (err) => {
      assert.match(err.message, /Integration tests require explicit/);
      assert.doesNotMatch(err.message, /dummy-password|postgresql:\/\//);
      return true;
    });
  }
});

test('isolated unit run disables PostgreSQL target without mutating parent environment', () => {
  const env = { DATABASE_URL: 'dummy-url', PG_HOST: 'host', PG_USER: 'user', PG_DB: 'db', PG_PASSWORD: 'dummy-password', NODE_ENV: 'production' };
  assert.deepEqual(unitTestEnv(env), { DATABASE_URL: '', PG_HOST: '', PG_USER: '', PG_DB: '', PG_PASSWORD: '', NODE_ENV: 'test' });
  assert.equal(env.NODE_ENV, 'production');
  assert.equal(env.DATABASE_URL, 'dummy-url');
});
