// l8-revenue-single-source.test.js — [L8] doanh thu 1 nguon dinh nghia.
//
// Truoc fix: agent_svc/overview.js va route /sales/kpi tu viet dieu kien
// "status NOT IN ('cancelled','refunded','draft')" => don pending_approval van
// duoc tinh la doanh thu, lech voi /api/finance/kpis va overview ERP.
// Sau fix: tat ca dung APPROVED_REVENUE_SQL (agent_svc co ban sao dong nhat,
// verify.js kiem tra 2 chuoi GIONG HET nhau).
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const fs = require('fs');
const path = require('path');
const { query } = require('../src/common/db');
const salesService = require('../src/modules/sales/service');

const ROOT = path.join(__dirname, '..');

test('l8a: APPROVED_REVENUE_SQL loai don pending_approval', async () => {
  const sql = salesService.APPROVED_REVENUE_SQL;
  assert.ok(/pending_approval/.test(sql), 'dinh nghia phai loai pending_approval');
  const rows = await query(`SELECT status, fulfillment_status FROM orders WHERE ${sql}`);
  assert.equal(rows.some((r) => r.fulfillment_status === 'pending_approval'), false, 'khong co don pending_approval trong doanh thu');
  assert.equal(rows.some((r) => r.status === 'pending_approval'), false, 'khong co dong status cu pending_approval');
});

test('l8b: agent_svc dung CUNG dinh nghia (khong tu viet)', async () => {
  const agentOverview = fs.readFileSync(path.join(ROOT, '..', 'agent_svc', 'src', 'overview.js'), 'utf8');
  assert.equal(/NOT IN \('cancelled','refunded','draft'\)/.test(agentOverview), false,
    'agent_svc khong duoc tu viet dieu kien doanh thu rieng');
  assert.ok(/APPROVED_REVENUE_SQL/.test(agentOverview), 'agent_svc phai dung dinh nghia chung');
  const agentRevenue = require('../../agent_svc/src/revenue').APPROVED_REVENUE_SQL;
  assert.equal(agentRevenue, salesService.APPROVED_REVENUE_SQL, 'dinh nghia agent_svc phai GIONG backend');
});

test('l8c: route /sales/kpi dung dinh nghia chung', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'sales.js'), 'utf8');
  assert.equal(/o\.status NOT IN \('cancelled','refunded','draft'\)/.test(src), false,
    'route sales khong duoc tu viet dieu kien doanh thu rieng');
  assert.ok(/APPROVED_REVENUE_SQL/.test(src), 'route sales phai dung APPROVED_REVENUE_SQL');
});
