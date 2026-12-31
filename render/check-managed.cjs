'use strict';
// Run only inside the disposable render_check cluster, with no external network.
const assert = require('node:assert/strict');
const {Pool} = require('node:module').createRequire(require.resolve('../backend/package.json'))('pg');
const {migrateManaged} = require('../backend/src/db/migrate-managed');
const {createDatabaseReady} = require('../backend/src/common/readiness');
const {runtimeReady} = require('../agent_svc/src/runtime-ready');
const env = process.env;
const target = {host:'127.0.0.1',port:5432,database:'render_check'};
async function run() {
  assert.equal(env.NODE_ENV,'production');
  assert.equal(new URL(env.DATABASE_URL).hostname, target.host);
  assert.equal(new URL(env.DATABASE_URL).pathname, '/render_check');
  const owner = new Pool({connectionString:env.DATABASE_URL});
  const api = new Pool({...target,user:env.PG_BACKEND_USER,password:env.PG_BACKEND_PASSWORD});
  const agent = new Pool({...target,user:env.PG_AGENT_USER,password:env.PG_AGENT_PASSWORD});
  try {
    await assert.rejects(migrateManaged({...env,PG_BACKEND_USER:'release_owner'}), /collision/);
    await assert.rejects(migrateManaged({...env,PG_AGENT_USER:'privileged_probe'}), /unprivileged/);
    await assert.rejects(migrateManaged({...env,ALLOW_AUTO_SEED:'1'}), /configuration/);
    await assert.rejects(migrateManaged({...env,PG_AGENT_PASSWORD:'invalid'}), {code:'28P01'});
    // Simulate a stale default grant. The final ACL gate must roll back all DDL.
    await owner.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO app_agent');
    await assert.rejects(migrateManaged(), /Runtime privilege escalation/);
    await owner.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM app_agent');
    const fresh = await owner.query("SELECT to_regclass('schema_migrations') AS history");
    assert.equal(fresh.rows[0].history,null);
    await migrateManaged();
    await migrateManaged();
    const ready = pool => createDatabaseReady(()=>pool,()=>{})();
    assert.equal((await ready(api)).schema,true);
    assert.equal((await ready(owner)).schema,false);
    assert.equal((await api.query('SELECT count(*) FROM users')).rows[0].count,'0');
    await owner.query("INSERT INTO departments(code,name) VALUES('cskh','Fixture') ON CONFLICT DO NOTHING");
    assert.equal(await runtimeReady(agent),true);
    for (const [pool,sql] of [
      [api,'CREATE TABLE public.forbidden(id int)'],[api,'DELETE FROM schema_migrations WHERE false'],
      [api,'DELETE FROM notification_outbox WHERE false'],[agent,'SELECT * FROM payos_links LIMIT 0'],
      [agent,'SELECT * FROM customers LIMIT 0'],[agent,'SELECT * FROM payments LIMIT 0']
    ]) await assert.rejects(pool.query(sql), {code:'42501'});
    console.log('Managed migration, idempotence, identity, ACL and both production readiness probes PASS');
  } finally {await Promise.all([api.end(),agent.end(),owner.end()]);}
}
run().catch(e=>{console.error(e.code || 'ERROR',e.stack.split('\n').filter(s=>s.includes(' at ')).slice(0,5));process.exitCode=1;});
