'use strict';
// worker.js — EXECUTE/VERIFY cua vong lap dieu hanh: task da giao duoc THUC THI
// qua Tool Execution Gateway roi XAC MINH tu du lieu that truoc khi dong.
//
// Danh tinh thuc thi (P0-04) — khong bao gio do model tu dat:
//   - Uu tien nguoi duoc uy quyen cua task (`assignee_user` = delegated identity):
//     quyen RBAC, pham vi va han muc deu la cua NGUOI do.
//   - Neu task chi co agent (khong co nguoi uy quyen) => AI KHONG tu mo quyen:
//     mo hang doi nguoi (ai_fallback) de nguoi co tham quyen thuc thi, task giu nguyen.
//   - Bien moi truong AI_EXECUTOR_USER chi duoc dung khi QUAN TRI he thong cau hinh
//     tuong minh (van qua day du policy: RBAC, pham vi, han muc, Level 3).
//
// Khong: khong danh dau task 'completed' khi chua xac minh; khong chay lai hanh
// dong da thuc thi (gateway idempotent theo key); khong tu tang muc tu chu.

const db = require('../../common/db');
const logger = require('../../common/logger');
const gateway = require('./gateway');
const tasks = require('./tasks');

const RUNNABLE = "('assigned','accepted','in_progress')";

function parseInstructions(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

/** Nguoi uy quyen thuc thi cho task (khong bao gio lay tu payload do AI sinh). */
async function executorFor(task) {
  if (task.assignee_user) {
    const u = await db.get('SELECT id, username, role, employee_code, account_status FROM users WHERE id=?', [task.assignee_user]);
    if (u && String(u.account_status || 'active') === 'active') {
      const emp = u.employee_code ? await db.get('SELECT dept_code FROM employees WHERE code=?', [u.employee_code]) : null;
      return { id: u.id, username: u.username, role: u.role, dept_code: emp ? emp.dept_code : null };
    }
  }
  const configured = Number(process.env.AI_EXECUTOR_USER || 0);
  if (Number.isInteger(configured) && configured > 0) {
    const u = await db.get('SELECT id, username, role, employee_code, account_status FROM users WHERE id=?', [configured]);
    if (u && String(u.account_status || 'active') === 'active') {
      const emp = u.employee_code ? await db.get('SELECT dept_code FROM employees WHERE code=?', [u.employee_code]) : null;
      return { id: u.id, username: u.username, role: u.role, dept_code: emp ? emp.dept_code : null };
    }
  }
  return null;
}

/** Da co muc fallback dang mo cho task nay chua (chong mo trung khi quet lap lai). */
async function hasOpenFallback(taskId) {
  const row = await db.get("SELECT id FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over') LIMIT 1", [taskId]);
  return !!row;
}

/**
 * Thuc thi 1 task. Tra {task_id, code, status, action_id?, verification?, reason?}.
 */
async function runTask(task) {
  const ins = parseInstructions(task.instructions);
  const tool = ins && ins.tool ? String(ins.tool) : null;
  const args = (ins && ins.args && typeof ins.args === 'object') ? ins.args : {};

  // Task khong mang hanh dong cu the (viec phan tich / con nguoi xu ly):
  // khong doan bua, khong dong.
  if (!tool) return { task_id: task.id, code: task.code, status: 'skipped', reason: 'task khong co tool de thuc thi' };

  const actor = await executorFor(task);
  if (!actor) {
    // Khong co danh tinh uy quyen => KHONG tu mo quyen. Chuyen cho nguoi.
    if (!(await hasOpenFallback(task.id))) {
      await db.tx(async (c) => {
        await c.run(
          "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,'high','open',?)",
          [task.id, task.assignee_agent, `Can nguoi co tham quyen thuc thi ${tool} (task ${task.code})`,
            JSON.stringify({ tool, args, need: 'delegated_identity' }).slice(0, 3000)]
        );
      });
    }
    return { task_id: task.id, code: task.code, status: 'needs_human', reason: 'thieu danh tinh uy quyen' };
  }

  // Task dang mo => bat dau lam viec (state machine: assigned/accepted -> in_progress).
  if (task.status !== 'in_progress') {
    task = await tasks.transition(db, task.id, 'in_progress', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: `worker bat dau: ${tool}`,
    });
  }

  const out = await gateway.execute({
    agentKey: task.assignee_agent || 'orchestrator',
    tool,
    args,
    taskId: task.id,
    actor,
    idempotencyKey: `task:${task.id}:${tool}`,
  });

  if (!out.ok) {
    // Bi chan boi policy / can nguoi: KHONG danh dau that bai gia, de hang doi nguoi.
    return { task_id: task.id, code: task.code, status: out.status, reason: out.reason };
  }

  // VERIFY: bang chung doc lai tu DB (gateway.verifyEntity), khong tin output tool.
  const verified = out.verification ? out.verification.verified === true : null;
  if (verified === true) {
    await tasks.transition(db, task.id, 'verification_pending', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: 'da thuc thi, cho xac minh',
    });
    const done = await tasks.transition(db, task.id, 'completed', {
      actor: task.assignee_agent || 'orchestrator', actorType: 'ai', note: 'xac minh tu DB: ban ghi ton tai',
      verification: {
        verified: true, by: 'gateway.verifyEntity', action_id: out.actionId,
        entity: out.verification.entity, entity_id: out.verification.id, at: new Date().toISOString(),
      },
    });
    await db.run(
      'INSERT INTO ai_learnings(plan_id,task_id,outcome,actual,notes) VALUES(?,?,?,?,?)',
      [task.plan_id || null, task.id, 'success', JSON.stringify({ action_id: out.actionId, verified: true }).slice(0, 4000),
        `Hoan thanh ${tool} va xac minh tu DB`]
    );
    return { task_id: task.id, code: task.code, status: done.status, action_id: out.actionId, verification: 'db' };
  }

  // Da thuc thi nhung chua co bang chung doc lai duoc => de nguoi xac minh.
  await tasks.transition(db, task.id, 'verification_pending', {
    actor: task.assignee_agent || 'orchestrator', actorType: 'ai',
    note: verified === false ? 'canh bao: khong tim thay ban ghi sau thuc thi' : 'tool khong tra ve doi tuong de xac minh',
  });
  return { task_id: task.id, code: task.code, status: 'verification_pending', action_id: out.actionId, verification: verified };
}

/** 1 vong: chay toi da `limit` task dang mo (goi tu cron hoac API). */
async function runOnce({ limit = 10 } = {}) {
  const rows = await db.query(
    `SELECT * FROM ai_tasks WHERE status IN ${RUNNABLE} AND assignee_agent IS NOT NULL
      ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, id
      LIMIT ${Math.min(Math.max(Number(limit) || 10, 1), 50)}`
  );
  const results = [];
  for (const t of rows) {
    try {
      results.push(await runTask(t));
    } catch (e) {
      logger.error('ai task worker fail', { task: t.id, msg: String(e.message).slice(0, 300) });
      results.push({ task_id: t.id, code: t.code, status: 'error', reason: String(e.message).slice(0, 200) });
    }
  }
  return { claimed: rows.length, results };
}

module.exports = { runOnce, runTask, executorFor, parseInstructions };
