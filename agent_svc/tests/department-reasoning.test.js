'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const runtime = require('../src/agents/runtime');
const { reasonAboutFindings } = runtime;

test('department reasoning is disabled without OPENAI_API_KEY', async () => {
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    assert.equal(await reasonAboutFindings({ dept: 'sales' }, [{ code: 'low_win_rate' }]), null);
  } finally {
    if (key !== undefined) process.env.OPENAI_API_KEY = key;
  }
});

test('department reasoning rejects invalid output and accepts schema-shaped analysis', async () => {
  const original = runtime.reasonAboutFindings;
  const findings = [{ code: 'low_win_rate', evidence: { win_rate: 12 } }];
  const key = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    runtime.reasonAboutFindings = async () => ({
      summary: 'Low win-rate finding requires review.', confidence: 0.7,
      missing_information: [], risks: ['Incomplete context'],
      evidence_codes: findings.map((f) => f.code), model: 'mock-model',
    });
    const def = { key: 'sales', dept: 'sales', mission: 'Sales', tools: [], diagnose: async ({ push }) => push(findings[0]) };
    const valid = await runtime.runAgent(def, { ov: {} });
    assert.equal(valid.reasoning.confidence, 0.7);
    assert.deepEqual(valid.reasoning.evidence_codes, ['low_win_rate']);

    runtime.reasonAboutFindings = async () => null;
    const invalidFallback = await runtime.runAgent(def, { ov: {} });
    assert.equal(invalidFallback.reasoning, null);
    assert.deepEqual(invalidFallback.findings, findings);
    assert.equal(invalidFallback.actions.length, 0);
  } finally {
    runtime.reasonAboutFindings = original;
    if (key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = key;
  }
});
