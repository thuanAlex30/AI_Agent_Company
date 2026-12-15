// order-timeline.js — "Agent da lam gi cho don nay" (1 don, du lieu that).
//
// Doc tu DB, khong bia: ai_events lien quan don (entity_id hoac payload.order_id),
// ai_plans duoc trigger boi cac event do, ai_tasks cua cac plan do, ai_actions cua
// cac task do. Dung cho GET /api/orders/:id/ai va timeline tren frontend.
'use strict';

const db = require('../../common/db');

function parseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
}

/**
 * @param conn  conn (tx) hoac null => db
 * @param orderId
 */
async function forOrder(conn, orderId) {
  const c = (conn && typeof conn.get === 'function') ? conn : db;
  const id = Number(orderId);
  const order = await c.get('SELECT id, code, amount, status, fulfillment_status, payment_status, source FROM orders WHERE id=?', [id]);
  if (!order) return { order_id: id, found: false, events: [], plans: [], tasks: [], actions: [] };

  // Event cua don: entity_id = order id, hoac payload mang order_id (van don, ticket...).
  // payload la JSONB tren PostgreSQL => phai CAST sang text truoc khi LIKE.
  const events = await c.query(
    `SELECT id, event_type, entity_type, entity_id, dept_code, status, payload, created_at, processed_at
       FROM ai_events
      WHERE (entity_type='orders' AND entity_id=?)
         OR CAST(payload AS TEXT) LIKE ?
      ORDER BY id ASC LIMIT 200`,
    [id, `%"order_id": ${id}%`]
  );

  const planIds = [];
  const evIds = events.map((e) => Number(e.id));
  let plans = [];
  if (evIds.length) {
    const ph = evIds.map(() => '?').join(',');
    plans = await c.query(
      `SELECT id, code, objective, dept_code, decision, autonomy_level, status, created_at, updated_at
         FROM ai_plans WHERE trigger_event_id IN (${ph}) ORDER BY id ASC`, evIds
    );
    planIds.push(...plans.map((p) => Number(p.id)));
  }
  const taskPh = planIds.length ? planIds.map(() => '?').join(',') : null;
  const tasks = taskPh
    ? await c.query(
      `SELECT id, code, plan_id, objective, dept_code, assignee_agent, assignee_user, priority, status,
              autonomy_level, requires_verification, verification_method, verification_result, sla_due_at, created_at, updated_at
         FROM ai_tasks WHERE plan_id IN (${taskPh}) ORDER BY id ASC`, planIds)
    : [];
  const taskIds = tasks.map((t) => Number(t.id));
    const actions = taskIds.length
    ? await c.query(
      `SELECT id, task_id, agent_key, tool, status, input, output, error, policy_decision, created_at, executed_at
         FROM ai_actions WHERE task_id IN (${taskIds.map(() => '?').join(',')}) ORDER BY id ASC`, taskIds)
    : [];
  return {
    order_id: id, found: true, order,
    events: events.map((e) => ({ ...e, payload: parseJson(e.payload) })),
    plans: plans.map((p) => ({ ...p, decision: parseJson(p.decision) })),
    tasks,
    actions: actions.map((a) => ({ ...a, input: parseJson(a.input), output: parseJson(a.output), policy_decision: parseJson(a.policy_decision) })),
  };
}

module.exports = { forOrder };
