// llm-plan.test.js — LLM lap ke hoach hanh dong (planActions).
//
// Khoa 4 bat bien quan trong nhat:
//   (a) tool la (ngoai registry) bi loai
//   (b) tool HUMAN_ONLY khong bao gio duoc de xuat de TU CHAY (chi requires_human)
//   (c) thieu tham so bat buoc bi loai
//   (d) LLM loi / khong bat flag => fallback ve rule (khong co hanh dong LLM)
//
// Mock: thay fetch cua provider bang ham gia tra JSON co dinh. Khong goi mang,
// khong can API key that.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const runtime = require('../src/agents/runtime');
const provider = require('../src/ai/provider');

/** Gan mock fetch tra ve `content` (JSON string). */
function mockLLM(content) {
  provider._setFetch(async () => ({
    ok: true, status: 200, headers: { get: () => null },
    text: async () => JSON.stringify({ model: 'mock', choices: [{ message: { content } }] }),
  }));
  provider._reset();
  return () => { provider._setFetch(null); provider._reset(); };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
}

const def = { key: 'sales', dept: 'sales', mission: 'Sales', tools: ['task.create', 'notification.send'] };
const findings = [{ code: 'low_win_rate', severity: 'high', message: 'win rate thap', evidence: { win_rate: 12 } }];

test('plan1: flag TAT (mac dinh) => khong goi LLM, tra rong', async () => {
  await withEnv({ AGENT_LLM_PLAN: undefined, OPENROUTER_API_KEY: 'mock-key' }, async () => {
    delete process.env.AGENT_LLM_PLAN;
    assert.deepEqual(await runtime.planActions(def, findings), []);
  });
});

test('plan2: khong co OPENROUTER_API_KEY => khong goi LLM du bat flag', async () => {
  await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: undefined }, async () => {
    delete process.env.OPENROUTER_API_KEY;
    assert.deepEqual(await runtime.planActions(def, findings), []);
  });
});

test('plan3 (a): tool la (ngoai KNOWN_TOOLS/HUMAN_ONLY) bi loai khi qua action()', async () => {
  const restore = mockLLM(JSON.stringify({ actions: [{ tool: 'hack.admin', args: {}, why: 'x' }] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      const proposed = await runtime.planActions(def, findings);
      assert.equal(proposed.length, 1, 'LLM de xuat duoc tra ve');
      // Nhung khi di qua action() thi bi loai.
      const r = runtime.action(def, proposed[0]);
      assert.equal(r.dropped, true);
      assert.match(r.reason, /registry/);
    });
  } finally { restore(); }
});

test('plan4 (b): HUMAN_ONLY chi duoc de xuat duoi dang can nguoi, khong tu chay', async () => {
  const restore = mockLLM(JSON.stringify({ actions: [{ tool: 'approval.decide', args: { ref_type: 'po', ref_id: 1 }, why: 'duyet' }] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      const [p] = await runtime.planActions(def, findings);
      const r = runtime.action(def, p);
      assert.equal(r.dropped, undefined, 'human-only van de xuat duoc');
      assert.equal(r.requires_human, true, 'bat buoc danh dau can nguoi');
      assert.equal(r.level, 3, 'muc 3 (restricted)');
      assert.equal(r.execute, false, 'agent KHONG BAO GIO tu chay');
    });
  } finally { restore(); }
});

test('plan5 (c): thieu tham so bat buoc => bi loai', async () => {
  const restore = mockLLM(JSON.stringify({ actions: [
    { tool: 'po.create', args: {}, why: 'thieu amount' },
    { tool: 'po.create', args: { amount: 0 }, why: 'amount phai > 0' },
    { tool: 'task.create', args: { objective: '   ' }, why: 'objective rong' },
  ] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      const proposed = await runtime.planActions(def, findings);
      for (const p of proposed) {
        const r = runtime.action(def, p);
        assert.equal(r.dropped, true, 'phai bi loai: ' + p.tool + ' ' + JSON.stringify(p.args));
        assert.match(r.reason, /tham so|tool|registry/);
      }
    });
  } finally { restore(); }
});

test('plan6 (c2): tham so hop le => de xuat duoc, level <= 2', async () => {
  const restore = mockLLM(JSON.stringify({ actions: [
    { tool: 'task.create', args: { objective: 'Xu ly don tre giao hang' }, why: 'co don tre' },
    { tool: 'notification.send', args: { user_ids: [1, 2] }, why: 'bao nguoi truc' },
  ] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      const proposed = await runtime.planActions(def, findings);
      assert.equal(proposed.length, 2);
      for (const p of proposed) {
        const r = runtime.action(def, p);
        assert.equal(r.dropped, undefined, 'hop le: ' + JSON.stringify(r));
        assert.ok(r.level >= 1 && r.level <= 2);
        assert.equal(r.execute, false);
      }
    });
  } finally { restore(); }
});

test('plan7 (d): LLM loi => fallback rule (tra rong), khong nem', async () => {
  provider._setFetch(async () => { throw new Error('fetch failed'); });
  provider._reset();
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key', OPENROUTER_MAX_RETRIES: '0' }, async () => {
      assert.deepEqual(await runtime.planActions(def, findings), []);
    });
  } finally { provider._setFetch(null); provider._reset(); }
});

test('plan8 (d2): LLM tra JSON hong => fallback rong', async () => {
  const restore = mockLLM('khong phai json');
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      assert.deepEqual(await runtime.planActions(def, findings), []);
    });
  } finally { restore(); }
});

test('plan9: khong co finding => khong goi LLM', async () => {
  const restore = mockLLM(JSON.stringify({ actions: [{ tool: 'task.create', args: { objective: 'x' }, why: 'y' }] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      assert.deepEqual(await runtime.planActions(def, []), []);
    });
  } finally { restore(); }
});

test('plan10: planner bi gioi han token budget rieng (khong dung budget CSKH/intelligence)', async () => {
  let body = null;
  provider._setFetch(async (url, init) => {
    body = JSON.parse(init.body);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ choices: [{ message: { content: '{"actions":[]}' } }] }) };
  });
  provider._reset();
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENROUTER_API_KEY: 'mock-key' }, async () => {
      await runtime.planActions(def, findings);
      assert.equal(body.max_tokens, provider.budgetFor('planning'));
      assert.equal(body.temperature, 0, 'temperature thap cho reasoning co cau truc');
    });
  } finally { provider._setFetch(null); provider._reset(); }
});
