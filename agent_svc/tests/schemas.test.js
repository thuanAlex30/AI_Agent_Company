// schemas.test.js — output cua LLM la du lieu KHONG TIN CAY: phai validate,
// chuan hoa va tu choi truoc khi vao DB / thuc thi.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../src/ai/schemas');

test('sc1: reasoning hop le => duoc chuan hoa', () => {
  const out = s.reasoning.parse(JSON.stringify({
    summary: '  AR qua han tang  ', confidence: 0.8, missing_information: ['aging'], risks: ['cashflow'], evidence_codes: ['AR_OVERDUE'],
  }), { allowedCodes: new Set(['AR_OVERDUE']) });
  assert.equal(out.summary, 'AR qua han tang', 'trim');
  assert.equal(out.confidence, 0.8);
  assert.deepEqual(out.evidence_codes, ['AR_OVERDUE']);
});

test('sc2: evidence code KHONG co that bi loai (chong bia bang chung)', () => {
  const out = s.reasoning.parse(JSON.stringify({
    summary: 'x', confidence: 0.5, missing_information: [], risks: [], evidence_codes: ['AR_OVERDUE', 'BIA_RA'],
  }), { allowedCodes: new Set(['AR_OVERDUE']) });
  assert.deepEqual(out.evidence_codes, ['AR_OVERDUE']);
});

test('sc3: reasoning sai schema => nem', () => {
  const bad = [
    'khong phai json',
    JSON.stringify({ confidence: 0.5, missing_information: [], risks: [] }), // thieu summary
    JSON.stringify({ summary: 'x', confidence: 2, missing_information: [], risks: [] }), // confidence ngoai 0..1
    JSON.stringify({ summary: 'x', confidence: 0.5, missing_information: 'abc', risks: [] }), // sai kieu
    JSON.stringify({ summary: 'x', confidence: 0.5, missing_information: [], risks: [1, 2] }),
    JSON.stringify([{ summary: 'x' }]), // mang thay vi object
  ];
  for (const b of bad) assert.throws(() => s.reasoning.parse(b), /SchemaError|./, b.slice(0, 40));
});

test('sc4: actionPlan hop le, gioi han 3', () => {
  const out = s.actionPlan.parse(JSON.stringify({ actions: [{ tool: 'task.create', args: { objective: 'x' }, why: 'y' }] }));
  assert.equal(out.actions.length, 1);
  assert.equal(out.actions[0].tool, 'task.create');
  assert.throws(() => s.actionPlan.parse(JSON.stringify({ actions: [1, 2, 3, 4].map(() => ({ tool: 'a' })) })), 'qua 3 => nem');
});

test('sc5: actionPlan thieu tool / args sai kieu => nem', () => {
  assert.throws(() => s.actionPlan.parse(JSON.stringify({ actions: [{ args: {} }] })));
  assert.throws(() => s.actionPlan.parse(JSON.stringify({ actions: [{ tool: 'a', args: 'chuoi' }] })));
  assert.throws(() => s.actionPlan.parse(JSON.stringify({ actions: [{ tool: 'a' }, 'khong-phai-object'] })));
});

test('sc6: actionPlan cat ngan why va bo qua actions rong', () => {
  const out = s.actionPlan.parse(JSON.stringify({ actions: [{ tool: 'a', why: 'z'.repeat(900) }] }));
  assert.equal(out.actions[0].why.length, 300);
  assert.equal(out.actions[0].args.objective, undefined);
  assert.deepEqual(out.actions[0].args, {});
  assert.equal(s.actionPlan.parse('{"khong_co_actions":true}').actions.length, 0);
});

test('sc7: severity la bi ep ve medium, finding thieu code/message bi bo', () => {
  const out = s.findings.parse(JSON.stringify({ findings: [
    { code: 'A', severity: 'high', message: 'm' },
    { code: 'B', severity: 'khong-ton-tai', message: 'm' },
    { code: '', severity: 'high', message: 'm' },
    { code: 'C', severity: 'high' },
  ] }));
  assert.equal(out.findings.length, 2);
  assert.equal(out.findings[0].severity, 'high');
  assert.equal(out.findings[1].severity, 'medium', 'gia tri la => medium');
});test('sc8: parseJson tu choi rong / khong phai object', () => {
  assert.throws(() => s.parseJson(''));
  assert.throws(() => s.parseJson('   '));
  assert.throws(() => s.parseJson('123'));
  assert.throws(() => s.parseJson('"chuoi"'));
  assert.throws(() => s.parseJson('[]'));
  assert.deepEqual(s.parseJson('{"a":1}'), { a: 1 });
});
