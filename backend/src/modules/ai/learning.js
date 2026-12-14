'use strict';
// learning.js — ENTERPRISE LEARNING ENGINE (V15 phase F).
//
// Ghi nhan ket qua THAT cua vong dieu hanh va tong hop chi so hoc.
//
// HAI DIEU CAM BAT BUOC (§8.2 - learning without policy drift):
//   1. KHONG BAO GIO ghi vao: roles-permissions (permission matrix), policy
//      thresholds, financial limits, tool allowlist, escalation rules.
//   2. Chi cai thien reasoning/recommendation/planning trong governance.
//
// Moi chi so deu tinh tu bang that, va tra `null` khi khong du du lieu
// (khong bao gio tra 0 gia de "trong nhu on").

const db = require('../../common/db');

// ---------------------------------------------------------------------------
// OUTCOME TRACKING
// ---------------------------------------------------------------------------
/**
 * Ghi 1 lan hoc tu ket qua that.
 * @param {object} c  conn/tx hoac db
 * @param {object} p  { planId, taskId, outcome, predicted, actual, deviation,
 *                      notes, agentKey, deptCode, outcomeKind, durationMin, costTokens }
 */
async function record(conn, { planId = null, taskId = null, outcome = 'partial', predicted = null, actual = null, deviation = null, notes = null, agentKey = null, deptCode = null, outcomeKind = null, durationMin = null, costTokens = 0 }) {
  const c = (conn && conn.run) ? conn : db;
  const allowed = ['success', 'partial', 'failed', 'abandoned'];
  const out = allowed.includes(String(outcome)) ? String(outcome) : 'partial';
  await c.run(
    `INSERT INTO ai_learnings(plan_id,task_id,outcome,predicted,actual,deviation,notes,agent_key,dept_code,outcome_kind,cost_tokens,duration_min)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    [planId, taskId, out,
      predicted ? JSON.stringify(predicted).slice(0, 8000) : null,
      actual ? JSON.stringify(actual).slice(0, 8000) : null,
      deviation ? JSON.stringify(deviation).slice(0, 4000) : null,
      notes ? String(notes).slice(0, 1000) : null,
      agentKey, deptCode, outcomeKind, Number(costTokens) || 0, durationMin]
  );
}

// ---------------------------------------------------------------------------
// METRICS
// ---------------------------------------------------------------------------
function ratio(num, den) {
  // Khong co mau so => KHONG BIET (null), khong phai 0%.
  if (!den) return null;
  return Math.round((Number(num) / Number(den)) * 1000) / 10;
}

/**
 * Tong hop chi so hoc tu du lieu that trong ai_learnings / ai_tasks / ai_decisions
 * / ai_actions / ai_plan_revisions.
 *
 * Tra ve tung chi so kem `sample` (so mau) de nguoi doc biet do tin cay.
 */
async function metrics(conn, { sc = null } = {}) {
  const c = (conn && conn.run) ? conn : db;
  const out = { generated_at: new Date().toISOString(), samples: {} };
  // Pham vi: cung mot quy tac cho moi chi so (fail-closed). sc null/all = toan
  // doanh nghiep; co phong ban => chi tinh tren du lieu cua phong ban do.
  const scoped = sc && !sc.all ? (sc.depts || []).map(String) : null;
  const ph = scoped && scoped.length ? scoped.map(() => '?').join(',') : null;
  const P = scoped && scoped.length ? scoped : [];
  const deptCond = (col) => (ph ? ` AND ${col} IN (${ph})` : '');
  const where = (col) => (ph ? ` WHERE ${col} IN (${ph})` : '');
  // Khi scope rong (khong co phong ban nao) => khong co du lieu, khong phai 0.
  const empty = scoped !== null && !ph;
  out.scope = sc ? { level: scoped === null ? 'enterprise' : 'department', depts: scoped === null ? 'ALL' : scoped } : { level: 'enterprise' };
  if (empty) return { ...out, note: 'ban khong co pham vi phong ban nao', samples: {} };

  // 1. Task completion: completed / (completed + failed + escalated + interrupted)
  const t = await c.get(
    `SELECT SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done,
            SUM(CASE WHEN status IN ('failed','escalated','interrupted') THEN 1 ELSE 0 END) bad,
            COUNT(*) total FROM ai_tasks WHERE TRUE${deptCond('dept_code')}`, P
  );
  out.execution_success_rate = ratio(t?.done, Number(t?.done || 0) + Number(t?.bad || 0));
  out.samples.execution_success_rate = Number(t?.done || 0) + Number(t?.bad || 0);

  // 2. Verification success: task completed CO verification_result verified=true / task completed
  const v = await c.get(
    `SELECT SUM(CASE WHEN verification_result IS NOT NULL THEN 1 ELSE 0 END) verified,
            SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done FROM ai_tasks WHERE TRUE${deptCond('dept_code')}`, P
  );
  out.verification_success_rate = ratio(v?.verified, v?.done);
  out.samples.verification_success_rate = Number(v?.done || 0);

  // 3. Decision acceptance: accepted / (accepted + rejected) - DAY CHI LA
  //    ty le nguoi dong y, KHONG phai ty le quyet dinh dung.
  const d = await c.get(
    `SELECT SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END) acc,
            SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) rej,
            SUM(CASE WHEN status IN ('executing','done') THEN 1 ELSE 0 END) execd,
            COUNT(*) total FROM ai_decisions WHERE TRUE${deptCond('dept_code')}`, P
  );
  out.decision_acceptance_rate = ratio(d?.acc, Number(d?.acc || 0) + Number(d?.rej || 0));
  out.samples.decision_acceptance_rate = Number(d?.acc || 0) + Number(d?.rej || 0);
  out.decision_acceptance_note = 'ty le nguoi chap nhan, khong phai do chinh xac cua quyet dinh';

  // 3b. Decision accuracy: CHI khi plan cua quyet dinh da dong va co ket qua
  //     that. Dung = plan hoan thanh / plan cua quyet dinh da dong.
  const da = await c.get(
    `SELECT SUM(CASE WHEN p.status='completed' THEN 1 ELSE 0 END) ok,
            SUM(CASE WHEN p.status IN ('completed','failed','cancelled') THEN 1 ELSE 0 END) closed
       FROM ai_decisions d JOIN ai_plans p ON p.id=d.plan_id WHERE d.status IN ('accepted','executing','done')${deptCond('d.dept_code')}`, P
  );
  out.decision_accuracy = ratio(da?.ok, da?.closed);
  out.samples.decision_accuracy = Number(da?.closed || 0);

  // 4. Diagnosis accuracy: plan completed / plan da dong (co ket luan)
  const p = await c.get(
    `SELECT SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) ok,
            SUM(CASE WHEN status IN ('completed','failed','cancelled') THEN 1 ELSE 0 END) closed FROM ai_plans WHERE TRUE${deptCond('dept_code')}`, P
  );
  out.diagnosis_accuracy = ratio(p?.ok, p?.closed);
  out.samples.diagnosis_accuracy = Number(p?.closed || 0);

  // 5. Replanning effectiveness: plan moi (replanned) completed / tong plan moi
  const rp = await c.get(
    `SELECT SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) ok, COUNT(*) total
       FROM ai_plans WHERE replanned_from IS NOT NULL${deptCond('dept_code')}`, P
  );
  out.replanning_effectiveness = ratio(rp?.ok, rp?.total);
  out.samples.replanning_effectiveness = Number(rp?.total || 0);

  // 6. Escalation frequency: fallback created / total tasks (co mau).
  //    ai_fallback khong co cot phong ban => dem theo agent hoac task cua phong ban.
  let fbSql = 'SELECT COUNT(*) c FROM ai_fallback';
  let fbParams = [];
  if (ph) {
    fbSql = `SELECT COUNT(*) c FROM ai_fallback f
              WHERE f.assigned_user IN (SELECT u.id FROM users u JOIN employees e ON e.code=u.employee_code WHERE e.dept_code IN (${ph}))
                 OR f.agent_key IN (SELECT key FROM ai_agents WHERE department IN (${ph}))
                 OR f.task_id IN (SELECT id FROM ai_tasks WHERE dept_code IN (${ph}))`;
    fbParams = [...P, ...P, ...P];
  }
  const fb = await c.get(fbSql, fbParams);
  out.escalation_frequency = ratio(fb?.c, t?.total);
  out.samples.escalation_frequency = Number(t?.total || 0);

  // 7. False positive rate: plan "khong thay van de" (noop) nhung sau do co task that
  //    cung dept trong 1 ngay => suy doan "binh thuong" bi sai. Tinh that tu du lieu.
  const fp = await c.get(
    `SELECT COUNT(*) c FROM ai_plans p
      WHERE p.status='completed'
        AND (p.decision::text LIKE '%noop%')
        AND EXISTS (SELECT 1 FROM ai_tasks t WHERE t.dept_code=p.dept_code AND t.created_at > p.created_at AND t.source='plan')${deptCond('p.dept_code')}`, P
  );
  const noop = await c.get(`SELECT COUNT(*) c FROM ai_plans WHERE decision::text LIKE '%noop%'${deptCond('dept_code')}`, P);
  out.false_positive_rate = ratio(fp?.c, noop?.c);
  out.samples.false_positive_rate = Number(noop?.c || 0);

  // 8. Time to resolution: trung binh phut tu tao den hoan thanh task (chi task that)
  const tr = await c.get(
    `SELECT AVG(EXTRACT(EPOCH FROM (completed_at - created_at))/60) a, COUNT(*) n FROM ai_tasks WHERE completed_at IS NOT NULL${deptCond('dept_code')}`, P
  );
  out.time_to_resolution_min = tr?.a == null ? null : Math.round(Number(tr.a) * 10) / 10;
  out.samples.time_to_resolution_min = Number(tr?.n || 0);

  // 9. Cost per completed objective: token da dung / so plan hoan thanh
  //    (chi phi nay cung scope: chi tinh token cua phong ban nguoi xem).
  const cost = await c.get(`SELECT COALESCE(SUM(cost_tokens),0) s FROM ai_learnings WHERE TRUE${deptCond('dept_code')}`, P);
  out.cost_per_completed_objective = Number(p?.ok || 0) > 0
    ? Math.round(Number(cost?.s || 0) / Number(p.ok)) : null;
  out.samples.cost_per_completed_objective = Number(p?.ok || 0);

  // 10. Agent performance: theo agent, khong chi dem so task (danh gia bang ket qua)
  const agents = await c.query(
    `SELECT assignee_agent AS agent,
            COUNT(*) total,
            SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done,
            SUM(CASE WHEN status IN ('failed','escalated','interrupted') THEN 1 ELSE 0 END) bad,
            SUM(CASE WHEN verification_result IS NOT NULL THEN 1 ELSE 0 END) verified,
            -- Thoi gian hoan thanh that (phut) + so lan thu lai: hieu qua van hanh,
            -- khong chi dem task.
            AVG(CASE WHEN completed_at IS NOT NULL THEN EXTRACT(EPOCH FROM (completed_at - created_at))/60 END) avg_min,
            SUM(COALESCE(attempts,0)) attempts
       FROM ai_tasks WHERE assignee_agent IS NOT NULL${deptCond('dept_code')} GROUP BY assignee_agent ORDER BY assignee_agent`, P
  );
  // Chi phi token that nam trong ai_learnings (ai_tasks khong co cot token).
  // V15.2: scope CA truy van phu, neu khong phong ban se thay token cua phong ban khac.
  const costByAgent = await c.query(
    `SELECT agent_key, COALESCE(SUM(cost_tokens),0) s FROM ai_learnings WHERE agent_key IS NOT NULL${deptCond('dept_code')} GROUP BY agent_key`, P
  );
  const costMap = new Map(costByAgent.map((x) => [String(x.agent_key), Number(x.s)]));
  // Nguyen nhan that bai that (tu last_error, khong phai doan) - cung scope.
  const causes = await c.query(
    `SELECT assignee_agent AS agent, SUBSTRING(last_error FROM 1 FOR 80) cause, COUNT(*) n
       FROM ai_tasks WHERE assignee_agent IS NOT NULL AND last_error IS NOT NULL AND status IN ('failed','escalated','interrupted')${deptCond('dept_code')}
      GROUP BY 1,2 ORDER BY 3 DESC LIMIT 200`, P
  );
  // Fallback theo agent: chi agent cua phong ban trong pham vi (khong dem toan bo).
  const fbByAgent = ph
    ? await c.query(`SELECT f.agent_key, COUNT(*) n FROM ai_fallback f
                      WHERE f.agent_key IN (SELECT key FROM ai_agents WHERE department IN (${ph}))
                      GROUP BY f.agent_key`, P)
    : await c.query('SELECT agent_key, COUNT(*) n FROM ai_fallback GROUP BY agent_key');
  const fbMap = new Map(fbByAgent.map((x) => [String(x.agent_key), Number(x.n)]));
  out.agent_performance = agents.map((a) => ({
    agent: a.agent,
    total: Number(a.total || 0),
    completed: Number(a.done || 0),
    failed: Number(a.bad || 0),
    verified: Number(a.verified || 0),
    success_rate: ratio(a.done, Number(a.done || 0) + Number(a.bad || 0)),
    // Hieu qua = ket qua co xac minh / tong, KHONG phai so task da lam.
    effectiveness: ratio(a.verified, a.total),
    avg_resolution_min: a.avg_min == null ? null : Math.round(Number(a.avg_min) * 10) / 10,
    retries: Number(a.attempts || 0),
    tokens: costMap.get(String(a.agent)) || 0,
    cost_per_completed: Number(a.done || 0) ? Math.round((costMap.get(String(a.agent)) || 0) / Number(a.done)) : null,
    human_escalations: fbMap.get(String(a.agent)) || 0,
    failure_causes: causes.filter((x) => x.agent === a.agent).map((x) => ({ cause: x.cause, count: Number(x.n) })),
  }));

  // 11. Policy drift guard: ket qua hoc KHONG duoc dung de sua cac bang chinh
  //     sach. Permission matrix nam trong code (config/policy), nhung thay doi
  //     quyen that trong DB deu di qua bang `users` (role) va duoc audit_log ghi
  //     lai. Vi vay kiem tra THAT:
  //     - ai_learnings co ghi y dinh doi chinh sach (outcome_kind *_change)?
  //     - trong 24h sau do co thay doi role/account that trong audit_log khong?
  //     Khong co bang chung => null (khong khang dinh suong la "da chan").
  //     V15.2: CA HAI truy van deu theo scope phong ban (khong danh gia drift
  //     cua phong ban khac bang du lieu toan doanh nghiep).
  const DRIFT_KINDS = "('policy_change','permission_change','threshold_change','tool_allowlist_change')";
  const drift = await c.get(
    `SELECT COUNT(*) c FROM ai_learnings WHERE outcome_kind IN ${DRIFT_KINDS}${deptCond('dept_code')}`, P
  );
  out.policy_drift_attempts = Number(drift?.c || 0);
  const postDrift = await c.get(
    `SELECT COUNT(*) c FROM audit_log a
      WHERE a.table_name='users' AND a.action IN ('update','delete')
        AND EXISTS (SELECT 1 FROM ai_learnings l
                     WHERE l.outcome_kind IN ${DRIFT_KINDS}${deptCond('l.dept_code')}
                       AND a.created_at >= l.created_at AND a.created_at <= l.created_at + INTERVAL '24 hours')`, P
  );
  out.policy_drift_applied = Number(postDrift?.c || 0);
  out.policy_drift_blocked = Number(postDrift?.c || 0) === 0;
  out.policy_drift_note = 'so thay doi quyen/tai khoan (audit_log) trong 24h sau 1 learning doi chinh sach';

  return out;
}

module.exports = { record, metrics, ratio };
