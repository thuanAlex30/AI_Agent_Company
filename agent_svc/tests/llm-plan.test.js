// llm-plan.test.js — LLM lap ke hoach hanh dong (planActions) voi OpenAI MOCK.
//
// Khoa 4 bat bien quan trong nhat:
//   (a) tool la (ngoai registry) bi loai
//   (b) tool HUMAN_ONLY khong bao gio duoc de xuat de TU CHAY (chi requires_human)
//   (c) thieu tham so bat buoc bi loai
//   (d) LLM loi / khong bat flag => fallback ve rule (khong co hanh dong LLM)
//
// Mock: thay require('openai').OpenAI bang 1 lop gia tra JSON co dinh. Khong goi
// mang, khong can API key that.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const runtime = require('../src/agents/runtime');

/** Gan mock OpenAI tra ve `content` (JSON string). */
function mockOpenAI(content) {
  const openaiPath = require.resolve('openai');
  const original = require.cache[openaiPath];
  require.cache[openaiPath] = {
    id: openaiPath,
    filename: openaiPath,
    loaded: true,
    exports: {
      OpenAI: class {
        constructor() {
          this.chat = { completions: { create: async () => ({ model: 'mock', choices: [{ message: { content } }] }) } };
        }
      },
    },
  };
  return () => { if (original) require.cache[openaiPath] = original; else delete require.cache[openaiPath]; };
}

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; process.env[k] = vars[k]; }
  return Promise.resolve().then(fn).finally(() => {
    for (const k of Object.keys(vars)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
}

const def = { key: 'sales', dept: 'sales', mission: 'Sales', tools: ['task.create', 'notification.send'] };
const findings = [{ code: 'low_win_rate', severity: 'high', message: 'win rate thap', evidence: { win_rate: 12 } }];

test('plan1: flag TAT (mac dinh) => khong goi LLM, tra rong', async () => {
  await withEnv({ AGENT_LLM_PLAN: undefined, OPENAI_API_KEY: 'mock-key' }, async () => {
    delete process.env.AGENT_LLM_PLAN;
    assert.deepEqual(await runtime.planActions(def, findings), []);
  });
});

test('plan2: khong co OPENAI_API_KEY => khong goi LLM du bat flag', async () => {
  await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: undefined }, async () => {
    delete process.env.OPENAI_API_KEY;
    assert.deepEqual(await runtime.planActions(def, findings), []);
  });
});

test('plan3 (a): tool la (ngoai KNOWN_TOOLS/HUMAN_ONLY) bi loai khi qua action()', async () => {
  const restore = mockOpenAI(JSON.stringify({ actions: [{ tool: 'hack.admin', args: {}, why: 'x' }] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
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
  const restore = mockOpenAI(JSON.stringify({ actions: [{ tool: 'approval.decide', args: { ref_type: 'po', ref_id: 1 }, why: 'duyet' }] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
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
  const restore = mockOpenAI(JSON.stringify({ actions: [
    { tool: 'po.create', args: {}, why: 'thieu amount' },
    { tool: 'po.create', args: { amount: 0 }, why: 'amount phai > 0' },
    { tool: 'task.create', args: { objective: '   ' }, why: 'objective rong' },
  ] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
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
  const restore = mockOpenAI(JSON.stringify({ actions: [
    { tool: 'task.create', args: { objective: 'Xu ly don tre giao hang' }, why: 'co don tre' },
    { tool: 'notification.send', args: { user_ids: [1, 2] }, why: 'bao nguoi truc' },
  ] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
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
  const openaiPath = require.resolve('openai');
  const original = require.cache[openaiPath];
  require.cache[openaiPath] = {
    id: openaiPath, filename: openaiPath, loaded: true,
    exports: { OpenAI: class { constructor() { this.chat = { completions: { create: async () => { throw new Error('timeout'); } } }; } } },
  };
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
      assert.deepEqual(await runtime.planActions(def, findings), []);
    });
  } finally { if (original) require.cache[openaiPath] = original; else delete require.cache[openaiPath]; }
});

test('plan8 (d2): LLM tra JSON hong => fallback rong', async () => {
  const restore = mockOpenAI('khong phai json');
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
      assert.deepEqual(await runtime.planActions(def, findings), []);
    });
  } finally { restore(); }
});

test('plan9: khong co finding => khong goi LLM', async () => {
  const restore = mockOpenAI(JSON.stringify({ actions: [{ tool: 'task.create', args: { objective: 'x' }, why: 'y' }] }));
  try {
    await withEnv({ AGENT_LLM_PLAN: '1', OPENAI_API_KEY: 'mock-key' }, async () => {
      assert.deepEqual(await runtime.planActions(def, []), []);
    });
  } finally { restore(); }
});
