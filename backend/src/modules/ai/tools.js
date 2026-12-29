'use strict';
// tools.js — TOOL REGISTRY: cau noi giua tri tue AI va nghiep vu THAT.
//
// Nguyen tac (§IV):
//   - Agent KHONG sinh SQL roi chay. Moi tool la 1 ham nghiep vu co schema
//     input/output ro rang, goi qua backend business service hien co.
//   - Khong tool nao nhan `actor`/`role`/`permission` tu prompt: `ctx.actor` do
//     route (da xac thuc) truyen vao, `ctx.agentKey` do he thong gan.
//   - Moi tool co the ghi -> chay trong transaction do gateway mo, va gateway
//     ghi ai_actions CUNG transaction (bang chung khong the tach).
//   - Tool doc: chi doc trong pham vi phong ban cua nguoi yeu cau (scope.js).

const { AppError } = require('../../common/errors');
const { asNumericId } = require('../../common/db');
const { reqIntPos } = require('../../common/validate');

function validateArguments(args) {
  const invalid = () => { throw new AppError('VALIDATION', 'Tham so tool khong hop le', 400); };
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid();
  for (const key of ['actor', 'role', 'permissions', 'delegated_user', 'self_requested', 'fence', 'claim_generation', 'claimed_by', 'verification', 'verified']) {
    if (Object.hasOwn(args, key)) invalid();
  }
  function check(value, depth) {
    if (depth > 16) invalid();
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value) && value.length > 500) invalid();
    for (const [key, child] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) invalid();
      check(child, depth + 1);
    }
  }
  check(args, 0);
  for (const key of ['id','task_id','user_id','assignee_user','debt_id','supplier_id','order_id','approval_id','parent_task_id','plan_id']) {
    if (args[key] != null && !Number.isSafeInteger(asNumericId(args[key]))) invalid();
  }
  if (args.user_ids != null && (!Array.isArray(args.user_ids) || args.user_ids.length > 100 ||
      args.user_ids.some((id) => !Number.isSafeInteger(asNumericId(id))))) invalid();
}

/** Kiem tra tham so so don gian (khong them dependency schema). */
function reqStr(v, name, max = 2000) {
  const s = v == null ? '' : String(v).trim();
  if (!s) throw new AppError('VALIDATION', `Thieu ${name}`, 400);
  return s.slice(0, max);
}
function optStr(v, max = 2000) { return v == null || v === '' ? null : String(v).slice(0, max); }

// An executable instruction will run under assignee_user (or the configured
// service account). A tool may not select a more privileged executor.
function checkDelegation(ctx, instructions, assignee, level) {
  let parsed = instructions;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return; } // Free text is for human review.
  }
  if (parsed?.tool && (parsed.tool === 'task.create' || String(assignee ?? '') !== String(ctx.actor.id)
      || !Number.isInteger(Number(level)) || Number(level) < 1 || Number(level) > ctx.level)) {
    throw new AppError('FORBIDDEN', 'Khong duoc tu uy quyen thuc thi cho danh tinh khac hoac nang muc tu chu', 403);
  }
}

/**
 * TOOLS: ten -> { run(ctx, args) }.
 * ctx = { conn, actor, agentKey, taskId, level, args }
 * Tra ve { output, entity: { type, id }, verify? }
 */
const TOOLS = {
  // ---------------- DOC ----------------
  'overview.read': {
    async run(ctx) {
      const ov = require('../governance/overview');
      // Scope theo nguoi yeu cau: khong ai doc toan bo cong ty ngoai scope.
      const data = await ov.getOverview(ctx.conn || null, ctx.actor);
      return { output: data, entity: { type: 'overview', id: null } };
    },
  },
  'agent.status': {
    async run(ctx) {
      return { output: await require('./orchestrator').agentStatus(ctx.conn, ctx.actor), entity: { type: 'ai_agents', id: null } };
    },
  },
  'task.list': {
    async run(ctx, args) {
      const { resolveScope, enforceDept } = require('../../common/scope');
      const s = resolveScope(ctx.actor);
      // Khong duoc doc task toan cong ty khi khong co quyen toan cuc.
      if (args.dept_code) enforceDept(ctx.actor, args.dept_code, 'dept_code');
      if (args.assignee_user && Number(args.assignee_user) !== Number(ctx.actor?.id) && !s.allDepts) {
        throw new AppError('FORBIDDEN', 'Chi duoc xem task cua chinh minh', 403);
      }
      const rows = await require('./tasks').listTasks(ctx.conn, {
        status: optStr(args.status, 40), dept_code: optStr(args.dept_code, 40),
        assignee_user: args.assignee_user || null, assignee_agent: optStr(args.assignee_agent, 40),
        limit: args.limit || 100, actor: ctx.actor,
      });
      return { output: rows, entity: { type: 'ai_tasks', id: null } };
    },
  },
  'event.list': {
    async run(ctx, args) {
      const { deptScopeWhere } = require('./scope-guard');
      const status = optStr(args.status, 20);
      const lim = Math.min(Math.max(Number(args.limit) || 50, 1), 200);
      const cond = deptScopeWhere(ctx.actor);
      const rows = await ctx.conn.query(
        `SELECT * FROM ai_events WHERE (?::text IS NULL OR status=?::text) AND ${cond.sql} ORDER BY id DESC LIMIT ${lim}`,
        [status, status, ...cond.params]);
      return { output: rows, entity: { type: 'ai_events', id: null } };
    },
  },
  // Xac minh 1 don: da tru kho, co van don, co cong no, ticket, da thu tien.
  // DUNG LAM verification_method cho task don hang => task chi 'completed' khi
  // du lieu THAT trong DB thoa (worker khong tin output do AI tu khai).
  'order.check_fulfillment': {
    async args_schema() { return { order_id: 'number>0' }; },
    async run(ctx, args) {
      const orderId = Number(args.order_id);
      if (!Number.isInteger(orderId) || orderId <= 0) throw new AppError('VALIDATION', 'order_id khong hop le', 400);
      const { canAccessDept } = require('../../common/scope');
      const order = await ctx.conn.get(
        'SELECT o.id, o.code, rd.dept_code FROM orders o LEFT JOIN resource_dept rd ON rd.table_name=? AND rd.record_id=o.id WHERE o.id=?',
        ['orders', orderId]);
      if (!order) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
      // Khong duoc xem don ngoai pham vi phong ban cua nguoi yeu cau.
      if (!canAccessDept(ctx.actor, order.dept_code)) {
        throw new AppError('FORBIDDEN', `Don ${order.code} thuoc phong ban ngoai pham vi`, 403);
      }
      const st = await require('./order-playbook').checkFulfillment(ctx.conn, orderId);
      return {
        output: st,
        entity: { type: 'orders', id: orderId },
        // verify: true chi khi khong con buoc nao thieu => gateway.verifyEntity dat.
        verify: st.ok === true,
      };
    },
  },

  // V17.5: doc QUYET DINH phe duyet that (khong dung fulfillment check).
  // Chi doc, khong cho AI tu duyet, gioi han theo dept scope cua actor.
  'approval.verify_decision': {
    async args_schema() { return { order_id: 'number>0' }; },
    async run(ctx, args) {
      const orderId = Number(args.order_id);
      if (!Number.isInteger(orderId) || orderId <= 0) throw new AppError('VALIDATION', 'order_id khong hop le', 400);
      const { canAccessDept } = require('../../common/scope');
      const order = await ctx.conn.get(
        'SELECT o.id, o.code, rd.dept_code FROM orders o LEFT JOIN resource_dept rd ON rd.table_name=? AND rd.record_id=o.id WHERE o.id=?',
        ['orders', orderId]);
      if (!order) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
      if (!canAccessDept(ctx.actor, order.dept_code)) {
        throw new AppError('FORBIDDEN', `Don ${order.code} thuoc phong ban ngoai pham vi`, 403);
      }
      const r = await require('./order-playbook').verifyOrderApproval(ctx.conn, orderId);
      return { output: r, entity: { type: 'orders', id: orderId }, verify: r.verified === true };
    },
  },

  // ---------------- DIEU PHOI / VIEV VIEC (Level 1) ----------------
  'task.create': {
    async run(ctx, args) {
      const { canAccessDept, enforceDept } = require('../../common/scope');
      const dept = optStr(args.dept_code, 40);
      // Khong duoc tao viec ngoai pham vi phong ban minh dieu phoi.
      if (dept) enforceDept(ctx.actor, dept, 'dept_code');
      // Giao cho nguoi khac phai trong cung pham vi va la tai khoan that.
      const assigneeUser = args.assignee_user ? Number(args.assignee_user) : null;
      checkDelegation(ctx, args.instructions, assigneeUser, args.autonomy_level ?? 1);
      if (args.parent_task_id != null) {
        if (ctx.taskId != null && String(args.parent_task_id) !== String(ctx.taskId)) {
          throw new AppError('CONFLICT', 'Task cha khong khop', 409);
        }
        const parent = await ctx.conn.get('SELECT dept_code, status FROM ai_tasks WHERE id=? FOR SHARE', [args.parent_task_id]);
        if (!parent || !['assigned', 'accepted', 'in_progress'].includes(parent.status)) {
          throw new AppError('CONFLICT', 'Task cha khong con mo', 409);
        }
        enforceDept(ctx.actor, parent.dept_code, 'ai_tasks');
      }
      if (args.plan_id != null) {
        const plan = await ctx.conn.get('SELECT dept_code,status FROM ai_plans WHERE id=? FOR SHARE', [args.plan_id]);
        if (!plan || !['proposed', 'running', 'needs_human'].includes(plan.status)) {
          throw new AppError('CONFLICT', 'Ke hoach khong con mo', 409);
        }
        enforceDept(ctx.actor, plan.dept_code, 'ai_plans');
      }
      if (assigneeUser) {
        const u = await ctx.conn.get('SELECT u.id, u.role, u.account_status, e.dept_code FROM users u LEFT JOIN employees e ON e.code=u.employee_code WHERE u.id=?', [assigneeUser]);
        if (!u) throw new AppError('VALIDATION', 'assignee_user khong ton tai', 400);
        if (String(u.account_status || 'active') !== 'active') throw new AppError('VALIDATION', 'assignee_user khong hoat dong', 400);
        if (String(u.id) !== String(ctx.actor.id) && !canAccessDept(ctx.actor, u.dept_code)) {
          throw new AppError('FORBIDDEN', `Khong duoc giao viec cho nhan su phong ban ${u.dept_code}`, 403);
        }
      }
      const t = await require('./tasks').createTask(ctx.conn, {
        objective: reqStr(args.objective, 'objective'),
        dept_code: dept,
        assignee_agent: optStr(args.assignee_agent, 40),
        assignee_user: assigneeUser,
        priority: args.priority || 'normal',
        due_at: args.due_at || null,
        plan_id: args.plan_id || ctx.planId || null,
        parent_task_id: ctx.taskId || args.parent_task_id || null,
        source: args.source || 'plan',
        instructions: args.instructions ?? null,
        autonomy_level: Number(args.autonomy_level || 1),
        requires_verification: true,
        verification_method: optStr(args.verification_method, 200),
        // Manual requests are already deduplicated by the gateway. A model
        // supplied inner key must not retrieve an unrelated task's payload.
        idempotency_key: ctx.taskId ? `task:${ctx.taskId}:child` : null,
        created_by_agent: ctx.agentKey,
      });
      return { output: t, entity: { type: 'ai_tasks', id: t.id } };
    },
  },
  'task.assign': {
    async run(ctx, args) {
      const taskId = Number(args.task_id);
      if (taskId === Number(ctx.taskId) || (!args.agent_key && !args.user_id)) {
        throw new AppError('VALIDATION', 'Can task dich khac va nguoi hoac agent nhan viec', 400);
      }
      const target = await ctx.conn.lock('SELECT id, dept_code, claimed_by, instructions, assignee_user, autonomy_level FROM ai_tasks WHERE id=?', [taskId]);
      if (!target) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
      require('../../common/scope').enforceDept(ctx.actor, target.dept_code, `ai_tasks#${taskId}`);
      if (target.claimed_by) throw new AppError('CONFLICT', 'Task dang co worker', 409);
      checkDelegation(ctx, target.instructions, args.user_id ?? target.assignee_user, target.autonomy_level);
      if (args.user_id) {
        const u = await ctx.conn.get('SELECT u.id, e.dept_code FROM users u LEFT JOIN employees e ON e.code=u.employee_code WHERE u.id=?', [Number(args.user_id)]);
        if (!u) throw new AppError('VALIDATION', 'user_id khong ton tai', 400);
        if (String(u.id) !== String(ctx.actor.id) && !require('../../common/scope').canAccessDept(ctx.actor, u.dept_code)) {
          throw new AppError('FORBIDDEN', `Khong duoc giao viec cho nhan su phong ban ${u.dept_code}`, 403);
        }
      }
      const t = await require('./tasks').assign(ctx.conn, taskId, {
        agentKey: optStr(args.agent_key, 40), userId: args.user_id ? Number(args.user_id) : null,
        actor: ctx.agentKey || 'orchestrator', actorType: 'ai', note: optStr(args.note, 500),
      });
      return { output: t, entity: { type: 'ai_tasks', id: t.id } };
    },
  },
  'task.progress': {
    async run(ctx, args) {
      const id = Number(args.task_id);
      if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION', 'task_id khong hop le', 400);
      if (id === Number(ctx.taskId) || (!args.status && !require('./verification').hasRealEvidence(args.evidence))) {
        throw new AppError('VALIDATION', 'Can task dich khac va trang thai hoac bang chung', 400);
      }
      const tasks = require('./tasks');
      const target = await ctx.conn.lock('SELECT id, dept_code, claimed_by, assignee_user, status FROM ai_tasks WHERE id=?', [id]);
      if (!target) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
      require('../../common/scope').enforceDept(ctx.actor, target.dept_code, 'ai_tasks');
      if (target.assignee_user && String(target.assignee_user) !== String(ctx.actor.id)) {
        throw new AppError('FORBIDDEN', 'Task dang giao cho nguoi khac', 403);
      }
      if (target.claimed_by || ['completed', 'cancelled', 'escalated'].includes(target.status)
          || await ctx.conn.get("SELECT id FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over')", [id])) {
        throw new AppError('CONFLICT', 'Task da dong hoac dang co nguoi xu ly', 409);
      }
      if (args.evidence && typeof args.evidence === 'object') {
        await tasks.addEvidence(ctx.conn, id, args.evidence, { actor: ctx.agentKey || 'orchestrator', actorType: 'ai' });
      }
      if (args.status) {
        const to = String(args.status);
        // Xac minh do BACKEND tao (khong nhan `args.verification` tu AI/client).
        const verification = to === 'completed'
          ? await require('./verification').buildVerification(ctx.conn, id, {
            actor: ctx.actor,
            // Hanh dong hien tai chua duoc ghi so (gateway ghi SAU khi tool chay):
            // mo ta do backend tao tu ten tool + args, khong phai `verified` cua client.
            action: { tool: 'task.progress', input: JSON.stringify({ status: to, task_id: id }), output: null },
          })
          : null;
        const t = await tasks.transition(ctx.conn, id, to, {
          actor: ctx.agentKey || 'orchestrator', actorType: 'ai', note: optStr(args.note, 500), verification,
        });
        return { output: t, entity: { type: 'ai_tasks', id } };
      }
      const row = await ctx.conn.get('SELECT * FROM ai_tasks WHERE id=?', [id]);
      if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);
      return { output: row, entity: { type: 'ai_tasks', id } };
    },
  },
  'notification.send': {
    async run(ctx, args) {
      const notify = require('../../common/notify');
      const { canAccessDept } = require('../../common/scope');
      const recipients = Array.isArray(args.user_ids) ? [...new Set(args.user_ids.map(Number).filter((x) => Number.isInteger(x) && x > 0))] : [];
      if (!recipients.length) throw new AppError('VALIDATION', 'user_ids bat buoc', 400);
      // Khong duoc gui thong bao tuy tien cho nguoi ngoai pham vi.
      const ph = recipients.map(() => '?').join(',');
      const rows = await ctx.conn.query(
        `SELECT u.id, e.dept_code FROM users u LEFT JOIN employees e ON e.code=u.employee_code WHERE u.id IN (${ph})`, recipients);
      if (rows.length !== recipients.length) throw new AppError('VALIDATION', 'user_ids co tai khoan khong ton tai', 400);
      for (const r of rows) {
        if (String(r.id) !== String(ctx.actor.id) && !canAccessDept(ctx.actor, r.dept_code)) {
          throw new AppError('FORBIDDEN', `Khong duoc gui thong bao cho nhan su phong ban ${r.dept_code}`, 403);
        }
      }
      const key = optStr(args.idempotency_key, 200) || `ai:${ctx.agentKey}:${Date.now()}`;
      const out = await notify.notify(ctx.conn, recipients, {
        eventType: args.event_type || 'ai_notice',
        category: args.category || 'system',
        priority: args.priority || 'normal',
        title: reqStr(args.title, 'title', 160),
        body: optStr(args.body, 400),
        link: optStr(args.link, 200),
        idempotencyKey: key,
      });
      return { output: out, entity: { type: 'notifications', id: null } };
    },
  },
  'reminder.send': {
    async run(ctx, args) {
      const fin = require('../finance/service');
      const { canAccessDept } = require('../../common/scope');
      // Nhac no thuoc nghiep vu tai chinh: agent phai thuoc phong ban duoc phep.
      if (!canAccessDept(ctx.actor, 'finance')) throw new AppError('FORBIDDEN', 'Chi nguoi co pham vi tai chinh duoc nhac no', 403);
      const overdueOnly = args.scope === 'overdue';
      if (args.scope != null && !['overdue', 'all'].includes(args.scope)) throw new AppError('VALIDATION', 'scope khong hop le', 400);
      if (Object.hasOwn(args, 'debt_id')) {
        const debtId = Number(args.debt_id);
        if (!Number.isSafeInteger(debtId) || debtId <= 0) throw new AppError('VALIDATION', 'debt_id khong hop le', 400);
        await require('../../common/scope').assertBusinessScope(ctx.conn, ctx.actor, 'debts', debtId);
        const d = await ctx.conn.lock(
          `SELECT id FROM debts WHERE id=? AND type='receivable' AND status IN ('open','overdue') AND amount>paid
           ${overdueOnly ? 'AND due_date < ?' : ''}`, overdueOnly ? [debtId, require('../../common/db').todayVN()] : [debtId]);
        if (!d) throw new AppError('VALIDATION', 'Khoan no khong thuoc pham vi nhac', 400);
        const r = await fin.remindDebt(ctx.conn, debtId, ctx.agentKey || 'ai');
        return { output: r, entity: { type: 'reminder_log', id: r.log_id } };
      }
      if (!overdueOnly && args.scope !== 'all') throw new AppError('VALIDATION', 'Can debt_id hoac scope nhac no', 400);
      // A single action must never hold its task lock across an unlimited
      // reminder sweep. Route oversized work to the paged finance workflow.
      const extra = await require('../../common/scope').scopedList(ctx.conn, ctx.actor, 'debts',
        "SELECT d.id FROM debts d WHERE d.type='receivable' AND d.status IN ('open','overdue') AND d.paid < d.amount"
        + (overdueOnly ? ' AND d.due_date < ?' : '') + ' ORDER BY d.id LIMIT 1 OFFSET 100',
        overdueOnly ? [require('../../common/db').todayVN()] : []);
      if (extra.length) throw new AppError('VALIDATION', 'Qua 100 khoan no, can xu ly theo lo tai chinh', 400);
      const r = await fin.remindAll(ctx.conn, ctx.agentKey || 'ai', ctx.actor, { overdueOnly, afterId: 0 });
      return { output: r, entity: { type: 'reminder_log', id: null } };
    },
  },

  // ---------------- GHI NGHIEP VU (Level 2) ----------------
  'po.create': {
    async args_schema() { return { code: 'string?', supplier_id: 'number?', amount: 'number>0', need_date: 'date?' }; },
    async run(ctx, args) {
      const supply = require('../supply/service');
      // Khong tao PO bang du lieu thieu hoac gia tu bia (§VI).
      const amount = reqIntPos(args, 'amount');
      // Nha cung cap phai ton tai that neu co chi dinh.
      if (args.supplier_id != null) {
        const sup = await ctx.conn.get('SELECT id FROM suppliers WHERE id=?', [Number(args.supplier_id)]);
        if (!sup) throw new AppError('VALIDATION', 'supplier_id khong ton tai', 400);
      }
      const code = optStr(args.code, 40) || `PO-AI-${Date.now().toString(36).toUpperCase()}`;
      const r = await supply.createPO(ctx.conn, {
        code, supplier_id: args.supplier_id ? Number(args.supplier_id) : null, amount,
        need_date: args.need_date || null, created_by: ctx.actor?.id || null,
        actor: `ai:${ctx.agentKey}`, idempotency_key: optStr(args.idempotency_key, 200) || `ai-po:${code}`,
      });
      return { output: r, entity: { type: 'purchase_orders', id: r.id } };
    },
  },
  'approval.request': {
    async run(ctx, args) {
      const approvals = require('../governance/approvals');
      const r = await approvals.requestApproval(ctx.conn, {
        ref_type: reqStr(args.ref_type, 'ref_type', 40),
        ref_id: reqIntPos(args, 'ref_id'),
        requester: ctx.actor?.id || null,
        requester_username: ctx.actor?.username || null,
        note: optStr(args.note, 500),
      });
      return { output: r, entity: { type: 'approvals', id: r.id } };
    },
  },
  'qa.record': {
    async run(ctx, args) {
      const qa = require('../qa/service');
      const r = await qa.create(ctx.conn, {
        ref_type: reqStr(args.ref_type, 'ref_type', 20), ref_id: args.ref_id,
        result: reqStr(args.result, 'result', 10), defect: optStr(args.defect, 500),
        repeat_of: args.repeat_of || null, checker: ctx.actor?.id || null,
      });
      return { output: r, entity: { type: 'qa_checks', id: r.id } };
    },
  },
  'it.incident_update': {
    async run(ctx, args) {
      const it = require('../it/service');
      const r = await it.setStatus(ctx.conn, Number(args.id), { status: reqStr(args.status, 'status', 20), mttr_min: args.mttr_min ?? null }, `ai:${ctx.agentKey}`);
      return { output: r, entity: { type: 'it_incidents', id: Number(args.id) } };
    },
  },
  'sop.create': {
    async run(ctx, args) {
      const { insertedId } = require('../../common/db');
      const { writeAudit } = require('../../common/audit');
      const { setBusinessScope } = require('../../common/scope');
      const dept = optStr(args.dept_code, 40);
      if (!dept) throw new AppError('VALIDATION', 'dept_code bat buoc', 400);
      require('../../common/scope').enforceDept(ctx.actor, dept);
      const r = await ctx.conn.run(
        "INSERT INTO sop_tasks(dept_code,title,owner,due_date,status) VALUES(?,?,?,?,'todo')",
        [dept, reqStr(args.title, 'title', 300), ctx.actor?.id || null, args.due_date || null]
      );
      const id = insertedId(r, 'sop_tasks');
      await setBusinessScope(ctx.conn, 'sop_tasks', id, dept, null);
      await writeAudit(ctx.conn, `ai:${ctx.agentKey}`, 'create', 'sop_tasks', id, null, { title: args.title, dept });
      return { output: { id }, entity: { type: 'sop_tasks', id } };
    },
  },
  'sop.update': {
    async run(ctx, args) {
      const { writeAudit } = require('../../common/audit');
      const { enforceDept } = require('../../common/scope');
      const id = Number(args.id);
      const old = await ctx.conn.lock('SELECT * FROM sop_tasks WHERE id=?', [id]);
      if (!old) throw new AppError('NOT_FOUND', 'Khong tim thay SOP task', 404);
      // Khong cap nhat SOP cua phong ban ngoai pham vi.
      enforceDept(ctx.actor, old.dept_code, `sop_tasks#${id}`);
      const status = reqStr(args.status, 'status', 20);
      if (!['todo', 'doing', 'done', 'overdue'].includes(status)) throw new AppError('VALIDATION', 'status SOP khong hop le', 400);
      await ctx.conn.run('UPDATE sop_tasks SET status=?, updated_at=? WHERE id=?', [status, new Date().toISOString(), id]);
      await writeAudit(ctx.conn, `ai:${ctx.agentKey}`, 'update', 'sop_tasks', id, { status: old.status }, { status });
      return { output: { id, status }, entity: { type: 'sop_tasks', id } };
    },
  },

  // ---------------- LEVEL 3 (nguoi quyet dinh) ----------------
  // Cac tool nay CO trong registry de AI biet "toi khong duoc tu lam", va de
  // gateway tra requires_human ro rang thay vi agent tu viet SQL lam bua.
  'finance.record_payment': {
    async run() { throw new AppError('FORBIDDEN', 'AI khong duoc tu ghi nhan thanh toan — can nguoi co tham quyen', 403); },
  },
  'finance.create_payable': {
    async run() { throw new AppError('FORBIDDEN', 'AI khong duoc tu tao cong no phai tra', 403); },
  },
  'approval.decide': {
    async run() { throw new AppError('FORBIDDEN', 'AI khong duoc tu duyet', 403); },
  },
  'iam.set_role': { async run() { throw new AppError('FORBIDDEN', 'AI khong duoc doi quyen', 403); } },
  'iam.lock_user': { async run() { throw new AppError('FORBIDDEN', 'AI khong duoc khoa tai khoan', 403); } },
  'iam.reset_password': { async run() { throw new AppError('FORBIDDEN', 'AI khong duoc dat lai mat khau', 403); } },
  'data.delete': { async run() { throw new AppError('FORBIDDEN', 'AI khong duoc xoa du lieu', 403); } },
};

function getTool(name) {
  const key = String(name || '').trim();
  const t = Object.hasOwn(TOOLS, key) && TOOLS[key];
  if (!t) throw new AppError('FORBIDDEN', `Tool "${name}" khong ton tai`, 403);
  return t;
}
function listTools() { return Object.keys(TOOLS).sort(); }

module.exports = { TOOLS, getTool, listTools, validateArguments };
