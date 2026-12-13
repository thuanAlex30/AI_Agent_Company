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
const registry = require('./registry');
const diagnoseLib = require('./diagnose');
const workforce = require('./workforce');
const tasks = require('./tasks');

const MAX_EVENTS_PER_RUN = Number(process.env.AI_MAX_EVENTS_PER_RUN || 20);
const MAX_ATTEMPTS = Number(process.env.AI_EVENT_MAX_ATTEMPTS || 5);
const EVENT_LEASE_MINUTES = Number(process.env.AI_EVENT_LEASE_MINUTES || 15);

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
const EVENT_TO_ISSUE = {
  revenue_drop: 'revenue_drop',
  order_created: null,            // khong phai van de; chi de cap nhat context
  order_approval_pending: null,
  debt_overdue: 'cash_gap',
  stock_low: 'stock_out_risk',
  ticket_created: null,
  sla_breach: 'sla_breach',
  // Su co IT la van de HA TANG, khong phai SLA khach hang: playbook rieng.
  it_incident: 'it_incident',
  qa_failure: null,
  risk_created: null,
  purchase_order: null,
  shipment_status: null,
  employee_absence: null,
  payment: null,
};

// ---------------------------------------------------------------------------
// EVENTS (P0-07): hang doi su kien ben vung, dedupe, khong mat khi AI loi.
// ---------------------------------------------------------------------------
async function emitEvent({ event_type, entity_type = null, entity_id = null, dept_code = null, payload = null, dedupe_key = null }) {
  if (!event_type) return null;
  const key = dedupe_key || `${event_type}:${entity_type || '-'}:${entity_id ?? '-'}`;
  try {
    const r = await db.run(
      'INSERT INTO ai_events(event_type,entity_type,entity_id,dept_code,payload,dedupe_key) VALUES(?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING',
      [event_type, entity_type, entity_id, dept_code, payload ? JSON.stringify(payload).slice(0, 4000) : null, key]
    );
    return { queued: Number(r.changes || 0) > 0, dedupe_key: key };
  } catch (e) {
    // Su kien khong duoc phep lam hong nghiep vu chinh (po/payment van thanh cong).
    logger.warn('ai event emit fail', { msg: String(e.message).slice(0, 200), event_type });
    return null;
  }
}

/**
 * Claim event nguyen tu co LEASE: event dang processing qua han duoc thu hoi
 * (process chet / restart khong de event ket vinh vien).
 */
async function claimEvents(limit = MAX_EVENTS_PER_RUN) {
  const now = new Date().toISOString();
  const until = new Date(Date.now() + EVENT_LEASE_MINUTES * 60000).toISOString();
  // 1. Thu hoi lease het han (chua xu ly xong, khong phai 'done').
  await db.run(
    "UPDATE ai_events SET status='pending', locked_until=NULL, locked_by=NULL, last_error=COALESCE(last_error,'lease het han') WHERE status='processing' AND locked_until IS NOT NULL AND locked_until < ?",
    [now]
  );
  // 2. Claim nguyen tu: UPDATE ... RETURNING de 2 instance khong cung xu ly 1 event.
  const rows = await db.query(
    `UPDATE ai_events SET status='processing', attempts=attempts+1, locked_until=?, locked_by=?
      WHERE id IN (SELECT id FROM ai_events WHERE status='pending' ORDER BY id
                   LIMIT ${Number(limit) || 20} FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [until, `pid:${process.pid}`]
  );
  return rows || [];
}

async function finishEvent(id, { ok, error = null }) {
  if (ok) {
    await db.run("UPDATE ai_events SET status='done', processed_at=?, last_error=NULL, locked_until=NULL, locked_by=NULL WHERE id=?", [new Date().toISOString(), id]);
    return;
  }
  const ev = await db.get('SELECT attempts FROM ai_events WHERE id=?', [id]);
  const dead = Number(ev?.attempts || 0) >= MAX_ATTEMPTS;
  await db.run("UPDATE ai_events SET status=?, last_error=?, locked_until=NULL, locked_by=NULL WHERE id=?",
    [dead ? 'dead' : 'pending', String(error || '').slice(0, 500), id]);
  if (dead) {
    // Het thu lai => dua vao hang doi nguoi, khong im lang mat su kien.
    await db.run("INSERT INTO ai_fallback(agent_key,reason,severity,status,payload) VALUES(?,?,'normal','open',?)",
      ['orchestrator', 'Su kien dieu hanh bi loi qua so lan thu', JSON.stringify({ event_id: id, error: String(error || '').slice(0, 300) })]);
  }
}

// ---------------------------------------------------------------------------
// PLAN / DELEGATE
// ---------------------------------------------------------------------------
async function createPlan(conn, { objective, dept_code = null, diagnosis = null, decision = null, trigger_event_id = null, autonomy_level = 1, agentKey = 'orchestrator', status = 'proposed' }) {
  const code = newPlanCode();
  const r = await conn.run(
    'INSERT INTO ai_plans(code,trigger_event_id,objective,dept_code,diagnosis,decision,autonomy_level,status,created_by_agent) VALUES(?,?,?,?,?,?,?,?,?)',
    [code, trigger_event_id, String(objective).slice(0, 1000), dept_code,
      diagnosis ? JSON.stringify(diagnosis).slice(0, 20000) : null,
      decision ? JSON.stringify(decision).slice(0, 20000) : null,
      autonomy_level, status, agentKey]
  );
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
  for (const rc of causes) {
    const dept = registry.DEPARTMENT_AGENTS.some((a) => a.dept === rc.dept) ? rc.dept : 'ceo';
    const agent = registry.agentForDept(dept);

    // Xac dinh executor theo to chuc THAT, khong doan.
    let assigneeUser = null;
    let assigneeAgent = agent ? agent.key : null;
    let kind = 'analysis';                    // B: AI phan tich
    if (rc.tool && rc.verifiable) kind = 'execution';   // A: co tool + xac minh
    if (!agent || rc.confidence === 'low' || rc.needs_human === true) {
      // C: can nguoi that trong phong ban; khong co ai => fallback, KHONG tao
      // task "queued" mo coi.
      const pick = await workforce.pickAssignee(conn, { dept_code: dept }).catch(() => null);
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
    const t = await tasks.createTask(conn, {
      objective: String(rc.cause || 'Xu ly nguyen nhan').slice(0, 2000),
      instructions: JSON.stringify({
        plan: plan.code, evidence: rc.evidence || null, confidence: rc.confidence || null,
        tool: rc.tool || null, args: rc.args || null, kind,
      }).slice(0, 8000),
      dept_code: dept,
      assignee_agent: assigneeAgent,
      assignee_user: assigneeUser,
      priority: diagnosis.severity === 'high' ? 'high' : (diagnosis.severity === 'medium' ? 'normal' : 'low'),
      plan_id: plan.id,
      source: 'plan',
      autonomy_level: rc.confidence === 'low' ? 2 : 1,
      requires_verification: true,
      verification_method: rc.evidence ? 'du lieu nghiep vu doi chieu (xem instructions)' : 'xac minh thu cong co bang chung',
      idempotency_key: `plan:${plan.id}:cause:${crypto.createHash('sha1').update(String(rc.cause)).digest('hex').slice(0, 12)}`,
      created_by_agent: 'orchestrator',
    });
    created.push({ task_id: t.id, code: t.code, dept, agent: assigneeAgent, user: assigneeUser, kind, cause: rc.cause });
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
  // Su kien do Department AI phat hien: da co finding + hanh dong de xuat tu
  // agent_svc. Central AI giao viec THAT theo de xuat do (khong chan doan lai).
  if (ev.event_type === 'agent_finding') return handleAgentFinding(ev);

  const issue = Object.prototype.hasOwnProperty.call(EVENT_TO_ISSUE, ev.event_type)
    ? EVENT_TO_ISSUE[ev.event_type]
    : null;

  // UNDERSTAND: khong co su kien nghiep vu => khong bia van de.
  if (!issue) {
    return db.tx(async (c) => {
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
  const signals = await diagnoseLib.collectSignals(db);
  const diagnosis = await diagnoseLib.diagnose(db, issue, signals);

  // DECIDE: chi lap ke hoach khi THAT SU co van de (is_problem) hoac du lieu thieu
  // du de ket luan (thi moi can nguoi/them du lieu) — khong tao task voi van de gia.
  //
  // KHONG duoc coi "khong biet" la "binh thuong": diagnosis.unknownData() bao when
  // severity='unknown', is_problem=null hoac co note "khong doc duoc/chua co playbook".
  const isProblem = diagnosis.is_problem === true;
  const unknown = isUnknownDiagnosis(diagnosis);
  if (!isProblem && !unknown) {
    return db.tx(async (c) => {
      const plan = await createPlan(c, {
        objective: `Kiem tra ${issue}: khong thay van de`,
        dept_code: ev.dept_code || null, diagnosis,
        decision: { action: 'noop', reason: diagnosis.finding || 'Khong co van de tu du lieu hien tai' },
        trigger_event_id: ev.id, status: 'completed', autonomy_level: 1,
      });
      await c.run(
        'INSERT INTO ai_learnings(plan_id,outcome,actual,notes) VALUES(?,?,?,?)',
        [plan.id, 'success', JSON.stringify({ issue, is_problem: false }).slice(0, 4000), 'Khong can hanh dong']
      );
      return { plan_id: plan.id, status: 'noop' };
    });
  }

  return db.tx(async (c) => {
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
    const assigned = await delegatePlan(c, plan, diagnosis);
    if (unknown) {
      await c.run("INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(?,?,?,?,'open',?)",
        [assigned[0]?.task_id || null, 'orchestrator', String(diagnosis.note || 'Du lieu thieu de ket luan').slice(0, 400),
          'normal', JSON.stringify({ plan: plan.code, issue }).slice(0, 2000)]);
    }
    await c.run(
      'INSERT INTO ai_learnings(plan_id,outcome,predicted,actual,notes) VALUES(?,?,?,?,?)',
      [plan.id, assigned.length ? 'partial' : 'abandoned',
        JSON.stringify({ severity: diagnosis.severity, causes: diagnosis.root_causes?.length || 0 }).slice(0, 4000),
        JSON.stringify({ tasks: assigned.length }).slice(0, 4000),
        String(diagnosis.finding || '').slice(0, 1000)]
    );
    return { plan_id: plan.id, status: 'running', tasks: assigned };
  });
}

/**
 * Xu ly finding cua Department AI: tao plan + task theo de xuat that.
 * Chi de xuat KHONG requires_human duoc tao task tu dong; viec can nguoi
 * (level 3) dua thang vao ai_fallback de nguoi co tham quyen quyet dinh.
 */
async function handleAgentFinding(ev) {
  const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload || '{}') : (ev.payload || {});
  const agentKey = payload.agent || null;
  const dept = ev.dept_code || (agentKey && registry.getAgent(agentKey).dept) || null;
  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const actions = Array.isArray(payload.actions) ? payload.actions : [];

  return db.tx(async (c) => {
    const plan = await createPlan(c, {
      objective: `Xu ly phat hien tu ${agentKey || 'agent'}: ${String(findings[0]?.message || payload.status || '').slice(0, 200)}`,
      dept_code: dept,
      diagnosis: { agent: agentKey, status: payload.status || null, findings: findings.slice(0, 5), reasoning: payload.reasoning || null },
      decision: { action: actions.length ? 'delegate' : 'needs_human', reason: actions.length ? 'Agent de xuat hanh dong' : 'Chi co phat hien, chua co hanh dong' },
      trigger_event_id: ev.id, status: 'running', autonomy_level: 1,
    });

    const created = [];
    const humanQueued = [];
    for (const a of actions.slice(0, 5)) {
      if (a.requires_human) {
        const r = await c.run(
          "INSERT INTO ai_fallback(task_id,agent_key,reason,severity,status,payload) VALUES(NULL,?,?,?,'open',?)",
          [agentKey, String(`Can nguoi: ${a.why || a.tool}`).slice(0, 400), 'high',
            JSON.stringify({ plan: plan.code, tool: a.tool, args: a.args || null }).slice(0, 3000)]
        );
        humanQueued.push({ fallback_id: db.insertedId(r, 'ai_fallback'), tool: a.tool });
        continue;
      }
      const assignee = agentKey ? registry.getAgent(agentKey) : registry.agentForDept(dept);
      const t = await tasks.createTask(c, {
        objective: String(a.why || `Thuc thi ${a.tool}`).slice(0, 2000),
        instructions: JSON.stringify({ plan: plan.code, tool: a.tool, args: a.args || null }).slice(0, 8000),
        dept_code: dept,
        assignee_agent: assignee ? assignee.key : null,
        priority: findings.some((f) => f.severity === 'critical' || f.severity === 'high') ? 'high' : 'normal',
        plan_id: plan.id, source: 'plan',
        autonomy_level: Number(a.level || 1),
        requires_verification: true,
        verification_method: 'du lieu nghiep vu doi chieu sau thuc thi',
        idempotency_key: `agent_finding:${plan.id}:${a.tool}:${crypto.createHash('sha1').update(JSON.stringify(a.args || {})).digest('hex').slice(0, 10)}`,
        created_by_agent: 'orchestrator',
      });
      created.push({ task_id: t.id, code: t.code, tool: a.tool, agent: assignee ? assignee.key : null });
    }

    if (!actions.length) {
      // Khong co hanh dong nao: dua phat hien cho nguoi, khong de im lang.
      await c.run(
        "INSERT INTO ai_fallback(agent_key,reason,severity,status,payload) VALUES(?,?,?,'open',?)",
        [agentKey, String(findings[0]?.message || 'Agent phat hien van de khong co hanh dong').slice(0, 400),
          findings.some((f) => f.severity === 'critical') ? 'urgent' : 'normal', JSON.stringify({ plan: plan.code }).slice(0, 2000)]
      );
    }
    await c.run(
      'INSERT INTO ai_learnings(plan_id,outcome,predicted,actual,notes) VALUES(?,?,?,?,?)',
      [plan.id, created.length ? 'partial' : 'abandoned',
        JSON.stringify({ findings: findings.length, actions: actions.length }).slice(0, 4000),
        JSON.stringify({ tasks: created.length, human: humanQueued.length }).slice(0, 4000),
        String(findings[0]?.message || '').slice(0, 1000)]
    );
    return { plan_id: plan.id, status: 'running', tasks: created, human: humanQueued };
  });
}

/** 1 vong xu ly hang doi su kien (goi tu cron/worker, khong setInterval). */
async function runOnce({ limit = MAX_EVENTS_PER_RUN } = {}) {
  const events = await claimEvents(limit);
  const results = [];
  for (const ev of events) {
    try {
      const r = await handleEvent(ev);
      await finishEvent(ev.id, { ok: true });
      results.push({ event_id: ev.id, type: ev.event_type, ...r });
    } catch (e) {
      logger.error('ai event fail', { event_id: ev.id, msg: String(e.message).slice(0, 300) });
      await finishEvent(ev.id, { ok: false, error: e.message });
      results.push({ event_id: ev.id, type: ev.event_type, error: String(e.message).slice(0, 200) });
    }
  }
  return { claimed: events.length, results };
}

/** Trang thai 12 agent + orchestrator tu DB that (khong bia "online"). */
async function agentStatus(conn) {
  const c = conn && conn.run ? conn : db;
  const rows = await c.query('SELECT * FROM ai_agents ORDER BY key');
  const byKey = new Map(rows.map((r) => [String(r.key), r]));
  return registry.listAgents().map((a) => {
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
}

/** Seed su kien dieu hanh hang ngay tu du lieu THAT (idempotent theo ngay). */
async function seedDailyEvents() {
  const db = require('../../common/db');
  const day = db.todayVN();
  const seeds = [];

  // 1) Cong no qua han THAT SU (khong phai AR > 0).
  const od = await db.get("SELECT COUNT(*) c, SUM(amount-paid) s FROM debts WHERE status='open' AND due_date IS NOT NULL AND due_date < ?", [day]);
  if (Number(od?.c || 0) > 0) {
    seeds.push({ event_type: 'debt_overdue', entity_type: 'debts', entity_id: null, dept_code: 'finance',
      payload: { count: Number(od.c), amount: Number(od.s || 0) }, dedupe_key: `debt_overdue:${day}` });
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
    const r = await emitEvent(s);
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

module.exports = {
  emitEvent, claimEvents, finishEvent, createPlan, delegatePlan, handleEvent, handleAgentFinding,
  runOnce, agentStatus, seedDailyEvents, ensureAgents, EVENT_TO_ISSUE, MAX_ATTEMPTS,
};
