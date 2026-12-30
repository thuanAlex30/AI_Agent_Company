'use strict';
// scope-guard.js — PHAM VI PHONG BAN cho AI (ABAC), kiem tra o SERVICE/ROUTE
// chu khong chi o router (§II.1, §II.4).
//
// Vi sao can: `requirePerm` chi tra loi "vai nay co quyen do khong" (RBAC).
// No KHONG biet ban ghi thuoc phong ban nao => doi ID tren URL la doc duoc du
// lieu phong ban khac (IDOR). Cac ham duoi day bo sung phan ABAC:
//   - resolve dept THAT cua ban ghi (resource_dept / cot dept_code),
//   - so voi pham vi cua nguoi xem (scope.js, FAIL-CLOSED),
//   - va tao dieu kien SQL cho danh sach (khong lay het roi loc o JS).
//
// V15.2 (FAIL-CLOSED): `dept_code IS NULL` KHONG phai la "du lieu cong khai".
// Mot ban ghi khong co phong ban chi duoc thay khi co BANG CHUNG ve quyen truy
// cap (nguoi xem la owner/assignee cua ban ghi do), khong phai cho moi nhan vien.

const { asNumericId } = require('../../common/db');
const { resolveScope, enforceDept } = require('../../common/scope');

/**
 * Kiem tra deptCode co nam trong pham vi nguoi dung. deptCode null/rong =>
 * FAIL-CLOSED (khong cho), tru khi nguoi dung co pham vi toan cuc.
 * @throws {AppError} 403
 */
function assertAiScope(user, deptCode, what = 'du lieu AI') {
  const s = resolveScope(user);
  if (s.allDepts) return true;
  if (!deptCode) {
    const { AppError } = require('../../common/errors');
    throw new AppError('FORBIDDEN', `Khong xac dinh duoc phong ban cua ${what}`, 403);
  }
  return enforceDept(user, deptCode, what);
}

/** Pham vi dang du lieu: { all, depts, inList, inParams }. */
function scopeParams(user) {
  const s = resolveScope(user);
  if (s.allDepts) return { all: true, depts: [], inList: null, inParams: [] };
  const depts = s.denied ? [] : (s.depts || []);
  return { all: false, depts, inList: depts.map(() => '?').join(','), inParams: depts.slice() };
}

/**
 * Dieu kien SQL cho mot cot phong ban. Nguoi dung pham vi toan cuc => 'TRUE'
 * (khong loc), nguoi dung bi tu choi pham vi => dieu kien luon sai (khong thay gi).
 *
 * `includeNull` MAC DINH FALSE. Chi bat khi cot do that su khong phai la pham vi
 * (vi du bang khong co phong ban) VA caller da co ly do chinh dang.
 * @returns {{sql:string, params:any[]}}
 */
function deptScopeWhere(user, { column = 'dept_code', includeNull = false } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  if (!p.depts.length) return { sql: 'FALSE', params: [] };
  return {
    sql: `(${includeNull ? `${column} IS NULL OR ` : ''}${column} IN (${p.inList}))`,
    params: p.inParams,
  };
}

/**
 * Dieu kien SQL cho bang task: pham vi phong ban HOAC viec cua chinh minh.
 *
 * FAIL-CLOSED: task khong co dept_code chi hien khi chinh nguoi xem la assignee.
 * Truoc day includeNull=true khien task "khong phong ban" hien cho MOI nhan vien.
 * @param {object} user
 * @param {{alias?:string, includeNull?:boolean}} [opts]
 */
function taskScopeWhere(user, { alias = 't', includeNull = false } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) return { sql: `${alias}.assignee_user = ?`, params: [uid] };
  return {
    sql: `(${alias}.assignee_user = ?${includeNull ? ` OR ${alias}.dept_code IS NULL` : ''} OR ${alias}.dept_code IN (${p.inList}))`,
    params: [uid, ...p.inParams],
  };
}

/**
 * Pham vi cho ai_fallback (bang KHONG co cot phong ban).
 * Bang chung quyen truy cap, theo thu tu:
 *   1. duoc giao xu ly            (f.assigned_user = nguoi xem)
 *   2. task cua phong ban         (task_id -> ai_tasks.dept_code)
 *   3. agent cua phong ban        (agent_key -> ai_agents.department)
 * Khong co mapping nao => KHONG hien (khong mac dinh la cong khai).
 */
function fallbackScopeWhere(user, { alias = 'f' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) return { sql: `${alias}.assigned_user = ?`, params: [uid] };
  return {
    sql: `(${alias}.assigned_user = ?
           OR EXISTS (SELECT 1 FROM ai_tasks _ft WHERE _ft.id=${alias}.task_id AND _ft.dept_code IN (${p.inList}))
           OR EXISTS (SELECT 1 FROM ai_agents _fa WHERE _fa.key=${alias}.agent_key AND _fa.department IN (${p.inList})))`,
    params: [uid, ...p.inParams, ...p.inParams],
  };
}

/**
 * Pham vi cho ai_actions: actor (delegated_user) hoac task/agent cua phong ban.
 * Hanh dong khong gan task/agent trong pham vi => chi nguoi duoc uy quyen thay.
 */
function actionScopeWhere(user, { alias = 'a' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) return { sql: `${alias}.delegated_user = ?`, params: [uid] };
  return {
    sql: `(${alias}.delegated_user = ?
           OR EXISTS (SELECT 1 FROM ai_tasks _at WHERE _at.id=${alias}.task_id AND _at.dept_code IN (${p.inList}))
           OR EXISTS (SELECT 1 FROM ai_agents _aa WHERE _aa.key=${alias}.agent_key AND _aa.department IN (${p.inList})))`,
    params: [uid, ...p.inParams, ...p.inParams],
  };
}

/**
 * Pham vi cho ai_plans. Plan khong co phong ban chi duoc thay khi nguoi xem la
 * assignee cua task thuoc plan do (co bang chung), khong phai "cong khai".
 */
function planScopeWhere(user, { alias = 'p' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) {
    return { sql: `(${alias}.dept_code IS NULL AND EXISTS (SELECT 1 FROM ai_tasks _pt WHERE _pt.plan_id=${alias}.id AND _pt.assignee_user=?))`, params: [uid] };
  }
  return {
    sql: `(${alias}.dept_code IN (${p.inList})
           OR (${alias}.dept_code IS NULL AND EXISTS (SELECT 1 FROM ai_tasks _pt WHERE _pt.plan_id=${alias}.id AND _pt.assignee_user=?)))`,
    params: [...p.inParams, uid],
  };
}

/**
 * Pham vi cho ai_decisions. Decision khong phong ban chi hien cho owner cua no.
 */
function decisionScopeWhere(user, { alias = 'd' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) return { sql: `(${alias}.dept_code IS NULL AND ${alias}.owner_user = ?)`, params: [uid] };
  return {
    sql: `(${alias}.dept_code IN (${p.inList}) OR (${alias}.dept_code IS NULL AND ${alias}.owner_user = ?))`,
    params: [...p.inParams, uid],
  };
}

/**
 * Pham vi cho ai_findings: dept cua finding, hoac dept cua plan/decision lien ket.
 * Finding khong xac dinh duoc phong ban => khong hien.
 */
function findingScopeWhere(user, { alias = 'f' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  if (!p.depts.length) return { sql: 'FALSE', params: [] };
  const inl = p.inList;
  return {
    sql: `(${alias}.dept_code IN (${inl})
           OR EXISTS (SELECT 1 FROM ai_plans _fp WHERE _fp.id=${alias}.plan_id AND _fp.dept_code IN (${inl}))
           OR EXISTS (SELECT 1 FROM ai_decisions _fd WHERE _fd.id=${alias}.decision_id AND _fd.dept_code IN (${inl})))`,
    params: [...p.inParams, ...p.inParams, ...p.inParams],
  };
}

/**
 * Pham vi cho ai_objectives: dept cua muc tieu, hoac owner cua muc tieu.
 */
function objectiveScopeWhere(user, { alias = 'o' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) return { sql: `(${alias}.dept_code IS NULL AND ${alias}.owner_user = ?)`, params: [uid] };
  return {
    sql: `(${alias}.dept_code IN (${p.inList}) OR (${alias}.dept_code IS NULL AND ${alias}.owner_user = ?))`,
    params: [...p.inParams, uid],
  };
}

/**
 * Pham vi cho ai_learnings: dept cua learning, hoac dept cua task/plan lien ket.
 * Learning khong xac dinh duoc phong ban => chi nguoi tao task (assignee) thay.
 */
function learningScopeWhere(user, { alias = 'l' } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = asNumericId(user?.id) ?? -1;
  if (!p.depts.length) {
    return { sql: `EXISTS (SELECT 1 FROM ai_tasks _lt WHERE _lt.id=${alias}.task_id AND _lt.assignee_user=?)`, params: [uid] };
  }
  const inl = p.inList;
  return {
    sql: `(${alias}.dept_code IN (${inl})
           OR EXISTS (SELECT 1 FROM ai_tasks _lt WHERE _lt.id=${alias}.task_id AND (_lt.dept_code IN (${inl}) OR _lt.assignee_user=?))
           OR EXISTS (SELECT 1 FROM ai_plans _lp WHERE _lp.id=COALESCE(${alias}.plan_id, (SELECT _l2.plan_id FROM ai_tasks _l2 WHERE _l2.id=${alias}.task_id)) AND _lp.dept_code IN (${inl})))`,
    params: [...p.inParams, ...p.inParams, uid, ...p.inParams],
  };
}

/**
 * Agent dung chung cap doanh nghiep (khong thuoc rieng 1 phong ban):
 * chi hien METADATA VAN HANH co ban cho phong ban khac, khong hien budget /
 * heartbeat (thong tin noi bo).
 */
const SHARED_AGENT_KEYS = new Set(['orchestrator']);

/**
 * Muc do truy cap 1 agent: 'full' | 'summary' | 'none'.
 * - owner/ceo (hoac vai toan cuc) => full
 * - agent thuoc phong ban cua nguoi xem => full
 * - agent dung chung => summary
 * - con lai => none (FAIL-CLOSED, khong dua vao ten role tu client)
 */
function agentAccess(user, agent) {
  const p = scopeParams(user);
  if (p.all) return 'full';
  if (!agent) return 'none';
  const dept = agent.dept || agent.department || null;
  if (dept && p.depts.includes(String(dept))) return 'full';
  if (SHARED_AGENT_KEYS.has(String(agent.key))) return 'summary';
  return 'none';
}

/** Kiem tra 1 agent co thuoc pham vi phong ban nguoi dung khong. */
function canAccessAgent(user, agent) {
  return agentAccess(user, agent) !== 'none';
}

/** An bot thong tin noi bo cua agent ngoai pham vi (summary). */
function redactAgentStatus(user, a) {
  if (!a) return a;
  const level = agentAccess(user, a);
  if (level === 'full') return { ...a, visibility: 'full' };
  if (level === 'none') return null;
  return {
    key: a.key, name: a.name, dept: a.dept, modelTier: a.modelTier,
    status: a.status, circuit_state: a.circuit_state,
    last_heartbeat_at: null, budget: null, mission: null,
    visibility: 'summary',
  };
}

/** Loc + redact danh sach agent status theo pham vi nguoi xem. */
function filterAgentStatus(user, list) {
  if (!Array.isArray(list)) return [];
  return list.map((a) => redactAgentStatus(user, a)).filter(Boolean);
}

module.exports = {
  assertAiScope, scopeParams, deptScopeWhere, taskScopeWhere,
  fallbackScopeWhere, actionScopeWhere, planScopeWhere, decisionScopeWhere,
  findingScopeWhere, objectiveScopeWhere, learningScopeWhere,
  agentAccess, canAccessAgent, redactAgentStatus, filterAgentStatus, SHARED_AGENT_KEYS,
};
