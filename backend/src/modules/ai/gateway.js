'use strict';
// gateway.js — TOOL EXECUTION GATEWAY: noi duy nhat AI duoc phep cham vao nghiep vu.
//
// Luong 1 lan thuc thi:
//   1. Xac dinh agent THAT tu registry (khong tin `agentKey` do prompt gui).
//   2. Xac dinh chu so huu thuc thi cua tool (phong ban nao phai lam) =>
//      khong cho CEO AI tu lam viec cua Supply AI, phai giao viec.
//   3. policy.decide(): RBAC cua NGUOI uy quyen + han muc + Level 3 + pham vi.
//   4. Neu bi chan => ghi ai_actions(status=denied|requires_human) + mo
//      ai_fallback cho nguoi (Level 3 khong bao gio tu lam).
//   5. Neu duoc phep => chay tool VAO CUNG TRANSACTION voi viec ghi ai_actions
//      (bang chung khong the tach roi ket qua), idempotent theo key on dinh.
//   6. Xac minh lai ban ghi vua ghi tu DB that (khong tin output cua tool).
//
// KHONG: khong cho agent sinh SQL, khong cho model truyen actor/role, khong
// tu mo rong quyen khi bi chan.

const crypto = require('crypto');
const { isDeepStrictEqual } = require('node:util');
const { AppError } = require('../../common/errors');
const db = require('../../common/db');
const registry = require('./registry');
const policy = require('./policy');
const { getTool, validateArguments } = require('./tools');

/**
 * Tool => phong ban PHAI thuc thi (chu so huu nghiep vu).
 * null = tool dieu phoi dung chung, ai co quyen cung dung duoc trong pham vi.
 * Day la rang buoc CUA CODE, khong phai loi nhac trong prompt.
 */
const TOOL_OWNER_DEPT = {
  'overview.read': null,
  'agent.status': null,
  'task.list': null,
  'task.create': null,
  'task.assign': null,
  'task.progress': null,
  'notification.send': null,
  'reminder.send': null,          // Finance/CSKH deu hop le (scope theo cong no)
  'approval.request': null,
  'po.create': 'supply',
  'qa.record': 'qa',
  'it.incident_update': 'it',
  'sop.create': null,            // theo args.dept_code (policy kiem pham vi)
  'sop.update': null,
};

/** Nhung tool CHI de nguoi lam: AI khong bao gio chay du quyen. */
const HUMAN_ONLY = new Set([...policy.NEVER_AUTONOMOUS]);

function parseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
}

/** Key idempotency ON DINH: cung task+tool+args => cung key (retry khong nhan doi). */
function deriveIdempotencyKey({ agentKey, tool, taskId, args }) {
  // Sap xep key cua args de thu tu khong lam doi hash (retry se bi coi la action moi).
  const stable = (v) => {
    if (Array.isArray(v)) return v.map(stable);
    if (v && typeof v === 'object') {
      return Object.keys(v).sort().reduce((o, k) => { o[k] = stable(v[k]); return o; }, Object.create(null));
    }
    return v;
  };
  const h = crypto.createHash('sha256').update(JSON.stringify(stable(args || {}))).digest('hex').slice(0, 16);
  return `ai:${agentKey}:${tool}:${taskId || 'notask'}:${h}`.slice(0, 200);
}

/** Phong ban dich cua hanh dong, suy ra tu NGHIA cua tool (khong tu prompt). */
function targetDeptFor(tool, args = {}) {
  const owner = TOOL_OWNER_DEPT[tool];
  if (owner) return owner;
  if (tool === 'sop.create' || tool === 'sop.update') return args.dept_code || null;
  return null;
}

async function recordAction(c, row) {
  const r = await c.run(
    `INSERT INTO ai_actions(agent_key,task_id,tool,actor_type,delegated_user,autonomy_level,
       policy_decision,input,output,status,error,idempotency_key,executed_at,
       initiated_by_user,actor_agent,self_requested,correlation_id)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [row.agent_key, row.task_id || null, row.tool, row.actor_type || 'ai', row.delegated_user || null,
      row.autonomy_level || 1,
      row.policy_decision ? JSON.stringify(row.policy_decision) : null,
      row.input ? JSON.stringify(row.input) : null,
      row.output ? JSON.stringify(row.output) : null,
      row.status, row.error ? String(row.error).slice(0, 1000) : null,
      row.idempotency_key, row.executed_at || null,
      row.initiated_by_user || null, row.actor_agent || null,
      row.self_requested === true, row.correlation_id || null]
  );
  const id = db.insertedId(r, 'ai_actions');
  return id;
}

/**
 * AI-01 (V17.957) — PROVENANCE do BACKEND tinh, khong phai client khai.
 *
 * Xac dinh "de xuat nay do chinh actor tao ra" tu DU LIEU THAT:
 *  - Hien co approval/task do chinh actor (hoac agent dang thay mat actor)
 *    tao ra ma hanh dong nay dang duyet/thuc thi => self_requested = true.
 *  - Khong bao gio doc boolean tu request body.
 *
 * @returns {{selfRequested:boolean, initiatedByUser:number|null, reason:string}}
 */
async function resolveProvenance(conn, { agentKey, tool, actor, args = {}, taskId = null }) {
  const initiatedByUser = db.asNumericId(actor?.id);
  const name = String(tool || '');
  // Chi hanh dong lien quan den phe duyet/tai chinh moi co the "tu duyet".
  if (!/^approval|^finance/.test(name)) {
    return { selfRequested: false, initiatedByUser, reason: 'khong phai hanh dong phe duyet/tai chinh' };
  }
  try {
    // 1. Task dang thuc thi do chinh actor tao ra?
    if (taskId != null && initiatedByUser) {
      const t = await conn.get('SELECT assignee_user, created_by_agent FROM ai_tasks WHERE id=?', [taskId]);
      if (t && String(t.assignee_user) === String(initiatedByUser)) {
        return { selfRequested: true, initiatedByUser, reason: 'task do chinh actor phu trach' };
      }
    }
    // 2. Approval lien quan do chinh actor la requester (hoac do agent cua actor tao)?
    const refId = db.asNumericId(args.ref_id ?? args.approval_id);
    if (refId) {
      const ap = await conn.get('SELECT requester FROM approvals WHERE id=?', [refId]);
      if (ap && initiatedByUser != null && String(ap.requester) === String(initiatedByUser)) {
        return { selfRequested: true, initiatedByUser, reason: 'actor la requester cua approval' };
      }
    }
    // 3. Actor da tung thuc hien hanh dong nay (cung tool + cung idempotency scope)?
    //    Ghi nhan de truy vet, khong ket luan tu duyet chi dua vao day.
  } catch (e) {
    // KHONG duoc coi loi DB la "khong tu duyet": do la fail-open. Tra ve
    // `unknown` de policy.decide() tu choi (fail-closed) thay vi cho chay.
    require('../../common/logger').warn('resolveProvenance: loi DB - khong xac dinh duoc', { msg: String(e.message).slice(0, 150) });
    return { selfRequested: null, initiatedByUser, reason: 'khong xac dinh duoc provenance (loi DB)' };
  }
  return { selfRequested: false, initiatedByUser, reason: 'khong co bang chung tu duyet' };
}

/**
 * Xac minh ban ghi vua tao bang cach doc lai tu DB (bang chung that, khong suy dien).
 * Khong chi kiem "ton tai": moi loai nghiep vu co dieu kien that (vd PO phai co
 * amount > 0), neu khong se coi ban ghi rong/vo nghia la da hoan thanh.
 * Loi truy van KHONG duoc lam rollback hanh dong da thanh cong: tra verified:false.
 */
async function verifyEntity(c, entity) {
  if (!entity || !entity.type || entity.id == null) return null;
  if (!/^[a-z_][a-z0-9_]*$/.test(String(entity.type))) return { verified: false, reason: 'entity type khong hop le' };
  const idCol = entity.type === 'products' ? 'sku' : 'id';
  try {
    switch (entity.type) {
      case 'purchase_orders': {
        const po = await c.get('SELECT id, code, amount, status FROM purchase_orders WHERE id=?', [entity.id]);
        const amountOk = po && Number(po.amount) > 0;
        return { verified: !!po && amountOk, entity: entity.type, id: entity.id, reason: po && !amountOk ? 'PO amount khong hop le (<=0)' : undefined };
      }
      case 'it_incidents': {
        const row = await c.get('SELECT id, status FROM it_incidents WHERE id=?', [entity.id]);
        return { verified: !!row, entity: entity.type, id: entity.id, status: row ? row.status : null };
      }
      case 'qa_checks': {
        const row = await c.get('SELECT id, result FROM qa_checks WHERE id=?', [entity.id]);
        return { verified: !!row, entity: entity.type, id: entity.id, result: row ? row.result : null };
      }
      case 'ai_tasks': {
        const row = await c.get('SELECT id, status FROM ai_tasks WHERE id=?', [entity.id]);
        return { verified: !!row, entity: entity.type, id: entity.id, status: row ? row.status : null };
      }
      default: {
        const row = await c.get(`SELECT ${idCol} AS id FROM ${entity.type} WHERE ${idCol}=?`, [entity.id]);
        return { verified: !!row, entity: entity.type, id: entity.id };
      }
    }
  } catch (e) {
    return { verified: false, entity: entity.type, id: entity.id, reason: String(e.message || e).slice(0, 200) };
  }
}

/** Mo hang doi nguoi tiep quan (khong danh dau task "xong gia"). */
async function openFallback(c, { taskId, agentKey, reason, severity = 'high', payload = null }) {
  // F-02: 1 task chi co 1 fallback dang mo (unique index o DB).
  const id = await require('./tasks').openFallbackOnce(c, { taskId: taskId || null, agentKey: agentKey || null, reason, severity, payload });
  return id;
}

/**
 * THUC THI 1 TOOL qua gateway.
 * @param {object} p
 * @param {string} p.agentKey  agent do HE THONG gan (routes/orchestrator), khong tu prompt
 * @param {string} p.tool
 * @param {object} p.actor     nguoi dung that da xac thuc { id, role, dept_code, username }
 * @param {object} [p.args]
 * @param {number} [p.taskId]
 * @param {string} [p.idempotencyKey]
 * @param {boolean} [p.selfRequested]  DEPRECATED (AI-01): backend tu tinh provenance tu DB,
 *                                     gia tri tu caller bi bo qua
 */
async function execute({ agentKey, tool, actor: caller, args = {}, taskId = null, idempotencyKey = null, selfRequested = false, correlationId = null, fence = null, signal }) {
  signal?.throwIfAborted();
  const agent = registry.getAgent(agentKey);          // nem 404 neu agent la
  const name = String(tool || '').trim();
  const toolImpl = getTool(name);                      // nem 403 neu tool khong ton tai
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new AppError('VALIDATION', 'args khong hop le', 400);
  validateArguments(args);
  if (taskId != null && !Number.isSafeInteger(db.asNumericId(taskId))) throw new AppError('VALIDATION', 'task_id khong hop le', 400);
  const input = JSON.stringify(args);
  if (input.length > 20000 || !isDeepStrictEqual(JSON.parse(input), args)) {
    throw new AppError('VALIDATION', 'args qua dai hoac khong phai JSON hop le', 400);
  }
  args = JSON.parse(input);
  const key = idempotencyKey ? String(idempotencyKey) : deriveIdempotencyKey({ agentKey: agent.key, tool: name, taskId, args });
  if (!key.trim() || key.length > 200) throw new AppError('VALIDATION', 'Idempotency key khong hop le', 400);
  void selfRequested;
  return db.tx(async (c) => {
    // Serialize even the first use of a key (there may be no action row to lock).
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended(?,0))', ['ai-action:' + key]);
    signal?.throwIfAborted();
    const task = taskId == null ? null : fence
      ? await require('./tasks').lockWorkerClaim(c, taskId, fence)
      : await c.lock('SELECT * FROM ai_tasks WHERE id=?', [taskId]);
    // A queued caller may have lost authority while waiting for either lock.
    const actor = await require('./gateway-identity').lockExecutor(c, caller, agent);
    const targetDept = targetDeptFor(name, args);
    const spec = policy.getToolSpec(name);
    // AI-01: KHONG tin `selfRequested` do caller gui. Tinh lai tu du lieu that
    // (task/approval trong DB). Boolean tu request chi gay hieu nham "da duoc bao ve".
    const provenance = await resolveProvenance(c, { agentKey: agent.key, tool: name, actor, args, taskId });
    const decision = policy.decide({
      agentKey: agent.key, tool: name, actor, args,
      context: { agentDept: agent.dept, targetDept, selfRequested: provenance.selfRequested },
    });

    // --- Chinh sach o muc CODE: chu so huu nghiep vu -------------------------
    let ownerBlock = null;
    const ownerDept = TOOL_OWNER_DEPT[name];
    if (ownerDept) {
      const deptAgent = registry.agentForDept(ownerDept);
      if (!deptAgent) ownerBlock = `Khong co agent cho phong ban ${ownerDept}`;
      else if (agent.key !== deptAgent.key && agent.key !== 'orchestrator') {
        ownerBlock = `Tool ${name} thuoc ${ownerDept} AI (${deptAgent.key}) — agent ${agent.key} khong duoc thay the`;
      } else if (agent.key === 'orchestrator') {
        ownerBlock = `Central AI khong tu thuc thi nghiep vu ${ownerDept} — phai giao task cho ${deptAgent.key}`;
      }
    }
    if (ownerBlock) {
      decision.allow = false;
      decision.reason = ownerBlock;
      decision.requiresHuman = false;
    }
    if (HUMAN_ONLY.has(name)) { decision.allow = false; decision.requiresHuman = true; decision.level = 3; }

    // --- Task (neu co) phai dang mo + du muc tu chu --------------------------
    if (taskId != null) {
      if (!task) throw new AppError('NOT_FOUND', `Khong tim thay task ${taskId}`, 404);
      if (['completed', 'cancelled', 'failed'].includes(String(task.status))) {
        throw new AppError('VALIDATION', `Task ${task.code} da dong (${task.status})`, 400);
      }
      if (!fence && (task.claimed_by || !['assigned', 'accepted', 'in_progress'].includes(task.status)
          || await c.get("SELECT id FROM ai_fallback WHERE task_id=? AND status IN ('open','taken_over')", [taskId]))) {
        throw new AppError('CONFLICT', 'Task dang co worker hoac dang cho nguoi xu ly', 409);
      }
      // Agent thuc thi phai dung agent duoc giao task (khong muon quyen cua agent khac).
      if (task.assignee_agent !== agent.key) {
        throw new AppError('FORBIDDEN', `Task ${task.code} duoc giao cho ${task.assignee_agent}, khong phai ${agent.key}`, 403);
      }
      // Pham vi: agent chi thao tac task trong phong ban so huu (tru orchestrator dieu phoi).
      const { canAccessDept } = require('../../common/scope');
      if (!canAccessDept(actor, task.dept_code) || (task.dept_code && agent.key !== 'orchestrator' && agent.dept !== task.dept_code)) {
        throw new AppError('FORBIDDEN', `Task ${task.code} thuoc phong ban ${task.dept_code} ngoai pham vi`, 403);
      }
      if (Number(task.autonomy_level || 1) < Number(decision.level || 1)) {
        decision.allow = false;
        decision.requiresHuman = true;
        decision.reason = `Task ${task.code} chi duoc muc tu chu ${task.autonomy_level}, hanh dong can level ${decision.level}`;
      }
      if (task.assignee_user && String(task.assignee_user) !== String(actor?.id)) {
        throw new AppError('FORBIDDEN', 'Task dang giao cho nguoi khac', 403);
      }
      const instruction = parseJson(task.instructions);
      if ((fence && (!instruction?.tool || ['analysis', 'human'].includes(instruction.kind)
            || task.verification_method !== name
            || String(task.assignee_user ?? db.asNumericId(process.env.AI_EXECUTOR_USER)) !== String(actor.id)))
          || (instruction?.tool && (instruction.tool !== name || !isDeepStrictEqual(instruction.args ?? {}, args)))) {
        throw new AppError('CONFLICT', 'Hanh dong khong khop noi dung task', 409);
      }
    }
    const scope = require('../../common/scope').resolveScope(actor);
    decision.context = {
      role: actor.role, dept: caller.dept_code ?? null, all: scope.allDepts,
      depts: [...scope.depts].sort(), scope_read: scope.scopeRead, permission: decision.permission ?? null,
      mutates: spec.mutates, target_dept: targetDept, task_dept: task?.dept_code ?? null,
    };
    // One executable instruction per task. A manual execution can have used
    // a different key before the worker resumed after a crash.
    let prior = await c.get('SELECT * FROM ai_actions WHERE idempotency_key=?', [key]);
    if (!prior && task && (fence || spec.mutates)) {
      prior = await c.get("SELECT * FROM ai_actions WHERE task_id=? AND tool=? AND status='executed' ORDER BY id DESC LIMIT 1", [taskId, name]);
    }
    if (prior) {
      const previous = parseJson(prior.policy_decision);
      if (prior.tool !== name || String(prior.task_id ?? '') !== String(taskId ?? '') || prior.agent_key !== agent.key
          || prior.actor_type !== 'ai' || String(prior.delegated_user ?? '') !== String(actor?.id ?? '')
          || String(prior.initiated_by_user ?? '') !== String(provenance.initiatedByUser ?? '')
          || prior.actor_agent !== agent.key || !isDeepStrictEqual(parseJson(prior.input), args)
          || !isDeepStrictEqual(previous?.context, decision.context)
          || prior.self_requested !== (provenance.selfRequested === true)
          || Number(prior.autonomy_level) !== decision.level || previous?.allow !== decision.allow) {
        throw new AppError('CONFLICT', 'Idempotency key da duoc dung cho hanh dong khac', 409);
      }
      if (fence) await require('./tasks').lockWorkerClaim(c, taskId, fence);
      signal?.throwIfAborted();
      if (!decision.allow || prior.status !== 'executed') {
        return { ok: false, deduped: true, status: prior.status, reason: decision.reason, requiresHuman: decision.requiresHuman, level: decision.level };
      }
      const stored = parseJson(prior.output);
      // Workers only need the ID for a fresh database verification. For a
      // read requested by a user, apply the tool's current resource filters.
      let output = fence ? null : stored?.result ?? null;
      if (!fence && !spec.mutates) {
        output = (await toolImpl.run({ conn: c, actor, agentKey: agent.key, taskId, args }, args)).output;
      } else if (!fence && !scope.allDepts) {
        await checkReplayScope(c, actor, name, args, output);
      }
      return { ok: true, deduped: true, actionId: prior.id, output, level: decision.level,
        status: prior.status, verification: stored?.verification || null };
    }
    if (task?.status === 'verification_pending') {
      throw new AppError('CONFLICT', 'Khong tim thay action da thuc thi de phuc hoi', 409);
    }
    if (!decision.allow) {
      const status = decision.requiresHuman ? 'requires_human' : 'denied';
      await recordAction(c, {
        agent_key: agent.key, task_id: taskId, tool: name, actor_type: 'ai', delegated_user: actor?.id,
        autonomy_level: decision.level || 1, policy_decision: decision, input: args,
        output: null, status, error: decision.reason, idempotency_key: key,
        initiated_by_user: provenance.initiatedByUser, actor_agent: agent.key,
        self_requested: provenance.selfRequested, correlation_id: correlationId,
      });
      const fallbackId = decision.requiresHuman ? await openFallback(c, {
        taskId, agentKey: agent.key, reason: decision.reason, severity: 'high',
        payload: { tool: name, args, actor: actor?.id || null },
      }) : null;
      if (fence) await assertLiveLease(c, taskId, fence);
      signal?.throwIfAborted();
      return { ok: false, status, requiresHuman: !!decision.requiresHuman, reason: decision.reason, level: decision.level, fallbackId };
    }
    if (task && spec.mutates) {
      if (!['assigned','accepted','in_progress'].includes(task.status)
        || task.verification_method !== name || !require('./verification').verifierForTool(name)) {
        throw new AppError('VALIDATION', 'Task khong cho phep thuc thi tool hoac verifier khong khop', 400);
      }
    }
    const ctx = {
      conn: c, actor, agentKey: agent.key, taskId, level: decision.level,
      args: { ...args, idempotency_key: args.idempotency_key || key },
    };
    signal?.throwIfAborted();
    const result = await toolImpl.run(ctx, args);   // loi => rollback ca tx
    if (!result || result.output == null || Buffer.byteLength(JSON.stringify(result.output)) > 2 * 1024 * 1024) {
      throw new AppError('VALIDATION', 'Ket qua tool khong hop le hoac qua lon', 400);
    }
    const output = result && result.output !== undefined ? result.output : result;
    // XAC MINH tu DB that, khong tin output cua tool.
    const verification = result && result.entity ? await verifyEntity(c, result.entity) : null;
    const actionId = await recordAction(c, {
      agent_key: agent.key, task_id: taskId, tool: name, actor_type: 'ai', delegated_user: actor?.id,
      autonomy_level: decision.level || 1, policy_decision: decision, input: args,
      output: output == null ? null : { result: output, verification }, status: 'executed',
      idempotency_key: key, executed_at: new Date().toISOString(),
      initiated_by_user: provenance.initiatedByUser, actor_agent: agent.key,
      self_requested: provenance.selfRequested, correlation_id: correlationId,
    });
    // Ghi bang chung vao task de buoc VERIFY co du lieu that.
    if (taskId != null && spec.mutates) {
      await require('./tasks').addEvidence(c, taskId, {
        action_id: actionId, tool: name, agent: agent.key,
        output_summary: JSON.stringify(output || {}).slice(0, 500), verification,
      }, { actor: agent.key, actorType: 'ai', note: `thuc thi ${name}` });
    }
    if (fence) await assertLiveLease(c, taskId, fence);
    signal?.throwIfAborted();
    return { ok: true, level: decision.level, deduped: false, actionId, output, verification, status: 'executed' };
  }, { signal });
}

async function checkReplayScope(c, actor, name, args, output) {
  const { enforceDept, assertBusinessScope } = require('../../common/scope');
  if (name === 'reminder.send') {
    enforceDept(actor, 'finance');
    if (args.debt_id != null) await assertBusinessScope(c, actor, 'debts', args.debt_id);
    else {
      const ids = output?.log_ids;
      if (!Array.isArray(ids) || ids.length > 100) throw new AppError('FORBIDDEN', 'Khong xac dinh duoc pham vi', 403);
      const rows = await c.query('SELECT debt_id FROM reminder_log WHERE id=ANY(?::bigint[])', [ids]);
      if (rows.length !== ids.length) throw new AppError('FORBIDDEN', 'Khong xac dinh duoc pham vi', 403);
      for (const { debt_id: debtId } of rows) {
        await assertBusinessScope(c, actor, 'debts', debtId);
      }
    }
  } else if (name.startsWith('task.') || name.startsWith('sop.')) {
    const table = name.startsWith('task.') ? 'ai_tasks' : 'sop_tasks';
    const target = await c.get(`SELECT dept_code FROM ${table} WHERE id=?`, [output?.id]);
    if (!target?.dept_code) throw new AppError('FORBIDDEN', 'Khong xac dinh duoc pham vi', 403);
    enforceDept(actor, target.dept_code);
  } else if (name === 'notification.send') {
    const rows = await c.query('SELECT u.id, e.dept_code FROM users u LEFT JOIN employees e ON e.code=u.employee_code WHERE u.id=ANY(?::bigint[])', [args.user_ids]);
    if (rows.length !== new Set(args.user_ids.map(Number)).size) throw new AppError('FORBIDDEN', 'Nguoi nhan khong hop le', 403);
    for (const row of rows) if (String(row.id) !== String(actor.id)) enforceDept(actor, row.dept_code);
  }
}

async function assertLiveLease(c, taskId, fence) {
  const live = await c.get(
    `SELECT id FROM ai_tasks WHERE id=? AND claimed_by=? AND claim_generation=?
       AND claim_expires_at > clock_timestamp() AND status IN ('assigned','accepted','in_progress')`,
    [taskId, fence.owner, fence.generation]);
  if (!live) throw new AppError('STALE_CLAIM', 'Lease het han trong khi thuc thi tool', 409);
}

module.exports = {
  execute, TOOL_OWNER_DEPT, HUMAN_ONLY, deriveIdempotencyKey, targetDeptFor,
  openFallback, verifyEntity, parseJson, resolveProvenance,
};
