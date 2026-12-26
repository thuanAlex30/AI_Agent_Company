'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

test('invalid usage preserves known counts and negative limits cannot disable budgeting', async () => {
  const budget = require('../src/ai/budget');
  await withEnv({ AI_DAILY_TOKEN_BUDGET: '-1', AI_ESTIMATED_CHARS_PER_TOKEN: '4' }, async () => {
    await assert.rejects(budget.reserve({ requestKey: 'negative' }), /Invalid AI budget/);
    assert.deepEqual(budget.usageOf({ prompt_tokens: null, completion_tokens: 7 },
      [{ content: 'hello' }], 20), { input: 2, output: 7, estimated: true });
  });
});

async function withEnv(vars, fn) {
  const saved = { ...process.env };
  Object.assign(process.env, vars);
  try { await fn(); } finally {
    for (const key of Object.keys(vars)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('daily budget rejects aggregate excess before insert and locks the actor first', async (t) => {
  const db = require('../src/db');
  const calls = [];
  t.mock.method(db, 'tx', async fn => fn({
    query: async (sql, args) => calls.push({ sql, args }),
    get: async sql => {
      assert.match(calls.at(-1).sql, /pg_advisory_xact_lock/);
      assert.match(sql, /SUM\(total_tokens\)/);
      return { used: '90' };
    },
  }));
  const budget = require('../src/ai/budget');
  const request = { requestKey: 'first', model: 'test', task: 'summary', inputTokens: 5, maxTokens: 6 };
  await withEnv({ AI_DAILY_TOKEN_BUDGET: '100' }, async () => {
    assert.equal((await budget.reserve(request)).ok, false);
    assert.equal(calls.length, 1);
    const approved = await budget.reserve({ ...request, maxTokens: 5 });
    assert.equal(approved.used, 100);
    assert.equal(approved.inserted, true);
    assert.match(calls.at(-1).sql, /INSERT INTO ai_token_usage_daily/);
  });
});

test('chat and stream share admission control and reject unmetered requests', async (t) => {
  const budget = require('../src/ai/budget');
  const keys = new Set();
  t.mock.method(budget, 'reserve', async entry => {
    assert.ok(entry.inputTokens > 0);
    keys.add(entry.requestKey);
    return { ok: false, limit: 1, used: 1 };
  });
  const provider = require("../src/ai/provider");
  provider._setFetch(() => assert.fail('no HTTP call expected'));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const opts = { messages: [{ role: 'user', content: 'question' }] };
      assert.equal((await provider.chat(opts)).error.kind, 'budget_exceeded');
      await assert.rejects(provider.streamChat(opts).next(), { code: 'BUDGET_EXCEEDED' });
      assert.equal(keys.size, 2);
    });
  } finally { provider._setFetch(null); provider._reset(); }
});
