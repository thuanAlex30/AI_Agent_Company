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

const { resolveScope, canAccessDept, enforceDept } = require('../../common/scope');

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
 * @param {object} user
 * @param {{alias?:string, includeNull?:boolean}} [opts]
 */
function taskScopeWhere(user, { alias = 't', includeNull = true } = {}) {
  const p = scopeParams(user);
  if (p.all) return { sql: 'TRUE', params: [] };
  const uid = Number(user && user.id) || -1;
  if (!p.depts.length) return { sql: `${alias}.assignee_user = ?`, params: [uid] };
  return {
    sql: `(${alias}.assignee_user = ? OR ${includeNull ? `${alias}.dept_code IS NULL OR ` : ''}${alias}.dept_code IN (${p.inList}))`,
    params: [uid, ...p.inParams],
  };
}

/** Kiem tra 1 agent co thuoc pham vi phong ban nguoi dung khong. */
function canAccessAgent(user, agent) {
  if (!agent || !agent.dept) return true;
  return canAccessDept(user, agent.dept);
}

module.exports = { assertAiScope, scopeParams, deptScopeWhere, taskScopeWhere, canAccessAgent };
