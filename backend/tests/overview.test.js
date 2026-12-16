const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const ov = require('../src/modules/governance/overview');

const KEYS12 = ['ceo', 'sales', 'marketing', 'cskh', 'ops', 'supply', 'finance', 'hr', 'it', 'legal', 'qa', 'product'];

test('ov1: du 12 keys + suggestions RACI dung voi du lieu that', async () => {
  const data = await ov.getOverview(null);
  for (const k of KEYS12) assert.ok(data[k] !== undefined, 'thieu khoi ' + k);
  // P0-05: khong duoc dem cho du 5. So viec = dung so dieu kien THAT dang bat.
  const expected = [
    Number(data.finance?.ar_overdue || 0) > 0,
    Number(data.ops?.stock_low || 0) > 0,
    Number(data.cskh?.sla_breach || 0) > 0,
    Number(data.ceo?.approvals_pending || 0) > 0,
    Number(data.marketing?.leads || 0) > 0,
  ].filter(Boolean).length;
  assert.equal(data.agent_suggestion.length, Math.min(expected, 5), 'so suggestion phai bang so dieu kien that');
  assert.ok(data.agent_suggestion.length <= 5);
  for (const s of data.agent_suggestion) {
    assert.ok(s.title && s.why && s.api && s.deadline);
    assert.ok(s.raci && s.raci.R && s.raci.A, 'suggestion thieu RACI');
  }
});

test('ov2: drop 1 bang skill loi khong sap overview', async () => {
  const { run } = require('../src/common/db');
  await run('ALTER TABLE product_features RENAME TO product_features_bak');
  try {
    const data = await ov.getOverview(null);
    assert.ok(data.product && data.product.status === 'error', 'khoi loi phai tra error, khong throw');
    assert.ok(data.sales && data.sales.revenue30d !== undefined, 'khoi khac van song');
  } finally {
    await run('ALTER TABLE product_features_bak RENAME TO product_features');
  }
});

test('ov3: brief doc 2 phut (<400 tu, liet ke dung so viec that)', async () => {
  const data = await ov.getOverview(null);
  const md = ov.dailyBrief(data);
  const words = md.split(/\s+/).length;
  assert.ok(words < 400, 'brief phai gon, thay ' + words + ' tu');
  // Tieu de phai ghi DUNG so viec co trong danh sach (khong bia "5 viec" khi it hon).
  const n = (data.agent_suggestion || []).length;
  assert.ok(md.includes(`## Viec hom nay (${n})`), 'brief phai ghi dung so viec: ' + n);
  const jobs = (md.match(/^\d+\. /gm) || []).length;
  assert.equal(jobs, n, 'so dong viec trong brief phai khop');
});
