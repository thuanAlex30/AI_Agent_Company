'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const db = require('../src/db');
const helpdesk = require('../src/brain/helpdesk');
const budget = require('../src/ai/budget');
const rag = require('../src/rag');
const pub = require('../src/brain/public');
const provider = require('../src/ai/provider');

test('ticket creation uses an unambiguous instant and never guesses a missing insert ID', async () => {
  const base = new Date('2026-01-01T23:30:00Z');
  assert.equal(helpdesk.slaDue('urgent', base), '2026-01-02T01:30:00.000Z');
  const conn = {
    lock: assert.fail, get: assert.fail,
    run: async (sql, args) => {
      assert.match(sql, /^INSERT INTO tickets/);
      assert.match(args[0], /^TCK-[A-Z2-9]{10}-[A-Z2-9]$/);
      assert.match(args.at(-1), /Z$/);
      return { changes: 0 };
    },
  };
  await assert.rejects(helpdesk.createTicket(conn, { content: 'test' }), { code: 'INTERNAL' });
});

test('ticket transitions validate the locked status and use the same instant for response and update', async () => {
  const writes = [];
  const conn = {
    lock: async () => ({ status: 'closed' }),
    get: async () => ({ status: 'open' }),
    run: async (sql, args) => writes.push({ sql, args }),
  };
  await assert.rejects(helpdesk.setTicket(conn, 2, { status: 'processing' }), { code: 'VALIDATION' });
  assert.equal(writes.length, 0);
  conn.lock = async () => ({ status: 'open' });
  await helpdesk.setTicket(conn, 2, { status: 'processing' });
  assert.match(writes[0].sql, /updated_at=\?,first_response_at=\?/);
  assert.match(writes[0].args[1], /Z$/);
  assert.equal(writes[0].args[1], writes[0].args[2]);
  assert.match(writes[1].sql, /INSERT INTO audit_log/);
  conn.query = async sql => {
    assert.match(sql, /sla_due IS NOT NULL AND sla_due < statement_timestamp\(\)/);
    assert.match(sql, /status IN \('open','processing'\)/);
  };
  await helpdesk.listSLA(conn);
});

test('token settlement counts the larger reported total without reducing known usage', async (t) => {
  const breakdown = { prompt_tokens: 9, completion_tokens: 3 };
  assert.deepEqual(budget.usageOf({ ...breakdown, total_tokens: 4 }), { input: 9, output: 3, estimated: false });
  t.mock.method(db, 'get', async (sql, args) => {
    assert.match(sql, /agent_budget_settle/);
    assert.equal(args[3] + args[4], 21);
    assert.equal(args[6], true);
    return { ok: true };
  });
  await budget.settle({ requestKey: 'unit', usage: { ...breakdown, total_tokens: 21 } });
});

test('a revoked match cannot qualify weak evidence or displace a valid keyword result', async (t) => {
  const old = { source: 'public/old', text: 'alpha beta gamma delta' };
  const weak = { source: 'public/weak', text: 'alpha' };
  const active = { source: 'public/active', text: 'alpha beta gamma' };
  const corpus = [old, weak, active];
  t.mock.method(provider, 'canEmbed', () => false);
  t.mock.method(pub, 'loadPublicChunks', () => corpus);
  t.mock.method(pub, 'ragPublic', () => corpus.slice(0, 2));
  t.mock.method(db, 'query', async (sql, args) => {
    assert.deepEqual(args.slice(1), ['public', 'public']);
    return [{ source: old.source }];
  });
  const saved = process.env.RAG_MIN_SCORE;
  process.env.RAG_MIN_SCORE = '0.35';
  try {
    assert.deepEqual(await rag.retrieve(old.text, { scope: 'public', topK: 2 }), []);
    corpus[1] = active;
    const results = await rag.retrieve(old.text, { scope: 'public', topK: 1 });
    assert.deepEqual(results.map(r => r.source), [active.source]);
  } finally {
    if (saved === undefined) delete process.env.RAG_MIN_SCORE;
    else process.env.RAG_MIN_SCORE = saved;
  }
});
