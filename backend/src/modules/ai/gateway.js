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
const { AppError } = require('../../common/errors');
const db = require('../../common/db');
const registry = require('./registry');
const policy = require('./policy');
const { getTool } = require('./tools');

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
      return Object.keys(v).sort().reduce((o, k) => { o[k] = stable(v[k]); return o; }, {});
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
      row.input ? JSON.stringify(row.input).slice(0, 20000) : null,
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
  const initiatedByUser = actor && actor.id ? Number(actor.id) : null;
  const name = String(tool || '');
  // Chi hanh dong lien quan den phe duyet/tai chinh moi co the "tu duyet".
  if (!/^approval|^finance/.test(name)) {
    return { selfRequested: false, initiatedByUser, reason: 'khong phai hanh dong phe duyet/tai chinh' };
  }
  try {
    // 1. Task dang thuc thi do chinh actor tao ra?
    if (taskId != null && initiatedByUser) {
      const t = await conn.get('SELECT assignee_user, created_by_agent FROM ai_tasks WHERE id=?', [taskId]);
      if (t && Number(t.assignee_user) === initiatedByUser) {
        return { selfRequested: true, initiatedByUser, reason: 'task do chinh actor phu trach' };
      }
    }
    // 2. Approval lien quan do chinh actor la requester (hoac do agent cua actor tao)?
    const refId = Number(args.ref_id || args.approval_id || 0);
    if (refId) {
      const ap = await conn.get('SELECT requester FROM approvals WHERE id=?', [refId]);
      if (ap && Number(ap.requester) === initiatedByUser) {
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
async function execute({ agentKey, tool, actor, args = {}, taskId = null, idempotencyKey = null, selfRequested = false, correlationId = null, fence = null, signal }) {
  signal?.throwIfAborted();
  const agent = registry.getAgent(agentKey);          // nem 404 neu agent la
  const name = String(tool || '').trim();
  const toolImpl = getTool(name);                      // nem 403 neu tool khong ton tai
  const key = idempotencyKey ? String(idempotencyKey).slice(0, 200) : deriveIdempotencyKey({ agentKey: agent.key, tool: name, taskId, args });

  const targetDept = targetDeptFor(name, args);
  let spec = { mutates: true };
  try { spec = policy.getToolSpec(name); } catch { spec = { mutates: true }; }
  // AI-01: KHONG tin `selfRequested` do caller gui. Tinh lai tu du lieu that
  // (task/approval trong DB). Boolean tu request chi gay hieu nham "da duoc bao ve".
  const provenance = await resolveProvenance(db, { agentKey: agent.key, tool: name, actor, args, taskId });
  void selfRequested;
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
  let task = null;
  if (taskId != null) {
    task = await db.get('SELECT * FROM ai_tasks WHERE id=?', [taskId]);
    if (!task) throw new AppError('NOT_FOUND', `Khong tim thay task ${taskId}`, 404);
    if (['completed', 'cancelled', 'failed'].includes(String(task.status))) {
      throw new AppError('VALIDATION', `Task ${task.code} da dong (${task.status})`, 400);
    }
    // Agent thuc thi phai dung agent duoc giao task (khong muon quyen cua agent khac).
    if (task.assignee_agent && String(task.assignee_agent) !== String(agent.key)) {
      throw new AppError('FORBIDDEN', `Task ${task.code} duoc giao cho ${task.assignee_agent}, khong phai ${agent.key}`, 403);
    }
    // Pham vi: agent chi thao tac task trong phong ban so huu (tru orchestrator dieu phoi).
    const { canAccessDept } = require('../../common/scope');
    if (task.dept_code && agent.key !== 'orchestrator' && !canAccessDept({ role: actor?.role, dept_code: actor?.dept_code }, task.dept_code) && !canAccessDept({ role: actor?.role, dept_code: agent.dept }, task.dept_code)) {
      throw new AppError('FORBIDDEN', `Task ${task.code} thuoc phong ban ${task.dept_code} ngoai pham vi`, 403);
    }
    if (Number(task.autonomy_level || 1) < Number(decision.level || 1)) {
      decision.allow = false;
      decision.requiresHuman = true;
      decision.reason = `Task ${task.code} chi duoc muc tu chu ${task.autonomy_level}, hanh dong can level ${decision.level}`;
    }
    if (!fence && spec.mutates && !task.assignee_agent && !task.assignee_user && actor?.id) {
      // task chua co nguoi phu trach: gan mac dinh theo pham vi phong ban
      task = await require('./tasks').assign(db, task.id, {
        agentKey: agent.key, userId: null, actor: agent.key, actorType: 'ai', note: 'gateway gan agent thuc thi',
      });
    }
  }

  if (!decision.allow) {
    const status = decision.requiresHuman ? 'requires_human' : 'denied';
    let fallbackId = null;
    try {
      await db.tx(async (c) => {
        if (fence) await require('./tasks').lockWorkerClaim(c, taskId, fence);
        const prior = await c.get('SELECT id FROM ai_actions WHERE idempotency_key=?', [key]);
        if (prior) return;
        await recordAction(c, {
          agent_key: agent.key, task_id: taskId, tool: name, actor_type: 'ai', delegated_user: actor?.id,
          autonomy_level: decision.level || 1, policy_decision: decision, input: args,
          output: null, status, error: decision.reason, idempotency_key: key,
          initiated_by_user: provenance.initiatedByUser, actor_agent: agent.key,
          self_requested: provenance.selfRequested, correlation_id: correlationId,
        });
        if (decision.requiresHuman) {
          fallbackId = await openFallback(c, {
            taskId, agentKey: agent.key, reason: decision.reason, severity: 'high',
            payload: { tool: name, args, actor: actor?.id || null },
          });
        }
        if (fence) await assertLiveLease(c, taskId, fence);
        signal?.throwIfAborted();
      });
    } catch (e) {
      // Da co action cung key (retry) => khong mo fallback trung.
      if (String(e.code) !== 'DUPLICATE' && !/unique/i.test(String(e.message))) throw e;
    }
    return { ok: false, status, requiresHuman: !!decision.requiresHuman, reason: decision.reason, level: decision.level, fallbackId };
  }

  // --- Thuc thi + ghi so cung 1 transaction --------------------------------
  const out = await db.tx(async (c) => {
    const claimed = fence ? await require('./tasks').lockWorkerClaim(c, taskId, fence) : null;
    const prior = await c.get('SELECT * FROM ai_actions WHERE idempotency_key=?', [key]);
    if (prior) {
      if (prior.tool !== name || String(prior.task_id ?? '') !== String(taskId ?? '') || prior.agent_key !== agent.key) {
        throw new AppError('CONFLICT', 'Idempotency key da duoc dung cho hanh dong khac', 409);
      }
      return { ok: prior.status === 'executed', deduped: true, actionId: prior.id, output: parseJson(prior.output),
        status: prior.status, verification: parseJson(prior.output)?.verification || null, reason: prior.error };
    }

    if (taskId != null && spec.mutates) {
      const current = claimed || await c.lock('SELECT status,verification_method FROM ai_tasks WHERE id=?', [taskId]);
      if (!current || !['assigned','accepted','in_progress'].includes(current.status)
        || current.verification_method !== name || !require('./verification').verifierForTool(name)) {
        throw new AppError('VALIDATION', 'Task khong cho phep thuc thi tool hoac verifier khong khop', 400);
      }
    }
    const ctx = {
      conn: c, actor, agentKey: agent.key, taskId, level: decision.level,
      args: { ...args, idempotency_key: args.idempotency_key || key },
    };
    signal?.throwIfAborted();
    const result = await toolImpl.run(ctx, args);   // loi => rollback ca tx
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
    return { deduped: false, actionId, output, verification, status: 'executed' };
  });
  return { ok: true, ...out, level: decision.level };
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
