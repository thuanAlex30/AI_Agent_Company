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

/** Kiem tra tham so so don gian (khong them dependency schema). */
function reqStr(v, name, max = 2000) {
  const s = v == null ? '' : String(v).trim();
  if (!s) throw new AppError('VALIDATION', `Thieu ${name}`, 400);
  return s.slice(0, max);
}
function optStr(v, max = 2000) { return v == null || v === '' ? null : String(v).slice(0, max); }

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
      return { output: await require('./orchestrator').agentStatus(ctx.conn), entity: { type: 'ai_agents', id: null } };
    },
  },
  'task.list': {
    async run(ctx, args) {
      const rows = await require('./tasks').listTasks(ctx.conn, {
        status: optStr(args.status, 40), dept_code: optStr(args.dept_code, 40),
        assignee_user: args.assignee_user || null, assignee_agent: optStr(args.assignee_agent, 40),
        limit: args.limit || 100,
      });
      return { output: rows, entity: { type: 'ai_tasks', id: null } };
    },
  },
  'event.list': {
    async run(ctx, args) {
      const status = optStr(args.status, 20);
      const lim = Math.min(Math.max(Number(args.limit) || 50, 1), 200);
      const rows = await ctx.conn.query(
        `SELECT * FROM ai_events WHERE (? IS NULL OR status=?) ORDER BY id DESC LIMIT ${lim}`, [status, status]);
      return { output: rows, entity: { type: 'ai_events', id: null } };
    },
  },

  // ---------------- DIEU PHOI / VIEV VIEC (Level 1) ----------------
  'task.create': {
    async run(ctx, args) {
      const t = await require('./tasks').createTask(ctx.conn, {
        objective: reqStr(args.objective, 'objective'),
        dept_code: optStr(args.dept_code, 40),
        assignee_agent: optStr(args.assignee_agent, 40),
        assignee_user: args.assignee_user ? Number(args.assignee_user) : null,
        priority: args.priority || 'normal',
        due_at: args.due_at || null,
        plan_id: args.plan_id || ctx.planId || null,
        parent_task_id: args.parent_task_id || null,
        source: args.source || 'plan',
        instructions: optStr(args.instructions, 8000),
        autonomy_level: Number(args.autonomy_level || 1),
        requires_verification: args.requires_verification !== false,
        verification_method: optStr(args.verification_method, 200),
        idempotency_key: optStr(args.idempotency_key, 200),
        created_by_agent: ctx.agentKey,
      });
      return { output: t, entity: { type: 'ai_tasks', id: t.id } };
    },
  },
  'task.assign': {
    async run(ctx, args) {
      const t = await require('./tasks').assign(ctx.conn, Number(args.task_id), {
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
      const tasks = require('./tasks');
      if (args.evidence && typeof args.evidence === 'object') {
        await tasks.addEvidence(ctx.conn, id, args.evidence, { actor: ctx.agentKey || 'orchestrator', actorType: 'ai' });
      }
      if (args.status) {
        const t = await tasks.transition(ctx.conn, id, String(args.status), {
          actor: ctx.agentKey || 'orchestrator', actorType: 'ai', note: optStr(args.note, 500),
          verification: args.verification || null,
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
      const recipients = Array.isArray(args.user_ids) ? args.user_ids.map(Number) : [];
      if (!recipients.length) throw new AppError('VALIDATION', 'user_ids bat buoc', 400);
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
      if (args.debt_id) {
        const r = await fin.remindDebt(ctx.conn, Number(args.debt_id), ctx.agentKey || 'ai');
        return { output: r, entity: { type: 'reminder_log', id: null } };
      }
      const r = await fin.remindAll(ctx.conn, ctx.agentKey || 'ai', ctx.actor);
      return { output: r, entity: { type: 'reminder_log', id: null } };
    },
  },

  // ---------------- GHI NGHIEP VU (Level 2) ----------------
  'po.create': {
    async args_schema() { return { code: 'string?', supplier_id: 'number?', amount: 'number>0', need_date: 'date?' }; },
    async run(ctx, args) {
      const supply = require('../supply/service');
      const amount = Number(args.amount);
      if (!(amount > 0)) throw new AppError('VALIDATION', 'amount > 0', 400);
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
        ref_id: Number(args.ref_id),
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
      const id = Number(args.id);
      const old = await ctx.conn.get('SELECT * FROM sop_tasks WHERE id=?', [id]);
      if (!old) throw new AppError('NOT_FOUND', 'Khong tim thay SOP task', 404);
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
  const t = TOOLS[String(name || '').trim()];
  if (!t) throw new AppError('FORBIDDEN', `Tool "${name}" khong ton tai`, 403);
  return t;
}
function listTools() { return Object.keys(TOOLS).sort(); }

module.exports = { TOOLS, getTool, listTools };
