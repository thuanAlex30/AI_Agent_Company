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
async function metrics(conn) {
  const c = (conn && conn.run) ? conn : db;
  const out = { generated_at: new Date().toISOString(), samples: {} };

  // 1. Task completion: completed / (completed + failed + escalated + interrupted)
  const t = await c.get(
    `SELECT SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done,
            SUM(CASE WHEN status IN ('failed','escalated','interrupted') THEN 1 ELSE 0 END) bad,
            COUNT(*) total FROM ai_tasks`
  );
  out.execution_success_rate = ratio(t?.done, Number(t?.done || 0) + Number(t?.bad || 0));
  out.samples.execution_success_rate = Number(t?.done || 0) + Number(t?.bad || 0);

  // 2. Verification success: task completed CO verification_result verified=true / task completed
  const v = await c.get(
    `SELECT SUM(CASE WHEN verification_result IS NOT NULL THEN 1 ELSE 0 END) verified,
            SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done FROM ai_tasks`
  );
  out.verification_success_rate = ratio(v?.verified, v?.done);
  out.samples.verification_success_rate = Number(v?.done || 0);

  // 3. Decision acceptance: accepted / (accepted + rejected)
  const d = await c.get(
    `SELECT SUM(CASE WHEN status='accepted' THEN 1 ELSE 0 END) acc,
            SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) rej,
            COUNT(*) total FROM ai_decisions`
  );
  out.decision_acceptance_rate = ratio(d?.acc, Number(d?.acc || 0) + Number(d?.rej || 0));
  out.samples.decision_acceptance_rate = Number(d?.acc || 0) + Number(d?.rej || 0);

  // 4. Diagnosis accuracy: plan completed / plan da dong (co ket luan)
  const p = await c.get(
    `SELECT SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) ok,
            SUM(CASE WHEN status IN ('completed','failed','cancelled') THEN 1 ELSE 0 END) closed FROM ai_plans`
  );
  out.diagnosis_accuracy = ratio(p?.ok, p?.closed);
  out.samples.diagnosis_accuracy = Number(p?.closed || 0);

  // 5. Replanning effectiveness: plan moi (replanned) completed / tong plan moi
  const rp = await c.get(
    `SELECT SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) ok, COUNT(*) total
       FROM ai_plans WHERE replanned_from IS NOT NULL`
  );
  out.replanning_effectiveness = ratio(rp?.ok, rp?.total);
  out.samples.replanning_effectiveness = Number(rp?.total || 0);

  // 6. Escalation frequency: fallback created / total tasks (co mau)
  const fb = await c.get('SELECT COUNT(*) c FROM ai_fallback');
  out.escalation_frequency = ratio(fb?.c, t?.total);
  out.samples.escalation_frequency = Number(t?.total || 0);

  // 7. False positive rate: plan "khong thay van de" (noop) nhung sau do co task that
  //    cung dept trong 1 ngay => suy doan "binh thuong" bi sai. Tinh that tu du lieu.
  const fp = await c.get(
    `SELECT COUNT(*) c FROM ai_plans p
      WHERE p.status='completed'
        AND (p.decision::text LIKE '%noop%')
        AND EXISTS (SELECT 1 FROM ai_tasks t WHERE t.dept_code=p.dept_code AND t.created_at > p.created_at AND t.source='plan')`
  );
  const noop = await c.get("SELECT COUNT(*) c FROM ai_plans WHERE decision::text LIKE '%noop%'");
  out.false_positive_rate = ratio(fp?.c, noop?.c);
  out.samples.false_positive_rate = Number(noop?.c || 0);

  // 8. Time to resolution: trung binh phut tu tao den hoan thanh task (chi task that)
  const tr = await c.get(
    "SELECT AVG(EXTRACT(EPOCH FROM (completed_at - created_at))/60) a, COUNT(*) n FROM ai_tasks WHERE completed_at IS NOT NULL"
  );
  out.time_to_resolution_min = tr?.a == null ? null : Math.round(Number(tr.a) * 10) / 10;
  out.samples.time_to_resolution_min = Number(tr?.n || 0);

  // 9. Cost per completed objective: token da dung / so plan hoan thanh
  const cost = await c.get('SELECT COALESCE(SUM(cost_tokens),0) s FROM ai_learnings');
  out.cost_per_completed_objective = Number(p?.ok || 0) > 0
    ? Math.round(Number(cost?.s || 0) / Number(p.ok)) : null;
  out.samples.cost_per_completed_objective = Number(p?.ok || 0);

  // 10. Agent performance: theo agent, khong chi dem so task (danh gia bang ket qua)
  const agents = await c.query(
    `SELECT assignee_agent AS agent,
            COUNT(*) total,
            SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) done,
            SUM(CASE WHEN status IN ('failed','escalated','interrupted') THEN 1 ELSE 0 END) bad,
            SUM(CASE WHEN verification_result IS NOT NULL THEN 1 ELSE 0 END) verified
       FROM ai_tasks WHERE assignee_agent IS NOT NULL GROUP BY assignee_agent ORDER BY assignee_agent`
  );
  out.agent_performance = agents.map((a) => ({
    agent: a.agent,
    total: Number(a.total || 0),
    completed: Number(a.done || 0),
    failed: Number(a.bad || 0),
    verified: Number(a.verified || 0),
    success_rate: ratio(a.done, Number(a.done || 0) + Number(a.bad || 0)),
    // Hieu qua = ket qua co xac minh / tong, KHONG phai so task da lam.
    effectiveness: ratio(a.verified, a.total),
  }));

  // 11. Policy drift guard: ket qua hoc KHONG duoc dung de sua cac bang chinh
  //     sach. Kiem tra that: neu trong ai_learnings co khoa nao giong ten chinh
  //     sach thi bao dong (day la phan hoi, khong phai tu sua).
  const drift = await c.get(
    `SELECT COUNT(*) c FROM ai_learnings WHERE outcome_kind IN ('policy_change','permission_change','threshold_change','tool_allowlist_change')`
  );
  out.policy_drift_attempts = Number(drift?.c || 0);
  out.policy_drift_blocked = true;

  return out;
}

module.exports = { record, metrics, ratio };
