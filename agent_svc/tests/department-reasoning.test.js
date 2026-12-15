'use strict';
// department-reasoning.test.js — reasonAboutFindings qua provider that
// (fetch duoc mock, khong goi mang, khong can key that).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const runtime = require('../src/agents/runtime');
const provider = require('../src/ai/provider');

const llmReturns = (content) => {
  provider._setFetch(async () => ({
    ok: true, status: 200, headers: { get: () => null },
    text: async () => JSON.stringify({ model: 'mock-model', choices: [{ message: { content } }] }),
  }));
  provider._reset();
};
const reset = () => { provider._setFetch(null); provider._reset(); };

test('department reasoning is disabled without OPENROUTER_API_KEY', async () => {
  const key = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    assert.equal(await runtime.reasonAboutFindings({ dept: 'sales' }, [{ code: 'low_win_rate' }]), null);
  } finally {
    if (key !== undefined) process.env.OPENROUTER_API_KEY = key;
  }
});

test('department reasoning rejects invalid output and accepts schema-shaped analysis', async () => {
  const findings = [{ code: 'low_win_rate', evidence: { win_rate: 12 } }];
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
  try {
    const def = { key: 'sales', dept: 'sales', mission: 'Sales', tools: [], diagnose: async ({ push }) => push(findings[0]) };

    // Output dung schema: duoc chap nhan, evidence code bi loc theo ma that.
    llmReturns(JSON.stringify({
      summary: 'Low win-rate finding requires review.', confidence: 0.7,
      missing_information: [], risks: ['Incomplete context'],
      evidence_codes: ['low_win_rate', 'BIA_RA'],
    }));
    const valid = await runtime.runAgent(def, { ov: {} });
    assert.equal(valid.reasoning.confidence, 0.7);
    assert.deepEqual(valid.reasoning.evidence_codes, ['low_win_rate'], 'ma bia bi loai');
    assert.equal(valid.reasoning.model, 'mock-model');

    // Output sai schema (confidence ngoai 0..1): bi tu choi, agent van chay tiep.
    llmReturns(JSON.stringify({
      summary: 'x', confidence: 2, missing_information: [], risks: [],
    }));
    const invalidFallback = await runtime.runAgent(def, { ov: {} });
    assert.equal(invalidFallback.reasoning, null);
    assert.deepEqual(invalidFallback.findings, findings);
    assert.equal(invalidFallback.actions.length, 0);
  } finally {
    reset();
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  }
});

test('department reasoning: provider loi => null (khong crash business API)', async () => {
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
  process.env.OPENROUTER_MAX_RETRIES = '0';
  provider._setFetch(async () => ({ ok: false, status: 503, headers: { get: () => null }, text: async () => '{}' }));
  provider._reset();
  try {
    const r = await runtime.reasonAboutFindings({ dept: 'sales', mission: 'S' }, [{ code: 'a' }]);
    assert.equal(r, null);
  } finally {
    reset();
    delete process.env.OPENROUTER_MAX_RETRIES;
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  }
});
