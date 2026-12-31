'use strict';
// orchestrator.js — CENTRAL AI ORCHESTRATOR (CEO AI): vong lap dieu hanh.
//
//   OBSERVE  -> doc su kien (ai_events) + tin hieu toan doanh nghiep
//   UNDERSTAND -> phan biet du lieu that / thieu / khong hop le
//   DIAGNOSE -> diagnose.js (nguyen nhan goc + bang chung, khong chi trieu chung)
//   DECIDE   -> policy.js (duoc tu lam gi, muc nao, can nguoi khong)
//   PLAN     -> ai_plans (luu diagnosis + decision lam can cu)
//   DELEGATE -> ai_tasks cho Department AI / nhan su phu hop (workforce.js)
//   EXECUTE  -> gateway.js (qua tool registry, khong SQL truc tiep)
//   VERIFY   -> gateway xac minh tu DB; task chi 'completed' khi co ket qua
//   LEARN    -> ai_learnings (du doan vs thuc te; KHONG tu sua policy)
//
// Nguyen tac cost (§VIII): mac dinh chi Tang 1 (deterministic) + Tang 2 nhe.
// Khong goi LLM de lam viec code lam duoc. Tang 3 chi qua hook tuong minh.

const crypto = require('crypto');
const db = require('../../common/db');
const logger = require('../../common/logger');
const { AppError } = require('../../common/errors');
const registry = require('./registry');
const diagnoseLib = require('./diagnose');
const workforce = require('./workforce');
const tasks = require('./tasks');
const { verifierForTool } = require('./verification');

const MAX_EVENTS_PER_RUN = Number(process.env.AI_MAX_EVENTS_PER_RUN || 20);
const MAX_ATTEMPTS = Math.min(100, Math.max(1, Math.trunc(Number(process.env.AI_EVENT_MAX_ATTEMPTS)) || 5));
const EVENT_LEASE_MINUTES = Math.min(60, Math.max(0.05, Number(process.env.AI_EVENT_LEASE_MINUTES) || 15));
// Identity duy nhat MOI instance (pid co the tai su dung sau restart).
const CONSUMER_ID = `${require('os').hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;

/**
 * Gia han lease cho event dang xu ly dai. Chi thanh cong khi con giu claim
 * (owner + generation) VA lease chua het han theo dong ho DB.
 */
async function renewEventLease(ev) {
  if (!ev || !ev.locked_by || ev.locked_generation == null) return false;
  const r = await db.run(
    `UPDATE ai_events SET locked_until=clock_timestamp() + ? * INTERVAL '1 minute'
      WHERE id=? AND locked_by=? AND locked_generation=? AND status='processing'
        AND locked_until > clock_timestamp()`,
    [EVENT_LEASE_MINUTES, ev.id, ev.locked_by, ev.locked_generation]
  );
  return Number(r?.changes || 0) > 0;
}

/**
 * Chan doan co biet ket qua khong. "Khong biet" (thieu du lieu / chua co
 * playbook) KHONG duoc coi la binh thuong.
 */
function isUnknownDiagnosis(d) {
  if (!d) return true;
  if (d.severity === 'unknown') return true;
  if (d.is_problem === null || d.is_problem === undefined) return true;
  return false;
}

function newPlanCode() {  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `PLAN-${ymd}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

/** Su kien nghiep vu -> loai van de de chan doan (khong doan bua). */
// Su kien DON HANG do order-playbook.js xu ly (xac dinh, khong chan doan).
const orderPlaybook = require('./order-playbook');
const ORDER_EVENTS = orderPlaybook.ORDER_EVENTS;
const handleOrderEvent = (ev) => orderPlaybook.handleOrderEvent(ev, { createPlan, transaction: (work) => eventTransaction(ev, work) });

const EVENT_TO_ISSUE = {
  revenue_drop: 'revenue_drop',
  // order_* / shipment_status / ticket_created: xu ly boi handleOrderEvent (ORDER_EVENTS).
  debt_overdue: 'cash_gap',
  stock_low: 'stock_out_risk',
  sla_breach: 'sla_breach',
  // Su co IT la van de HA TANG, khong phai SLA khach hang: playbook rieng.
  it_incident: 'it_incident',
  qa_failure: null,
  risk_created: null,
  purchase_order: null,
  employee_absence: null,
  payment: null,
};

// ---------------------------------------------------------------------------
// EVENTS (P0-07): hang doi su kien ben vung, dedupe, khong mat khi AI loi.
// ---------------------------------------------------------------------------
/**
 * Ghi 1 su kien vao outbox `ai_events`.
 *
 * `conn` (tuy chon): transaction cua nghiep vu. Khi co, event duoc INSERT CUNG
 * TRANSACTION voi du lieu nghiep vu => rollback don thi KHONG co event mo coi.
 *
 * `required` (tuy chon): event BAT BUOC hong thi phai lam rollback nghiep vu.
 *   - Mac dinh: `true` khi co `conn` (event nghiep vu), `false` khi khong co conn
 *     (thong bao phu tro / cron).
 *   - Chi duoc dat `false` cho event PHU TRO khong phai bang chung nghiep vu.
 *
 * Bat bien: khong bao gio am tham tra `null` cho event bat buoc bi mat.
 */
async function emitEvent({ event_type, entity_type = null, entity_id = null, dept_code = null, payload = null, dedupe_key = null, conn = null, required = null, event_version = null, correlation_id = null, aggregate_version = null }) {
  if (!event_type) return null;
  const key = dedupe_key || `${event_type}:${entity_type || '-'}:${entity_id ?? '-'}`;
  const inTx = !!(conn && typeof conn.run === 'function');
  const mustSucceed = required == null ? inTx : !!required;
  const c = inTx ? conn : db;
  // F-09: event luon co version (envelope), khong ghi event "khong ro phien ban".
  const env = require('./event-integrity').envelope({
    event_type, entity_type, entity_id, dept_code, payload, dedupe_key: key,
    event_version: event_version || require('./event-integrity').EVENT_VERSION,
    correlation_id, aggregate_version,
  });
  try {
    const r = await c.run(
      'INSERT INTO ai_events(event_type,entity_type,entity_id,dept_code,payload,dedupe_key,event_version,correlation_id,aggregate_version) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING',
      [env.event_type, env.entity_type, env.entity_id, env.dept_code, env.payload, env.dedupe_key, env.event_version, env.correlation_id, env.aggregate_version]
    );
    return { queued: Number(r.changes || 0) > 0, dedupe_key: key, event_version: env.event_version };
  } catch (e) {
    if (mustSucceed) {
      // Event nghiep vu BAT BUOC: nem ra de transaction nghiep vu rollback.
      // Khong duoc tiep tuc voi mot nghiep vu da mat event.
      logger.error('ai event emit fail (required) -> rollback nghiep vu', { msg: String(e.message).slice(0, 200), event_type, dedupe_key: key });
      throw e;
    }
    // Chi event phu tro (khong co transaction nghiep vu) moi duoc best-effort.
    logger.warn('ai event emit fail (best-effort)', { msg: String(e.message).slice(0, 200), event_type, in_tx: inTx });
    return null;
  }
}

/**
 * Claim event nguyen tu co LEASE: event dang processing qua han duoc thu hoi
 * (process chet / restart khong de event ket vinh vien).
 */
async function claimEvents(limit = MAX_EVENTS_PER_RUN, conn = db) {
  const batch = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 20));
  // 1. Thu hoi lease het han (chua xu ly xong, khong phai 'done'). Tang generation
  // de consumer cu (da treo) khong the ghi de sau khi tinh day.
  await conn.run(
    `WITH expired AS (
       SELECT e.id, EXISTS (SELECT 1 FROM ai_plans p WHERE p.trigger_event_id=e.id) AS committed
       FROM ai_events e WHERE e.status='processing' AND e.locked_until <= NOW()
       ORDER BY e.locked_until, e.id LIMIT ? FOR UPDATE OF e SKIP LOCKED
     )
     UPDATE ai_events AS target
        SET status=CASE WHEN expired.committed THEN 'done' WHEN attempts >= ? THEN 'dead' ELSE 'pending' END,
            processed_at=CASE WHEN expired.committed THEN clock_timestamp() ELSE processed_at END,
            locked_until=NULL, locked_by=NULL,
            locked_generation=COALESCE(locked_generation,0)+1,
            last_error=CASE WHEN expired.committed THEN NULL ELSE 'lease het han' END
       FROM expired WHERE target.id=expired.id`, [batch, MAX_ATTEMPTS]
  );
  // 2. Claim nguyen tu: UPDATE ... RETURNING de 2 instance khong cung xu ly 1 event.
  //    locked_generation tang moi lan => token cua lan chiem huu nay.
  // A live owner blocks every other version. Pending unversioned rows are
  // FIFO barriers: sort by version only up to the next barrier. Comparing
  // mixed pairs by id alone can form a cycle (v3, NULL, v1). Retry delays
  // retain their place. Dead rows are terminal and surfaced by backlog alerts.
  const rows = await conn.query(
    `UPDATE ai_events SET status='processing', attempts=attempts+1,
            locked_until=clock_timestamp() + ? * INTERVAL '1 minute', locked_by=?,
            locked_generation=COALESCE(locked_generation,0)+1
      WHERE id IN (SELECT e.id FROM ai_events e WHERE e.status='pending'
                     AND (e.locked_until IS NULL OR e.locked_until <= NOW())
                     AND NOT EXISTS (
                       SELECT 1 FROM ai_events prior WHERE prior.entity_type=e.entity_type
                         AND prior.entity_id=e.entity_id AND prior.status IN ('pending','processing')
                         AND (prior.status='processing'
                           OR (prior.id < e.id AND (prior.aggregate_version IS NULL OR e.aggregate_version IS NULL))
                           OR ((prior.aggregate_version,prior.id) < (e.aggregate_version,e.id)
                             AND NOT EXISTS (
                               SELECT 1 FROM ai_events barrier
                                WHERE barrier.entity_type=e.entity_type AND barrier.entity_id=e.entity_id
                                  AND barrier.status='pending' AND barrier.aggregate_version IS NULL
                                  AND barrier.id > e.id AND barrier.id < prior.id))))
                   ORDER BY e.id LIMIT ? FOR UPDATE OF e SKIP LOCKED)
      RETURNING *`,
    [EVENT_LEASE_MINUTES, CONSUMER_ID, batch]
  );
  return (rows || []).sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
}

/**
 * UPDATE co fence DAY DU cho event: event_id + locked_by + locked_generation
 * + status='processing' + lease con hieu luc (locked_until > NOW()).
 * Mac dinh DB NOW() — khong tin dong ho worker.
 */
function eventFence(claim) {
  // Event chua duoc claim (goi truc tiep tu test/tool thao tac) => khong co
  // owner/generation de kiem tra; khong duoc phep ghi vao event dang co lock.
  if (!claim || !claim.locked_by || claim.locked_generation == null) {
    return { sql: " AND status='pending' AND locked_by IS NULL", params: [] };
  }
  return {
    sql: ` AND status='processing' AND locked_by=? AND locked_generation=?
           AND locked_until IS NOT NULL AND locked_until > clock_timestamp()`,
    params: [claim.locked_by, claim.locked_generation],
  };
}

// A retry after the plan committed but before acknowledgement reuses the
// existing plan. Fence both ends of the write transaction, including learnings.
function eventTransaction(ev, work) {
  return db.tx(async (c) => {
    const f = eventFence(ev);
    const sql = `SELECT id FROM ai_events WHERE id=?${f.sql}`;
    const params = [ev.id, ...f.params];
    // Direct delivery and the dispatcher must both lock the event before
    // inserting the unique plan. NO KEY UPDATE permits the plan FK's KEY SHARE.
    if (!await c.get(sql + ' FOR NO KEY UPDATE', params)) return { stale: true, reason: 'mat lease' };
    const plan = await c.get('SELECT id,status FROM ai_plans WHERE trigger_event_id=? LIMIT 1', [ev.id]);
    if (plan) return { plan_id: plan.id, status: plan.status, deduped: true };
    const result = await work(c);
    if (!await c.get(sql, params)) throw Object.assign(new Error('Event lease expired'), { code: 'STALE_CLAIM' });
    return result;
  });
}

/** Consumer con giu claim cua chinh no va lease con hieu luc khong. */
async function stillEventOwner(ev) {
  if (!ev || !ev.locked_by || ev.locked_generation == null) return false;
  const f = eventFence(ev);
  const row = await db.get(
    `SELECT id FROM ai_events WHERE id=?${f.sql}`, [ev.id, ...f.params]
  );
  return !!row;
}

/**
 * Ket thuc event CHI khi consumer van giu claim va lease con hieu luc.
 * Khong co claim => TU CHOI (khong co duong ghi khong fence).
 */
async function finishEvent(id, options) {
  return !!await settleEvent(id, options);
}

async function settleEvent(id, { ok, error = null, claim = null, cancelled = false, permanent = false } = {}) {
  if (error) error = logger.redactMeta(String(error));
  // finishEvent luon yeu cau claim that (owner + generation). Khong co => tu choi.
  if (!claim || String(claim.id) !== String(id) || !claim.locked_by || claim.locked_generation == null) {
    logger.warn('finishEvent tu choi: thieu claim/fence', { event: id });
    return false;
  }
  const fence = eventFence(claim);
  if (cancelled) {
    const r = await db.run(
      `UPDATE ai_events SET status='pending', locked_until=NULL, locked_by=NULL,
         attempts=GREATEST(0, attempts-1) WHERE id=?${fence.sql}`, [id, ...fence.params]);
    return r.changes ? 'cancelled' : false;
  }
  if (ok) {
    const r = await db.run(
      `UPDATE ai_events SET status='done', processed_at=?, last_error=NULL, locked_until=NULL, locked_by=NULL WHERE id=?${fence.sql}`,
      [new Date().toISOString(), id, ...fence.params]
    );
    return Number(r?.changes || 0) > 0 ? 'completed' : false;
  }
  return db.tx(async (c) => {
    // Pending rows share the existing deadline column as a retry-after time.
    const row = await c.get(
      `UPDATE ai_events SET status=CASE WHEN attempts>=? THEN 'dead' ELSE 'pending' END,
              last_error=?, locked_by=NULL,
              locked_until=CASE WHEN attempts<? THEN clock_timestamp() +
                LEAST(900, 5 * POWER(2, LEAST(attempts, 8))) * (0.75 + RANDOM() * 0.25) * INTERVAL '1 second' END
        WHERE id=?${fence.sql} RETURNING status`,
      [permanent ? 0 : MAX_ATTEMPTS, String(error || '').slice(0, 500), permanent ? 0 : MAX_ATTEMPTS, id, ...fence.params]);
    if (!row) return false;
    if (row.status === 'dead') {
      await c.run("INSERT INTO ai_fallback(agent_key,reason,severity,status,payload) VALUES(?,?,'normal','open',?)",
        ['orchestrator', 'Su kien dieu hanh bi loi qua so lan thu', JSON.stringify({ event_id: id, error: String(error || '').slice(0, 300) })]);
    }
    return row.status === 'dead' ? 'dead_letter' : 'retrying';
  });
}

// ---------------------------------------------------------------------------
// PLAN / DELEGATE
// ---------------------------------------------------------------------------
async function createPlan(conn, { objective, dept_code = null, diagnosis = null, decision = null, trigger_event_id = null, autonomy_level = 1, agentKey = 'orchestrator', status = 'proposed' }) {
  const code = newPlanCode();
  const r = await conn.run(
    'INSERT INTO ai_plans(code,trigger_event_id,objective,dept_code,diagnosis,decision,autonomy_level,status,created_by_agent) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT (trigger_event_id) WHERE trigger_event_id IS NOT NULL DO NOTHING',
    [code, trigger_event_id, String(objective).slice(0, 1000), dept_code,
      diagnosis ? JSON.stringify(diagnosis).slice(0, 20000) : null,
      decision ? JSON.stringify(decision).slice(0, 20000) : null,
      autonomy_level, status, agentKey]
  );
  if (Number(r?.changes || 0) !== 1 && trigger_event_id != null) {
    // Cung event da tao plan (crash sau INSERT / duplicate delivery) => tra plan
    // cu thay vi tao ban sao. DB unique la nguon su that, khong phai SELECT.
    const existing = await conn.get('SELECT * FROM ai_plans WHERE trigger_event_id=? ORDER BY id LIMIT 1', [trigger_event_id]);
    if (existing) return { ...existing, deduped: true };
  }
  const id = db.insertedId(r, 'ai_plans');
  return conn.get('SELECT * FROM ai_plans WHERE id=?', [id]);
}

/**
 * Chuyen chan doan thanh viec THAT SU: moi nguyen nhan -> 1 task co nguoi/agent
 * chiu trach nhiem, han, cach xac minh.
 *
 * Phan loai (§IV.2):
 *   A. Co the tu thuc thi  : co tool + du lieu + quyen + cach xac minh -> worker.
 *   B. Can AI phan tich    : giao agent phu hop, KHONG dua vao worker thuc thi tool.
 *   C. Can con nguoi       : nhan su that qua workforce.pickAssignee hoac fallback.
 * Khong bao gio tao task "queued" khong co nguoi/agent phu trach.
 */
async function delegatePlan(conn, plan, diagnosis) {
  const created = [];
  const causes = Array.isArray(diagnosis.root_causes) ? diagnosis.root_causes.slice(0, 5) : [];
  // V15.1: nguon luc do PLANNING ENGINE quyet dinh (allocate) - khong lap lai
  // logic phan bo o day. Allocate xet phong ban, agent, tai dang lam, quyen.
  const planning = require('./planning');
  // KHONG nuot loi DB cua allocate: loi phai noi len (event retry co gioi han /
  // fallback nguoi), khong duoc lang le coi nhu "khong phan bo duoc".
  const allocation = causes.length
    ? await planning.allocate(conn, causes.map((rc) => ({
      cause: rc.cause, dept: registry.DEPARTMENT_AGENTS.some((a) => a.dept === rc.dept) ? rc.dept : 'ceo',
      tool: rc.tool || null, verifiable: rc.verifiable === true,
    })))
    : null;

  for (let i = 0; i < causes.length; i += 1) {
    const rc = causes[i];
    const alloc = allocation ? allocation[i] : null;
    const dept = alloc ? alloc.dept : (registry.DEPARTMENT_AGENTS.some((a) => a.dept === rc.dept) ? rc.dept : 'ceo');
    const agent = registry.agentForDept(dept);

    let assigneeUser = alloc ? alloc.assignee_user : null;
    let assigneeAgent = alloc ? alloc.assignee_agent : (agent ? agent.key : null);
    let kind = alloc ? alloc.kind : 'analysis';
    // Nguoi phu trach that trong phong ban khi agent khong co / qua tai.
    if (!assigneeUser && (!agent || rc.confidence === 'low' || rc.needs_human === true)) {
      // Loi DB phai noi len, khong duoc coi nhu "khong co nguoi".
      const pick = await workforce.pickAssignee(conn, { dept_code: dept });
      if (pick && pick.user_id) { assigneeUser = pick.user_id; assigneeAgent = null; kind = 'human'; }
    }
    if (!assigneeUser && !assigneeAgent) {
      // Khong co executor: mo hang doi nguoi va khong tao task gia "dang chay".
      await conn.run(
        "INSERT INTO ai_fallback(agent_key,reason,severity,status,payload) VALUES(?,?,?,'open',?)",
        [dept, `Khong co nguoi/agent phu trach: ${String(rc.cause || '').slice(0, 200)}`,
          diagnosis.severity === 'high' ? 'high' : 'normal', JSON.stringify({ plan: plan.code, cause: rc.cause }).slice(0, 2000)]
      );
      continue;
    }
    const method = kind === 'execution' && !rc.needs_human && rc.confidence !== 'low'
      ? verifierForTool(rc.tool) : null;
    const t = await tasks.createTask(conn, {
      objective: String(rc.cause || 'Xu ly nguyen nhan').slice(0, 2000),
      instructions: JSON.stringify({
        plan: plan.code, evidence: rc.evidence || null, confidence: rc.confidence || null,
        tool: method, args: rc.args || null, kind: method ? 'execution' : 'human',
      }),
      dept_code: dept,
      assignee_agent: assigneeAgent,
      assignee_user: assigneeUser,
      priority: diagnosis.severity === 'high' ? 'high' : (diagnosis.severity === 'medium' ? 'normal' : 'low'),
      plan_id: plan.id,
      source: 'plan',
      autonomy_level: rc.confidence === 'low' ? 2 : 1,
      requires_verification: true,
      verification_method: method || 'human:evidence',
      idempotency_key: `plan:${plan.id}:cause:${crypto.createHash('sha1').update(String(rc.cause)).digest('hex').slice(0, 12)}`,
      created_by_agent: 'orchestrator',
    });
    if (!method && !assigneeUser) {
      await tasks.openFallbackOnce(conn, { taskId: t.id, agentKey: assigneeAgent,
        reason: 'Can nguoi danh gia va cung cap bang chung', payload: { plan: plan.code, tool: rc.tool || null } });
    }
    created.push({ task_id: t.id, code: t.code, dept, agent: assigneeAgent, user: assigneeUser, kind: method ? kind : 'human', cause: rc.cause });
  }
  return created;
}

// ---------------------------------------------------------------------------
// VONG LAP CHINH
// ---------------------------------------------------------------------------
/**
 * Xu ly 1 su kien: Observe -> Understand -> Diagnose -> Decide -> Plan -> Delegate.
 * EXECUTE/VERIFY do gateway lam khi task duoc chay (worker), LEARN ghi lai o day.
 */
async function handleEvent(ev) {
  // F-09: event phai dung contract. Version la / khong hop le KHONG duoc xu ly
  // mu (co the lam sai du lieu) va KHONG duoc bo qua im lang.
  const verdict = require('./event-integrity').validateEvent(ev);
  if (!verdict.ok) {
    logger.warn('ai event khong hop le', { event_id: ev.id, type: ev.event_type, reason: verdict.reason });
    // Fencing DAY DU: event_id + owner + generation + status + lease con song.
    const fence = eventFence(ev);
    const fp = [verdict.reason, ev.id, ...fence.params];
    if (verdict.action === 'defer' && Number(ev.attempts || 0) < MAX_ATTEMPTS) {
      // Producer moi hon consumer: tra event ve hang doi, xu ly sau khi nang cap.
      const r = await db.run(`UPDATE ai_events SET status='pending', locked_until=NOW()+INTERVAL '15 minutes', locked_by=NULL, last_error=? WHERE id=?${fence.sql}`, fp);
      if (!Number(r?.changes || 0)) return { stale: true, reason: 'consumer khong con giu event' };
      return { deferred: true, reason: verdict.reason };
    }
    // Khong bao gio xu ly duoc: dua vao hang doi nguoi de dieu tra.
    const r = await db.run(`UPDATE ai_events SET status='dead', locked_until=NULL, locked_by=NULL, last_error=? WHERE id=?${fence.sql}`, fp);
    if (!Number(r?.changes || 0)) return { stale: true, reason: 'consumer khong con giu event' };
    return { dead_letter: true, reason: verdict.reason };
  }

  // Su kien do Department AI phat hien: da co finding + hanh dong de xuat tu
  // agent_svc. Central AI giao viec THAT theo de xuat do (khong chan doan lai).
  if (ev.event_type === 'agent_finding') return handleAgentFinding(ev);

  // Quy trinh don hang la XAC DINH (kiem tra du lieu, giao viec theo buoc), khong
  // phai chan doan nguyen nhan => di thang playbook rieng, KHONG qua
  // diagnose.js/reasoning.js (tranh goi LLM khong can thiet).
  if (ORDER_EVENTS.has(ev.event_type)) return handleOrderEvent(ev);

  const issue = Object.prototype.hasOwnProperty.call(EVENT_TO_ISSUE, ev.event_type)
    ? EVENT_TO_ISSUE[ev.event_type]
    : null;

  // UNDERSTAND: khong co su kien nghiep vu => khong bia van de.
  if (!issue) {
    return eventTransaction(ev, async (c) => {
      const plan = await createPlan(c, {
        objective: `Ghi nhan su kien ${ev.event_type}`,
        dept_code: ev.dept_code || null,
        diagnosis: { note: 'Su kien khong phai van de dieu hanh; chi cap nhat context', event: ev.event_type },
        decision: { action: 'noop', reason: 'Khong co playbook chan doan can thiet' },
        trigger_event_id: ev.id, status: 'completed', autonomy_level: 1,
      });
      return { plan_id: plan.id, status: 'noop' };
    });
  }

  // DIAGNOSE tren du lieu THAT (trong tx rieng, chi doc).
  //
  // V15: khong chi chay playbook 1 phong ban. Context Engine gom ngu canh theo
  // truc (company/department/employee/entity/temporal) co provenance, roi
  // Central Reasoning hoi cac domain lien quan, so sanh bang chung, tim mau
  // thuan, danh gia do tin cay va nguyen nhan kha nang nhat.
  const legacySignals = await diagnoseLib.collectSignals(db);
  const legacyDiag = await diagnoseLib.diagnose(db, issue, legacySignals);
  let enterprise = null;
  let diagnosis = legacyDiag;
  try {
    const contextLib = require('./context');
    const reasoning = require('./reasoning');
    enterprise = await contextLib.collectCached(null, { depts: ev.dept_code ? [ev.dept_code] : [], includeState: true });
    const rca = await reasoning.analyzeRootCause(db, issue, { state: enterprise.state, diagnosis: legacyDiag });
    // Giu lai truong cu (severity/is_problem/root_causes) de khong pha vo
    // delegatePlan + API dang dung, nhung bo sung ket luan xuyen phong ban.
    diagnosis = {
      ...legacyDiag,
      severity: rca.severity,
      is_problem: rca.is_problem,
      root_causes: (rca.likely_causes || []).length
        ? rca.likely_causes.map((x) => ({
          cause: x.cause, dept: x.dept, confidence: x.kind === 'fact' ? 'high' : (x.kind === 'strong_inference' ? 'medium' : 'low'),
          evidence: x.evidence || null,
        }))
        : legacyDiag.root_causes,
      reasoning: {
        method: rca.method, confidence: rca.confidence, domains: rca.domains,
        conflicts: rca.conflicts, missing_information: rca.missing_information,
        dependency_chain: rca.dependency_chain, summary: reasoning.explain(rca).slice(0, 4000),
      },
      evidence_graph: (rca.findings || []).slice(0, 20),
      context_fingerprint: enterprise.fingerprint,
    };
  } catch (e) {
    // Loi tang reasoning khong duoc lam mat chan doan co san.
    logger.warn('enterprise reasoning fail', { issue, msg: String(e.message).slice(0, 200) });
    diagnosis = { ...legacyDiag, reasoning: { method: 'deterministic', error: String(e.message).slice(0, 200) } };
  }

  // DECIDE: chi lap ke hoach khi THAT SU co van de (is_problem) hoac du lieu thieu
  // du de ket luan (thi moi can nguoi/them du lieu) — khong tao task voi van de gia.
  //
  // KHONG duoc coi "khong biet" la "binh thuong": diagnosis.unknownData() bao when
  // severity='unknown', is_problem=null hoac co note "khong doc duoc/chua co playbook".
  const isProblem = diagnosis.is_problem === true;
  const unknown = isUnknownDiagnosis(diagnosis);
  if (!isProblem && !unknown) {
    return eventTransaction(ev, async (c) => {
      const plan = await createPlan(c, {
        objective: `Kiem tra ${issue}: khong thay van de`,
        dept_code: ev.dept_code || null, diagnosis,
        decision: { action: 'noop', reason: diagnosis.finding || 'Khong co van de tu du lieu hien tai' },
        trigger_event_id: ev.id, status: 'completed', autonomy_level: 1,
      });
      return { plan_id: plan.id, status: 'noop' };
    });
  }

  return eventTransaction(ev, async (c) => {
    const plan = await createPlan(c, {
      objective: `Xu ly ${issue}: ${String(diagnosis.finding || '').slice(0, 200)}`,
      dept_code: ev.dept_code || null, diagnosis,
      decision: {
        action: unknown ? 'needs_human' : 'delegate',
        severity: diagnosis.severity || null,
        reason: unknown ? 'Du lieu khong du de ket luan nhan qua' : 'Co nguyen nhan cu the tu du lieu',
      },
      trigger_event_id: ev.id, status: 'running',
      autonomy_level: unknown ? 2 : 1,
    });

    // V15 DECISION ENGINE: tu ket qua reasoning tao decision object co cau truc
    // (governance 0..4, uu tien tinh bang cong thuc, phuong an). Khong tu nang
    // muc tu chu; muc 3/4 luon cho nguoi.
    let decisionRow = null;
    try {
      const decisionLib = require('./decision');
      const reasoning = require('./reasoning');
      // Dung lai RCA da luu trong plan de decision va finding cung mot nguon.
      const rca = {
        issue,
        symptoms: [diagnosis.finding].filter(Boolean),
        severity: diagnosis.severity,
        is_problem: diagnosis.is_problem === true,
        likely_causes: (diagnosis.root_causes || []).map((rc) => ({
          cause: rc.cause, dept: rc.dept,
          kind: rc.confidence === 'high' ? 'strong_inference' : rc.confidence === 'medium' ? 'weak_inference' : 'hypothesis',
          confidence: rc.confidence === 'high' ? 0.8 : rc.confidence === 'medium' ? 0.55 : 0.25,
          evidence: rc.evidence || null,
        })),
        findings: diagnosis.evidence_graph || [],
        conflicts: diagnosis.reasoning?.conflicts || [],
        missing_information: diagnosis.reasoning?.missing_information || [],
        confidence: diagnosis.reasoning?.confidence || reasoning.assessConfidence(diagnosis.evidence_graph || []),
        business_impact: {
          area: issue, quantified: false,
          note: diagnosis.finding ? String(diagnosis.finding).slice(0, 300) : 'Chua dinh luong duoc',
        },
      };
      decisionRow = await decisionLib.createDecision(c, { rca, planId: plan.id, deptCode: ev.dept_code || null });
      await c.run('UPDATE ai_plans SET decision_id=? WHERE id=?', [decisionRow.id, plan.id]);
      await decisionLib.recordFindings(c, { planId: plan.id, decisionId: decisionRow.id, findings: diagnosis.evidence_graph || [] });
    } catch (e) {
      logger.warn('decision object fail', { plan: plan.code, msg: String(e.message).slice(0, 200) });
    }

    const assigned = await delegatePlan(c, plan, diagnosis);
    // V15 PLANNING ENGINE: dependency that giua cac task cung 1 plan.
    // Task xu ly nguyen nhan goc di truoc; task xu ly he qua sau no.
    try {
      const planning = require('./planning');
      if (assigned.length > 1) {
        for (let i = 1; i < assigned.length; i += 1) {
          await planning.addDependency(c, assigned[i].task_id, assigned[i - 1].task_id);
        }
      }
    } catch (e) { logger.warn('planning dependency fail', { plan: plan.code, msg: String(e.message).slice(0, 150) }); }

    if (unknown) {
      // F-02: 1 fallback dang mo cho 1 task.
      await require('./tasks').openFallbackOnce(c, {
        taskId: assigned[0]?.task_id || null, agentKey: 'orchestrator',
        reason: String(diagnosis.note || 'Du lieu thieu de ket luan').slice(0, 400),
        severity: 'normal', payload: { plan: plan.code, issue },
      });
    }
    // KHONG ghi learning o day: learning chi nhan ket qua SAU khi execution duoc
    // xac minh (worker) hoac plan dong that (reconcilePlanStatus). Viec mo plan la
    // du lieu dieu hanh, nam trong ai_plans / ai_decisions, khong phai ket qua.
    return { plan_id: plan.id, status: 'running', waiting_human: unknown || assigned.some((t) => t.kind === 'human'), tasks: assigned, decision: decisionRow ? { id: decisionRow.id, code: decisionRow.code, governance: decisionRow.governance_level, priority: decisionRow.priority_score } : null };
  });
}

/**
 * Xu ly finding cua Department AI: tao plan + task theo de xuat that.
 * Chi de xuat KHONG requires_human duoc tao task tu dong; viec can nguoi
 * (level 3) dua thang vao ai_fallback de nguoi co tham quyen quyet dinh.
 */
async function handleAgentFinding(ev) {
  const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload || '{}') : (ev.payload || {});
  const agent = ev.dept_code && registry.agentForDept(ev.dept_code);
  if (!agent || agent.key !== payload.agent) {
    throw new AppError('FORBIDDEN', 'Agent khong khop phong ban cua su kien', 403);
  }
  const agentKey = agent.key;
  const dept = agent.dept;
  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const actions = Array.isArray(payload.actions) ? payload.actions : [];

  return eventTransaction(ev, async (c) => {
    const plan = await createPlan(c, {
      objective: `Xu ly phat hien tu ${agentKey || 'agent'}: ${String(findings[0]?.message || payload.status || '').slice(0, 200)}`,
      dept_code: dept,
      diagnosis: { agent: agentKey, status: payload.status || null, findings: findings.slice(0, 5), reasoning: payload.reasoning || null },
      decision: { action: actions.length ? 'delegate' : 'needs_human', reason: actions.length ? 'Agent de xuat hanh dong' : 'Chi co phat hien, chua co hanh dong' },
      trigger_event_id: ev.id, status: 'running', autonomy_level: 1,
    });

    const created = [];
    const humanQueued = [];
    const rejected = [];
    const { TOOL_OWNER_DEPT } = require('./gateway');
    for (const a of actions.slice(0, 5)) {
      if (!a || typeof a.tool !== 'string' || (a.args != null && (typeof a.args !== 'object' || Array.isArray(a.args)))) {
        rejected.push({ tool: null, reason: 'De xuat hoac tham so khong hop le' });
        continue;
      }
      if (a.requires_human) {
        const r = await c.run(
          "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(NULL,?,?,?,'open',?)",
          [agentKey, String(`Can nguoi: ${a.why || a.tool}`).slice(0, 400), 'high',
            JSON.stringify({ plan: plan.code, tool: a.tool, args: a.args || null }).slice(0, 3000)]
        );
        humanQueued.push({ fallback_id: db.insertedId(r, 'ai_fallback'), tool: a.tool });
        continue;
      }
      // Tool phai co THAT trong registry; neu khong, task se chac chan bi tu choi
      // o gateway => chi tao viec rac roi vao retry/fallback. Ghi nhan de nguoi biet.
      const toolName = String(a.tool || '').trim();
      if (!verifierForTool(toolName)) {
        rejected.push({ tool: a.tool || null, reason: 'tool hoac verifier khong co trong registry' });
        continue;
      }
      // Chu so huu nghiep vu: agent phong ban khac (va khong phai orchestrator)
      // thi khong duoc thay the => giao viec se vo nghia.
      const ownerDept = TOOL_OWNER_DEPT[toolName];
      if (ownerDept && agentKey && agentKey !== 'orchestrator') {
        const ownerAgent = registry.agentForDept(ownerDept);
        if (ownerAgent && ownerAgent.key !== agentKey) {
          rejected.push({ tool: toolName, reason: `thuoc ${ownerDept} AI (${ownerAgent.key})` });
          continue;
        }
      }
      // Only the plan and tool policy grant autonomy. The gateway routes
      // actions above the plan's ceiling to human review.
      const level = require('./policy').getToolSpec(toolName).maxLevel;
      const t = await tasks.createTask(c, {
        objective: String(a.why || `Thuc thi ${a.tool}`).slice(0, 2000),
        instructions: JSON.stringify({ plan: plan.code, tool: toolName, args: a.args || null }),
        dept_code: dept,
        assignee_agent: agentKey,
        priority: findings.some((f) => f.severity === 'critical' || f.severity === 'high') ? 'high' : 'normal',
        plan_id: plan.id, source: 'plan',
        autonomy_level: Math.min(level, Number(plan.autonomy_level) || 1),
        requires_verification: true,
        verification_method: toolName,
        idempotency_key: `agent_finding:${plan.id}:${toolName}:${crypto.createHash('sha1').update(JSON.stringify(a.args || {})).digest('hex').slice(0, 10)}`,
        created_by_agent: 'orchestrator',
      });
      created.push({ task_id: t.id, code: t.code, tool: toolName, agent: agentKey });
    }

    if (!actions.length) {
      // Khong co hanh dong nao: dua phat hien cho nguoi, khong de im lang.
      await c.run(
        "INSERT INTO ai_fallback(agent_key,reason,severity,status,payload) VALUES(?,?,?,'open',?)",
        [agentKey, String(findings[0]?.message || 'Agent phat hien van de khong co hanh dong').slice(0, 400),
          findings.some((f) => f.severity === 'critical') ? 'urgent' : 'normal', JSON.stringify({ plan: plan.code }).slice(0, 2000)]
      );
    } else if (rejected.length) {
      // Co de xuat nhung KHONG tao duoc viec nao (tool sai/ngoai mien) => phai co
      // nguoi biet, khong duoc dong plan trong im lang.
      await c.run(
        "INSERT INTO ai_fallback(agent_key,reason,severity,status,payload) VALUES(?,?,?,'open',?)",
        [agentKey, String(`De xuat khong thuc thi duoc: ${rejected.map((r) => r.tool + ' (' + r.reason + ')').join('; ')}`).slice(0, 400),
          'normal', JSON.stringify({ plan: plan.code, rejected }).slice(0, 3000)]
      );
    }
    return { plan_id: plan.id, status: 'running', waiting_human: !actions.length || !!(humanQueued.length || rejected.length), tasks: created, human: humanQueued, rejected };
  });
}

// Keep plan status for API clients. Outcome describes delivery, independently
// of whether the new plan has already finished.
async function processEvent(ev, signal) {
  const started = Date.now();
  const stale = { status: 'stale', outcome: 'stale' };
  let renewing = null;
  let lost = false;
  const timer = setInterval(() => {
    if (lost || renewing) return;
    renewing = renewEventLease(ev)
      .then((ok) => { lost = !ok; })
      .catch(() => { lost = true; })
      .finally(() => { renewing = null; });
  }, Math.max(1000, EVENT_LEASE_MINUTES * 20000));
  timer.unref();
  let result;
  let failure;
  try {
    if (!await stillEventOwner(ev)) return stale;
    signal?.throwIfAborted();
    result = await handleEvent(ev);
  } catch (err) {
    failure = err;
  } finally {
    clearInterval(timer);
    await renewing;
  }
  // The handler has already committed these fenced transitions and released
  // the lease. A concurrent heartbeat can legitimately observe zero rows.
  if (result?.deferred || result?.dead_letter) {
    const outcome = result.deferred ? 'deferred' : 'dead_letter';
    return { ...result, status: outcome, outcome };
  }
  if (failure?.code === 'COMMIT_UNKNOWN') throw failure;
  if (lost || result?.stale || failure?.code === 'STALE_CLAIM') return stale;
  const cancelled = !!signal?.aborted && !result;
  const error = failure && !cancelled ? logger.redactMeta(String(failure.message || failure)).slice(0, 200) : null;
  if (error) logger.error('ai event fail', { event_id:ev.id, type:ev.event_type, attempt:ev.attempts,
    order_id:ev.entity_type === 'orders' ? ev.entity_id : undefined, code:failure.code, duration_ms:Date.now()-started });
  // Only the conditional UPDATE can confirm ownership at acknowledgement.
  const permanent = ['AUTH', 'FORBIDDEN', 'VALIDATION', 'CONFLICT'].includes(failure?.code);
  const settled = await settleEvent(ev.id, { ok: !!result && !failure, claim: ev, error, cancelled, permanent });
  if (!settled) return stale;
  if (settled !== 'completed') return { status: settled, outcome: settled, ...(error && { error }) };
  const outcome = result.waiting_human || result.status === 'needs_human' ? 'waiting_human'
    : ['cancelled', 'failed'].includes(result.status) ? result.status : 'completed';
  return { ...result, outcome };
}

/** Claim only when this consumer is ready to start handling the next event. */
async function runOnce({ limit = MAX_EVENTS_PER_RUN, signal } = {}) {
  const batch = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 20));
  const results = [];
  while (results.length < batch && !signal?.aborted) {
    const [ev] = await claimEvents(1);
    if (!ev) break;
    const meta = { event_id: ev.id, type: ev.event_type };
    try {
      results.push({ ...meta, ...await processEvent(ev, signal) });
    } catch (err) {
      // Unknown commit outcome: let the lease expire. Never ACK a second time.
      logger.error('ai event settle fail', { event_id: ev.id, code: err.code });
      const outcome = err.code === 'COMMIT_UNKNOWN' ? 'unknown' : 'failed';
      results.push({ ...meta, status: outcome, outcome });
      break;
    }
  }
  if (signal?.aborted) return { claimed: results.length, results, plans_settled: 0, replanned: 0, alerts: null };
  // Ke hoach khong con task mo thi phai duoc dong (khong de 'running' vinh vien).
  // Xu ly o day de ca plan chi-co-task-phan-tich (khong qua worker) cung duoc dong.
  let plansSettled = 0;
  try {
    const open = await db.query(
      "SELECT id FROM ai_plans WHERE status IN ('proposed','running','needs_human') ORDER BY id DESC LIMIT 50"
    );
    for (const p of open) {
      if (await reconcilePlanStatus(db, p.id)) plansSettled += 1;
    }
  } catch (e) { logger.warn('reconcile plans fail', { msg: String(e.message).slice(0, 150) }); }

  // V15 REPLANNING: plan dang chay co trigger that (task that bai, qua han, KPI
  // lech, can nguoi) => tao plan moi co lien ket, khong sua plan cu, khong vong
  // lap vo han (replan.js tu escalate khi vuot gioi han).
  let replanned = 0;
  try {
    const sweep = await require('./replan').sweep({ limit: 10 });
    replanned = sweep.replanned;
  } catch (e) { logger.warn('replan sweep fail', { msg: String(e.message).slice(0, 150) }); }
  // F-05: sinh canh bao backlog sau moi vong (dedupe, tu dong dong khi het van de).
  let alerts = null;
  try { alerts = await require('./event-integrity').raiseBacklogAlerts(db); } catch (e) { logger.warn('backlog alert fail', { msg: String(e.message).slice(0, 150) }); }
  return { claimed: results.length, results, plans_settled: plansSettled, replanned, alerts };
}

/**
 * Tinh trang hang doi AI + danh tinh thuc thi (cho /api/ready va control-tower).
 * Doc tu DB that: pending events, event cu nhat dang cho, co executor hay khong.
 */
async function queueStatus(conn = null, user = null) {
  const scope = require('./scope-guard');
  const all = !user || scope.scopeParams(user).all;
  const events = user ? scope.deptScopeWhere(user) : { sql: 'TRUE', params: [] };
  const fallback = user ? scope.fallbackScopeWhere(user) : { sql: 'TRUE', params: [] };
  const c = conn && typeof conn.get === 'function' ? conn : db;
  // Observability KHONG duoc lam hong /api/ready, nhung cung KHONG duoc bao
  // "0 event" khi thuc chat la loi DB: ghi lai db_error de nguoi van hanh phan biet
  // "hang doi rong" voi "khong doc duoc hang doi".
  const dbErrors = [];
  const safeGet = async (sql, params, label) => {
    try { return await c.get(sql, params); } catch (e) {
      dbErrors.push({ query: label, error: String(e.message || e).slice(0, 200) });
      return null;
    }
  };
  const pending = await safeGet(`SELECT COUNT(*) c, MIN(created_at) oldest FROM ai_events WHERE status='pending' AND ${events.sql}`, events.params, 'ai_events.pending');
  const processing = await safeGet(`SELECT COUNT(*) c FROM ai_events WHERE status='processing' AND ${events.sql}`, events.params, 'ai_events.processing');
  const fallbackOpen = await safeGet(`SELECT COUNT(*) c FROM ai_fallback f WHERE status IN ('open','taken_over') AND ${fallback.sql}`, fallback.params, 'ai_fallback.open');
  // Executor: cau hinh tuong minh (AI_EXECUTOR_USER) va user do co hoat dong khong.
  const configured = Number(process.env.AI_EXECUTOR_USER || 0);
  let executor = null;
  let executorActive = false;
  if (Number.isInteger(configured) && configured > 0) {
    executor = await safeGet('SELECT id, username, role, account_status FROM users WHERE id=?', [configured], 'users.executor');
    executorActive = !!(executor && String(executor.account_status || 'active') === 'active');
  }
  const oldest = pending && pending.oldest ? pending.oldest : null;
  // F-05: lag theo tung loai event + canh bao dang mo (khong chi tong so).
  let backlog = null;
  let alerts = [];
  try {
    const ev = require('./event-integrity');
    backlog = await ev.measureBacklog(c, { user });
    if (all) alerts = await ev.openAlerts(c, { limit: 20 });
  } catch (e) {
    dbErrors.push({ query: 'event-integrity', error: String(e.message || e).slice(0, 200) });
  }
  return {
    // Rong danh sach = so lieu doc duoc tu DB; co phan tu = so lieu KHONG dang tin.
    db_error: dbErrors.length ? dbErrors : null,
    db_ok: dbErrors.length === 0,
    events: {
      pending: Number(pending?.c || 0),
      processing: Number(processing?.c || 0),
      oldest_pending_at: oldest,
      oldest_pending_age_sec: oldest ? Math.max(0, Math.round((Date.now() - new Date(oldest).getTime()) / 1000)) : 0,
      breaching: backlog ? backlog.totals.breaching : 0,
      by_type: backlog ? backlog.groups : [],
    },
    alerts: alerts.map((a) => ({ id: a.id, key: a.alert_key, severity: a.severity, event_type: a.event_type, age_sec: a.age_sec, occurrences: a.occurrences })),
    executor: {
      configured_user_id: all ? configured || null : null,
      username: all && executor ? executor.username : null,
      active: executorActive,
      // Khong co executor => task roi ai_fallback, can nguoi xu ly.
      fallback_reason: executorActive ? null : (configured ? 'AI_EXECUTOR_USER khong ton tai hoac khong hoat dong' : 'Chua cau hinh AI_EXECUTOR_USER'),
    },
    fallback_open: Number(fallbackOpen?.c || 0),
    realtime_kick: String(process.env.AI_REALTIME_KICK || '1') !== '0',
  };
}

/**
 * Trang thai 12 agent + orchestrator tu DB that (khong bia "online").
 *
 * V15.2: `user` (tuy chon) ap dung PHAM VI PHONG BAN tai nguon du lieu.
 * Khong truyen user = nguoi goi noi bo (worker/tool da co scope rieng) => day du.
 * Co user => agent ngoai pham vi bi loai, agent dung chung chi con metadata
 * van hanh (khong budget/heartbeat). Khong tu mo quyen theo ten role.
 */
async function agentStatus(conn, user = null) {
  const c = conn && conn.run ? conn : db;
  const rows = await c.query('SELECT * FROM ai_agents ORDER BY key');
  const byKey = new Map(rows.map((r) => [String(r.key), r]));
  const list = registry.listAgents().map((a) => {
    const r = byKey.get(a.key) || null;
    return {
      key: a.key, name: a.name, dept: a.dept, mission: a.mission, modelTier: a.modelTier,
      // Chua dang ky trong ai_agents => 'not_registered', KHONG tu nhan 'online'.
      status: r ? r.status : 'not_registered',
      circuit_state: r ? r.circuit_state : null,
      last_heartbeat_at: r ? r.last_heartbeat_at : null,
      budget: r ? { daily: Number(r.daily_token_budget || 0), used: Number(r.tokens_used_today || 0) } : null,
    };
  });
  // Pham vi phong ban (V15.2): loc + redact theo nguoi xem THUC SU.
  if (!user) return list;
  return require('./scope-guard').filterAgentStatus(user, list);
}

/** Seed su kien dieu hanh hang ngay tu du lieu THAT (idempotent theo ngay). */
async function seedDailyEvents() {
  const db = require('../../common/db');
  const day = db.todayVN();
  const seeds = [];

  // 1) Cong no qua han THAT SU (khong phai AR > 0).
  const od = await db.get("SELECT COUNT(*) c, SUM(amount-paid) s FROM debts WHERE type='receivable' AND status IN ('open','overdue') AND amount > paid AND due_date < ?", [day]);
  if (Number(od?.c || 0) > 0) {
    seeds.push({ event_type: 'debt_overdue', entity_type: 'debts', entity_id: null, dept_code: 'finance',
      payload: { count: Number(od.c), amount: od.s ?? 0 }, dedupe_key: `debt_overdue:${day}` });
  }
  // 2) Ton kho duoi nguong (ton la tong stock_moves, nguong la stock_alert).
  const low = await db.get(
    `SELECT COUNT(*) c FROM (
       SELECT p.sku, p.stock_alert, COALESCE((SELECT SUM(qty) FROM stock_moves s WHERE s.product_sku=p.sku),0) AS stock
         FROM products p) x WHERE x.stock <= x.stock_alert`
  );
  if (Number(low?.c || 0) > 0) {
    seeds.push({ event_type: 'stock_low', entity_type: 'products', entity_id: null, dept_code: 'supply',
      payload: { count: Number(low.c) }, dedupe_key: `stock_low:${day}` });
  }
  // 3) Ticket tre SLA.
  const sla = await db.get("SELECT COUNT(*) c FROM tickets WHERE status IN ('open','processing') AND sla_due IS NOT NULL AND sla_due < ?", [new Date().toISOString()]);
  if (Number(sla?.c || 0) > 0) {
    seeds.push({ event_type: 'sla_breach', entity_type: 'tickets', entity_id: null, dept_code: 'cskh',
      payload: { count: Number(sla.c) }, dedupe_key: `sla_breach:${day}` });
  }
  // 4) IT incident P1 dang mo.
  const it = await db.get("SELECT COUNT(*) c FROM it_incidents WHERE severity='p1' AND status IN ('open','fixing')");
  if (Number(it?.c || 0) > 0) {
    seeds.push({ event_type: 'it_incident', entity_type: 'it_incidents', entity_id: null, dept_code: 'it',
      payload: { p1_open: Number(it.c) }, dedupe_key: `it_incident:${day}` });
  }
  // 5) Doanh thu giam so voi ky truoc (du lieu that tu orders).
  try {
    const rev = await diagnoseLib.revenueSplit(db);
    const cur = Number(rev?.current?.revenue || 0), prev = Number(rev?.previous?.revenue || 0);
    // prev = 0 => khong biet (khong duoc coi la -100%).
    if (prev > 0 && cur < prev) {
      const delta = Math.round(((cur - prev) / prev) * 1000) / 10;
      seeds.push({ event_type: 'revenue_drop', entity_type: 'orders', entity_id: null, dept_code: 'sales',
        payload: { delta_pct: delta, current: cur, previous: prev }, dedupe_key: `revenue_drop:${day}` });
    }
  } catch { /* thieu du lieu => khong seed (khong bia) */ }

  let queued = 0;
  for (const s of seeds) {
    const r = await emitEvent({ ...s, required: true });
    if (r && r.queued) queued += 1;
  }
  return { seeded: seeds.length, queued };
}

/** Dang ky agent vao ai_agents (idempotent) de circuit breaker/status co cho dua.
 *  Chi dang ky khi phong ban ton tai (FK that), khong tao phong ban gia. */
async function ensureAgents() {
  const rows = registry.listAgents();
  let synced = 0;
  let skipped = 0;
  for (const a of rows) {
    const dept = await db.get('SELECT code FROM departments WHERE code=?', [a.dept]);
    if (!dept) { skipped += 1; continue; }   // phong ban chua ton tai => khong tao gia
    await db.run(
      `INSERT INTO ai_agents(key,name,department,kind,status,model_tier,config)
       VALUES(?,?,?,?, 'online', ?, ?)
       ON CONFLICT(key) DO UPDATE SET name=excluded.name, department=excluded.department,
         model_tier=excluded.model_tier, updated_at=CURRENT_TIMESTAMP`,
      [a.key, a.name, a.dept, a.key === 'orchestrator' ? 'orchestrator' : 'department', a.modelTier,
        JSON.stringify({ kpis: a.kpis || [], canDiagnose: a.canDiagnose || [], handoff: a.handoff || [] }).slice(0, 4000)]
    );
    synced += 1;
  }
  return { synced, skipped, total: rows.length };
}

/**
 * Dong plan khi moi viec cua no da ket thuc: plan khong duoc phep "running" mai.
 * Tinh tu du lieu THAT cua task con:
 *   - con task mo                      -> giu 'running'
 *   - tat ca completed                 -> 'completed'
 *   - khong con task mo, co task failed/escalated -> 'failed'
 *   - khong con task mo, chi bi huy    -> 'cancelled'
 *   - con fallback mo cho task cua plan -> 'needs_human'
 * Tra ve trang thai moi (hoac null neu khong doi).
 */
async function reconcilePlanStatus(conn, planId) {
  const db = require('../../common/db');
  const c = (conn && conn.run) ? conn : db;
  if (!planId) return null;
  const p = await c.get('SELECT id, status FROM ai_plans WHERE id=?', [planId]);
  if (!p) return null;
  if (['completed', 'failed', 'cancelled'].includes(String(p.status))) return null; // da dong: khong mo lai
  const t = await c.get(
    `SELECT
       SUM(CASE WHEN status NOT IN ('completed','cancelled','failed','escalated') THEN 1 ELSE 0 END) AS open,
       SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS done,
       SUM(CASE WHEN status IN ('failed','escalated') THEN 1 ELSE 0 END) AS bad,
       SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS cancelled,
       COUNT(*) AS total
     FROM ai_tasks WHERE plan_id=?`, [planId]
  );
  const open = Number(t?.open || 0), done = Number(t?.done || 0), bad = Number(t?.bad || 0);
  const total = Number(t?.total || 0), cancelled = Number(t?.cancelled || 0);
  if (open > 0 || total === 0) {
    // Con viec mo nhung da co nguoi tiep quan => plan can nguoi, khong phai "dang chay".
    const fb = await c.get(
      `SELECT f.id FROM ai_fallback f JOIN ai_tasks t ON t.id=f.task_id
        WHERE t.plan_id=? AND f.status IN ('open','taken_over') LIMIT 1`, [planId]
    );
    if ((fb || total === 0) && p.status !== 'needs_human') {
      const changed = await c.run("UPDATE ai_plans SET status='needs_human', updated_at=? WHERE id=? AND status IN ('proposed','running')", [new Date().toISOString(), planId]);
      return changed.changes ? 'needs_human' : null;
    }
    return null;
  }
  const next = bad > 0 ? 'failed' : (done > 0 ? 'completed' : 'cancelled');
  const plan = await c.get('SELECT * FROM ai_plans WHERE id=?', [planId]);
  const r = await c.run(
    "UPDATE ai_plans SET status=?, updated_at=?, completed_at=? WHERE id=? AND status IN ('proposed','running','needs_human')",
    [next, new Date().toISOString(), new Date().toISOString(), planId]
  );
  if (!Number(r?.changes || 0)) return null;

  // LEARN: ghi ket qua THAT so voi du doan luc lap ke hoach (khong chi doan).
  // Du doan = chan doan/ quyet dinh cua plan; thuc te = ket qua task con.
  try {
    const parse = (v) => { try { return v ? (typeof v === 'string' ? JSON.parse(v) : v) : null; } catch { return null; } };
    const predicted = {
      severity: parse(plan?.diagnosis)?.severity || null,
      action: parse(plan?.decision)?.action || null,
      causes: (parse(plan?.diagnosis)?.root_causes || []).length,
    };
    const actual = { tasks: total, completed: done, failed_or_escalated: bad, cancelled };
    const deviation = {
      // Du doan "co the tu xu ly" nhung that bai het => lech huong.
      outcome_mismatch: (predicted.action === 'delegate') && done === 0 && bad > 0,
      completion_rate: total ? Math.round((done / total) * 1000) / 10 : null,
    };
    const outcome = next === 'completed' ? 'success' : (done > 0 ? 'partial' : (next === 'failed' ? 'failed' : 'abandoned'));
    await c.run(
      'INSERT INTO ai_learnings(plan_id,outcome,predicted,actual,deviation,notes) VALUES(?,?,?,?,?,?)',
      [planId, outcome, JSON.stringify(predicted), JSON.stringify(actual), JSON.stringify(deviation),
        `Plan ${plan?.code || planId} dong: ${next}`]
    );
  } catch (e) {
    // Ghi bai hoc loi khong duoc lam rollback viec dong plan.
    try { require('../../common/logger').warn('learn write fail', { plan: planId, msg: String(e.message).slice(0, 150) }); } catch { /* bo qua */ }
  }
  void cancelled;
  return next;
}

module.exports = {
  emitEvent, claimEvents, finishEvent, stillEventOwner, renewEventLease, eventFence, CONSUMER_ID,
  createPlan, delegatePlan, handleEvent, handleAgentFinding,
  runOnce, agentStatus, seedDailyEvents, ensureAgents, reconcilePlanStatus, EVENT_TO_ISSUE, MAX_ATTEMPTS,
  queueStatus,
  measureBacklog: (...a) => require('./event-integrity').measureBacklog(...a),
  raiseBacklogAlerts: (...a) => require('./event-integrity').raiseBacklogAlerts(...a),
  openAlerts: (...a) => require('./event-integrity').openAlerts(...a),
};
