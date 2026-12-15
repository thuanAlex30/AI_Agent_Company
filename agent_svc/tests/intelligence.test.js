// intelligence.test.js — Central Intelligence (synthesizeIntelligence).
//
// Khoa bat bien:
//   - Khong co key => null (Central AI giu phan tich deterministic).
//   - Chi duoc dung evidence code CO THAT (model bia => bi loai).
//   - verified_facts chi duoc giu khi co it nhat 1 evidence code that.
//   - Loi/timeout/JSON hong => null, khong nem.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const runtime = require('../src/agents/runtime');
const provider = require('../src/ai/provider');

function mockLLM(content) {
  provider._setFetch(async () => ({
    ok: true, status: 200, headers: { get: () => null },
    text: async () => JSON.stringify({ model: 'mock-gemma', choices: [{ message: { content } }] }),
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

const agents = {
  sales: { dept: 'sales', findings: [{ code: 'low_win_rate', severity: 'high', message: 'win rate 12%' }], actions: [{ tool: 'task.create', why: 'review pipeline' }] },
  finance: { dept: 'finance', findings: [{ code: 'ar_overdue', severity: 'high', message: 'AR qua han 50tr' }], actions: [{ tool: 'approval.request', requires_human: true, why: 'duyet han muc' }] },
};

test('ci1: khong co key => null (khong goi mang)', async () => {
  await withEnv({ OPENROUTER_API_KEY: undefined }, async () => {
    let calls = 0;
    const restore = mockLLM('{}');
    provider._setFetch(async () => { calls++; return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' }; });
    try {
      assert.equal(await runtime.synthesizeIntelligence({ agents }), null);
      assert.equal(calls, 0);
    } finally { restore(); }
  });
});

test('ci2: output hop le duoc chuan hoa; evidence code bia bi loai', async () => {
  const restore = mockLLM(JSON.stringify({
    summary: 'Sales conversion thap lam AR kho thu: [low_win_rate]',
    confidence: 0.72,
    cross_dependencies: ['win rate thap -> don it -> AR kho thu'],
    conflicts: ['sales muon giam gia, finance can thu tien'],
    priority_risks: ['AR qua han tang'],
    strategic_recommendations: ['Ra soat pipeline truoc khi mo han muc'],
    verified_facts: ['win rate 12%'],
    assumptions: ['khach tra cham do kinh te'],
    needs_human_approval: ['Duyet han muc tin dung'],
    evidence_codes: ['low_win_rate', 'ar_overdue', 'BIA_RA'],
  }));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const r = await runtime.synthesizeIntelligence({ agents });
      assert.ok(r, 'phai co ket qua');
      assert.equal(r.confidence, 0.72);
      assert.deepEqual(r.evidence_codes, ['low_win_rate', 'ar_overdue'], 'ma bia bi loai');
      assert.equal(r.verified_facts.length, 1, 'co evidence that => giu verified_facts');
      assert.equal(r.needs_human_approval.length, 1);
      assert.equal(r.model, 'mock-gemma');
    });
  } finally { restore(); }
});

test('ci3: khong co evidence code that => verified_facts bi xoa (khong nhan fact chua kiem chung)', async () => {
  const restore = mockLLM(JSON.stringify({
    summary: 'x', confidence: 0.5,
    cross_dependencies: [], conflicts: [], priority_risks: [], strategic_recommendations: [],
    verified_facts: ['dieu chua ai kiem chung'], assumptions: [], needs_human_approval: [],
    evidence_codes: ['BIA_RA_1', 'BIA_RA_2'],
  }));
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const r = await runtime.synthesizeIntelligence({ agents });
      assert.deepEqual(r.evidence_codes, []);
      assert.deepEqual(r.verified_facts, []);
    });
  } finally { restore(); }
});

test('ci4: JSON hong / sai schema => null, khong nem', async () => {
  const restore = mockLLM('day khong phai json');
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k', OPENROUTER_MAX_RETRIES: '0' }, async () => {
      assert.equal(await runtime.synthesizeIntelligence({ agents }), null);
    });
  } finally { restore(); delete process.env.OPENROUTER_MAX_RETRIES; }
});

test('ci5: khong co finding => khong goi LLM', async () => {
  let calls = 0;
  provider._setFetch(async () => { calls++; return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' }; });
  provider._reset();
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      assert.equal(await runtime.synthesizeIntelligence({ agents: { sales: { dept: 'sales', findings: [] } } }), null);
      assert.equal(calls, 0);
    });
  } finally { provider._setFetch(null); provider._reset(); }
});

test('ci6: chi 1 phong ban co finding => khong goi LLM (khong co gi de tong hop cheo)', async () => {
  let calls = 0;
  provider._setFetch(async () => { calls++; return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' }; });
  provider._reset();
  try {
    await withEnv({ OPENROUTER_API_KEY: 'k' }, async () => {
      const one = { sales: agents.sales };
      assert.equal(await runtime.synthesizeIntelligence({ agents: one }), null);
      assert.equal(calls, 0, 'tiet kiem token: 1 phong ban thi rule engine da du');
    });
  } finally { provider._setFetch(null); provider._reset(); }
});
