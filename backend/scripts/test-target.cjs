'use strict';

// Test bootstrap writes data. Never infer its target from the application's .env.
function testDatabaseEnv(env) {
  const fail = () => {
    throw new Error('Integration tests require explicit PostgreSQL settings and a database named test, *_test or test_*. Use npm run test:unit for isolated checks.');
  };
  let database;
  if (env.DATABASE_URL) {
    try {
      const url = new URL(env.DATABASE_URL);
      if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.startsWith('/')) return fail();
      database = decodeURIComponent(url.pathname.slice(1));
      // Do not accept ambiguous connection-string database overrides.
      if ([...url.searchParams.keys()].some((key) => /^(database|dbname)$/i.test(key))) return fail();
    } catch { return fail(); }
  } else {
    if (!env.PG_HOST || !env.PG_USER || !env.PG_DB) return fail();
    database = env.PG_DB;
  }
  if (!/^(?:test|[A-Za-z0-9_-]+[_-]test|test[_-][A-Za-z0-9_-]+)$/i.test(database)) return fail();
  // An explicit empty URL prevents dotenv from silently taking precedence over PG_*.
  return { ...env, NODE_ENV: 'test', DATABASE_URL: env.DATABASE_URL || '' };
}

function unitTestEnv(env) {
  // The PostgreSQL-only driver fails before creating a pool when these are empty.
  return { ...env, NODE_ENV: 'test', DATABASE_URL: '', PG_HOST: '', PG_USER: '', PG_DB: '', PG_PASSWORD: '' };
}

module.exports = { testDatabaseEnv, unitTestEnv };
