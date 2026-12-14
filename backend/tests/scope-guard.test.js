// scope-guard.test.js — ABAC cho AI (backend/src/modules/ai/scope-guard.js).
//
// File scope-guard.js da duoc sua o v15.2 (FAIL-CLOSED cho dept_code NULL) nhung
// CHUA co test. Cac case duoi day suy ra tu chinh code:
//   - Vai toan cuc (owner/ceo) => allDepts, thay moi thu.
//   - Vai theo khoi (manager...) => phong ban cua minh + cay con.
//   - Khong co dept_code => DENIED (fail-closed), khong duoc coi la "cong khai".
//   - Agent dung chung (orchestrator) => chi 'summary'; agent ngoai pham vi => 'none'.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const sg = require('../src/modules/ai/scope-guard');

const owner = { id: 1, role: 'owner', dept_code: 'ceo' };
const ceo = { id: 2, role: 'ceo', dept_code: 'ceo' };
const salesMgr = { id: 3, role: 'manager', dept_code: 'sales' };
const salesStaff = { id: 4, role: 'staff', dept_code: 'sales' };
const noDept = { id: 5, role: 'staff', dept_code: null };

test('sg1: owner/ceo thay toan doanh nghiep', () => {
  assert.equal(sg.assertAiScope(owner, 'finance'), true);
  assert.equal(sg.assertAiScope(ceo, 'hr'), true);
  assert.equal(sg.scopeParams(owner).all, true);
  assert.equal(sg.deptScopeWhere(owner).sql, 'TRUE');
});

test('sg2: trong pham vi => cho, ngoai pham vi => 403', () => {
  assert.equal(sg.assertAiScope(salesMgr, 'sales'), true);
  assert.throws(() => sg.assertAiScope(salesMgr, 'finance'), (e) => e.status === 403);
  assert.throws(() => sg.assertAiScope(salesStaff, 'hr'), (e) => e.status === 403);
});

test('sg3: dept_code NULL la FAIL-CLOSED (v15.2) - khong phai du lieu cong khai', () => {
  // manager van co scope, nhung ban ghi khong co phong ban => tu choi.
  assert.throws(() => sg.assertAiScope(salesMgr, null), (e) => e.status === 403);
  assert.throws(() => sg.assertAiScope(salesMgr, ''), (e) => e.status === 403);
  // Ngoai le duy nhat: vai toan cuc.
  assert.equal(sg.assertAiScope(owner, null), true);
});

test('sg4: user khong co dept_code => denied, loc ra rong (khong thay gi)', () => {
  const p = sg.scopeParams(noDept);
  assert.equal(p.all, false);
  assert.deepEqual(p.depts, []);
  assert.equal(sg.deptScopeWhere(noDept).sql, 'FALSE');
  assert.throws(() => sg.assertAiScope(noDept, 'sales'), (e) => e.status === 403);
});

test('sg5: deptScopeWhere dung placeholder dung so phong ban (khong noi chuoi)', () => {
  const w = sg.deptScopeWhere(salesMgr);
  const n = sg.scopeParams(salesMgr).depts.length;
  assert.equal((w.sql.match(/\?/g) || []).length, n);
  assert.equal(w.params.length, n);
  assert.ok(/dept_code IN \(/.test(w.sql));
  // includeNull phai la CHON CHU DONG, khong phai mac dinh.
  assert.ok(!/IS NULL/.test(w.sql), 'mac dinh khong duoc includeNull');
  assert.ok(/dept_code IS NULL OR/.test(sg.deptScopeWhere(salesMgr, { includeNull: true }).sql));
});

test('sg6: taskScopeWhere - task khong phong ban chi hien cho assignee', () => {
  const w = sg.taskScopeWhere(salesStaff);
  assert.equal(w.params[0], salesStaff.id, 'tham so dau la chinh nguoi xem');
  assert.ok(!/IS NULL/.test(w.sql), 'mac dinh khong mo task NULL cho moi nguoi');
  assert.ok(/IS NULL/.test(sg.taskScopeWhere(salesStaff, { includeNull: true }).sql));
  // Nguoi khong co phong ban: chi task cua chinh minh.
  assert.equal(sg.taskScopeWhere(noDept).sql, 't.assignee_user = ?');
});

test('sg7: agentAccess - owner/ceo full, agent dung chung summary, ngoai pham vi none', () => {
  assert.equal(sg.agentAccess(owner, { key: 'sales', dept: 'sales' }), 'full');
  assert.equal(sg.agentAccess(salesMgr, { key: 'sales', dept: 'sales' }), 'full');
  assert.equal(sg.agentAccess(salesMgr, { key: 'finance', dept: 'finance' }), 'none');
  assert.equal(sg.agentAccess(salesMgr, { key: 'orchestrator', dept: 'ceo' }), 'summary');
  assert.equal(sg.agentAccess(salesMgr, null), 'none');
  assert.equal(sg.canAccessAgent(salesMgr, { key: 'finance', dept: 'finance' }), false);
});

test('sg8: redactAgentStatus an thong tin noi bo khi chi co summary', () => {
  const agent = { key: 'orchestrator', name: 'Central', dept: 'ceo', budget: 999, mission: 'secret', last_heartbeat_at: 'x', status: 'ok' };
  const full = sg.redactAgentStatus(owner, agent);
  assert.equal(full.visibility, 'full');
  assert.equal(full.budget, 999);

  const sum = sg.redactAgentStatus(salesMgr, agent);
  assert.equal(sum.visibility, 'summary');
  assert.equal(sum.budget, null, 'budget bi an');
  assert.equal(sum.mission, null, 'mission bi an');
  assert.equal(sum.last_heartbeat_at, null, 'heartbeat bi an');

  assert.equal(sg.redactAgentStatus(salesMgr, { key: 'finance', dept: 'finance' }), null);
  assert.deepEqual(sg.filterAgentStatus(salesMgr, [agent, { key: 'finance', dept: 'finance' }]).length, 1);
});

test('sg9: fallbackScopeWhere - bang khong dept phai co bang chung quyen truy cap', () => {
  const w = sg.fallbackScopeWhere(salesStaff);
  assert.ok(/assigned_user = \?/.test(w.sql), 'uu tien nguoi duoc giao');
  assert.ok(/ai_tasks/.test(w.sql) && /ai_agents/.test(w.sql), 'co mapping task/agent cua phong ban');
  // Khong co mapping nao => FALSE cho user khong phong ban (tru nhanh assigned_user).
  const no = sg.fallbackScopeWhere(noDept);
  assert.equal(no.sql, 'f.assigned_user = ?');
  assert.deepEqual(no.params, [noDept.id]);
});

test('sg10: learningScopeWhere - scope rong thi chi thay learning cua task minh lam', () => {
  const w = sg.learningScopeWhere(noDept);
  assert.ok(/ai_tasks/.test(w.sql) && /assignee_user=\?/.test(w.sql));
  assert.deepEqual(w.params, [noDept.id]);
  assert.equal(sg.learningScopeWhere(owner).sql, 'TRUE');
});
