'use strict';

// CI runs this after migrations and role bootstrap, before any demo seed.
// All writes roll back, including the negative quota and state transition checks.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { runtimeReady } = require('../src/runtime-ready');

async function main() {
  const env = process.env;
  const role = env.PG_AGENT_USER || 'agent_ro';
  if (!env.PG_HOST || env.DATABASE_URL || env.PG_USER !== role ||
      !/^(?:[a-z0-9]+_)*test(?:_[a-z0-9]+)*$/i.test(env.PG_DB || '') || env.NODE_ENV === 'production')
    throw Object.assign(new Error(), { code: 'UNSAFE_TEST_TARGET' });
  env.NODE_ENV = 'test';
  env.AI_BUDGET_ACTOR = 'probe-' + randomUUID();
  env.AI_DAILY_TOKEN_BUDGET = '20';
  const db = require('../src/db');
  const hd = require('../src/brain/helpdesk');
  const budget = require('../src/ai/budget');
  const rollback = new Error('probe rollback');
  try {
    const identity = await db.get('SELECT current_database() AS db, current_user AS role, session_user AS login');
    assert.equal(identity.db, env.PG_DB);
    assert.equal(identity.login, role);
    assert.equal(identity.role, role);
    assert.equal(await runtimeReady(db.getPool()), true);
    const forbidden = await db.get(`SELECT bool_or(has_any_column_privilege(rel, 'SELECT')) AS exposed
      FROM unnest(ARRAY['customers','debts','payments','employees','attendance','order_lookup_tokens',
                        'users','ai_token_usage_daily']) AS t(rel)`);
    assert.equal(forbidden.exposed, false);
    await assert.rejects(db.tx(async c => {
      const ticket = await hd.createTicket(c, { content: 'runtime capability probe', actor: 'runtime-probe' });
      assert.ok(ticket.id);
      await hd.setTicket(c, ticket.id, { status: 'processing' }, 'runtime-probe');
      await hd.listSLA(c);
      await c.query('INSERT INTO messages(direction, content) VALUES(?,?) RETURNING id', ['in','probe']);
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      const entry = { requestKey: randomUUID(), model: 'probe', task: 'probe', inputTokens: 10, maxTokens: 10 };
      const admission = await budget.reserve(entry);
      assert.equal(admission.used, 20);
      assert.equal((await budget.reserve({ ...entry, requestKey: randomUUID() })).ok, false);
      await budget.settle({ ...entry, ...admission, usage: { prompt_tokens: 4, completion_tokens: 3 } });
      await assert.rejects(budget.release({ ...entry, ...admission }), /not released/);
      const next = { ...entry, requestKey: randomUUID(), inputTokens: 3 };
      const second = await budget.reserve(next);
      assert.equal(second.used, 20);
      await budget.release({ ...next, ...second });
      throw rollback;
    }), err => { if (err !== rollback) throw err; return true; });
    console.log('Restricted agent capabilities verified');
  } finally { await db.closePool(); }
}
main().catch(err => {
  console.error('Agent capability check failed', /^[A-Z0-9_]{2,30}$/.test(err.code) ? err.code : 'CHECK_FAILED');
  process.exitCode = 1;
});
