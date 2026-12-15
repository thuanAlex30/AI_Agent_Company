// order-playbook.js — quy trinh xu ly DON HANG cho AI (xac dinh, khong chan doan).
//
// Khac voi EVENT_TO_ISSUE (chan doan nguyen nhan qua diagnose/reasoning), don hang
// la quy trinh co buoc ro rang: tao don -> duyet -> thu tien -> giao -> CSKH.
// Vi vay:
//   - Khong goi LLM. Moi ket luan den tu cau truy van DB that.
//   - Moi buoc tao ai_tasks co idempotency_key ON DINH (order + buoc) => chay lai
//     khong sinh task trung.
//   - AI chi tao viec / de xuat; khong tu duyet, khong tu ghi thanh toan.
'use strict';

const db = require('../../common/db');
const logger = require('../../common/logger');

/** Su kien don hang co playbook rieng. */
const ORDER_EVENTS = new Set([
  'order_created', 'order_approval_pending', 'order_approved', 'order_rejected',
  'order_paid', 'order_cancelled', 'order_refunded', 'shipment_status', 'ticket_created',
]);

/**
 * Doc trang thai that cua 1 don de biet con thieu buoc nao.
 * Dung chung cho playbook va cho tool `order.check_fulfillment` (verification).
 */
async function checkFulfillment(c, orderId, sc = null) {
  const o = await c.get('SELECT * FROM orders WHERE id=?', [Number(orderId)]);
  if (!o) return { found: false, order_id: Number(orderId) };
  // Kho da tru chua: stock_moves xuat (qty<0) gan voi MA DON (ref_code).
  // Bang stock_moves khong co ref_id — chi co ref_code, dung dung nhu supply ghi.
  const stockOut = await c.get(
    "SELECT COUNT(*) c FROM stock_moves WHERE ref_code=? AND qty < 0", [o.code]
  ).catch(() => ({ c: 0 }));
  const shipments = await c.query('SELECT id, status, tracking_code FROM shipments WHERE order_id=?', [Number(orderId)]).catch(() => []);
  const debts = await c.query("SELECT id, amount, paid, status FROM debts WHERE order_id=? AND type='receivable'", [Number(orderId)]).catch(() => []);
  const tickets = await c.query('SELECT id, code, status FROM tickets WHERE order_id=?', [Number(orderId)]).catch(() => []);
  const payments = await c.get('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE order_id=?', [Number(orderId)]).catch(() => ({ s: 0 }));

  const needsRelease = !['pending_approval', 'draft', 'cancelled', 'rejected'].includes(String(o.fulfillment_status || ''));
  const out = {
    found: true,
    order_id: Number(o.id),
    code: o.code,
    amount: Number(o.amount || 0),
    source: o.source || null,
    fulfillment_status: o.fulfillment_status || null,
    payment_status: o.payment_status || null,
    released_at: o.released_at || null,
    stock_out_moves: Number(stockOut?.c || 0),
    shipments: shipments.map((s) => ({ id: Number(s.id), status: s.status, tracking_code: s.tracking_code || null })),
    debts: debts.map((d) => ({ id: Number(d.id), amount: Number(d.amount || 0), paid: Number(d.paid || 0), status: d.status })),
    tickets: tickets.map((t) => ({ id: Number(t.id), code: t.code, status: t.status })),
    paid_sum: Number(payments?.s || 0),
  };
  // Thieu gi (chi tinh khi don DA duoc release/khong cho duyet).
  const gaps = [];
  if (needsRelease) {
    if (!out.stock_out_moves) gaps.push('stock_not_issued');
    if (!out.shipments.length) gaps.push('no_shipment');
    if (!out.debts.length) gaps.push('no_receivable');
  }
  if (out.payment_status === 'paid' && out.paid_sum < out.amount) gaps.push('payment_status_mismatch');
  out.gaps = gaps;
  out.ok = gaps.length === 0;
  return out;
}

/** Phong ban cua 1 don: doc tu resource_dept (orders KHONG co cot dept_code). */
async function orderDept(c, orderId) {
  const row = await c.get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['orders', Number(orderId)]);
  return row ? row.dept_code : null;
}

/** Gom thong tin 1 don tu payload event (khong tin payload: doc lai DB). */
async function orderFromEvent(c, ev) {
  const orderId = Number((ev.payload && JSON.parse(ev.payload || '{}').order_id) || ev.entity_id || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) return null;
  return c.get('SELECT * FROM orders WHERE id=?', [orderId]);
}

/** Tao plan + task cho 1 buoc, idempotent. */
async function step(c, { planId, order, suffix, objective, dept, priority = 'normal', tool = null, args = null, verification = null, slaHours = null }) {
  const tasks = require('./tasks');
  const key = `order:${order.id}:${suffix}`;
  const instructions = tool ? JSON.stringify({ tool, args: args || {} }).slice(0, 8000) : null;
  const t = await tasks.createTask(c, {
    objective: String(objective).slice(0, 2000),
    dept_code: dept,
    plan_id: planId,
    priority,
    // source phai thuoc CHECK cua bang ('event','plan','daily_brief','manual','fallback','recovery').
    source: 'plan',
    instructions,
    verification_method: verification,
    idempotency_key: key,
    created_by_agent: 'orchestrator',
    sla_due_at: slaHours ? new Date(Date.now() + slaHours * 3600000).toISOString() : null,
    requires_verification: true,
  });
  return t;
}

/** Giao viec cho nguoi co quyen (workforce) va tra ve task da cap nhat. */
async function assignToHuman(c, task, { dept, preferRole = null, excludeUserId = null }) {
  if (!task || task.deduped) return task;
  const workforce = require('./workforce');
  const pick = await workforce.pickAssignee(c, { dept_code: dept, preferRole, excludeUserId }).catch(() => null);
  if (!pick) return task;   // khong co ai => de hang doi nguoi (fallback o worker)
  const tasks = require('./tasks');
  return tasks.assign(c, task.id, {
    agentKey: task.assignee_agent || null, userId: pick.user_id,
    actor: 'orchestrator', actorType: 'ai', note: `giao cho ${pick.username} (${pick.title || dept})`,
  });
}

/**
 * Xu ly 1 su kien don hang: tao plan + cac task theo buoc.
 * @returns {Promise<{plan_id:number,status:string,steps:string[]}>}
 */
async function handleOrderEvent(ev, { createPlan } = {}) {
  const payload = (() => { try { return JSON.parse(ev.payload || '{}'); } catch { return {}; } })();
  const orderId = Number(payload.order_id || ev.entity_id || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return db.tx(async (c) => {
      const plan = await createPlan(c, {
        objective: `Su kien ${ev.event_type} thieu order_id — khong the xu ly`,
        diagnosis: { note: 'payload khong co order_id', event: ev.event_type },
        decision: { action: 'needs_human', reason: 'Du lieu su kien khong du' },
        trigger_event_id: ev.id, status: 'needs_human', autonomy_level: 1,
      });
      return { plan_id: plan.id, status: 'needs_human', steps: [] };
    });
  }

  return db.tx(async (c) => {
    // Idempotent theo EVENT: event bi retry (lease het han / loi tam) khong duoc
    // tao plan thu 2 cho cung 1 su kien.
    const existing = await c.get('SELECT id, status FROM ai_plans WHERE trigger_event_id=? ORDER BY id LIMIT 1', [ev.id]);
    if (existing) {
      const t = await c.get('SELECT COUNT(*) n FROM ai_tasks WHERE plan_id=?', [existing.id]);
      return { plan_id: Number(existing.id), status: existing.status, steps: [], deduped: true, tasks: Number(t?.n || 0) };
    }
    const order = await c.get('SELECT * FROM orders WHERE id=?', [orderId]);
    if (!order) {
      const plan = await createPlan(c, {
        objective: `Su kien ${ev.event_type}: khong tim thay don ${orderId}`,
        diagnosis: { note: 'don khong ton tai', event: ev.event_type, order_id: orderId },
        decision: { action: 'noop', reason: 'Don khong con ton tai' },
        trigger_event_id: ev.id, status: 'completed', autonomy_level: 1,
      });
      return { plan_id: plan.id, status: 'noop', steps: [] };
    }
    const st = await checkFulfillment(c, orderId);
    const dept = (await orderDept(c, orderId)) || 'sales';
    const plan = await createPlan(c, {
      objective: `Don ${order.code} (${order.amount}) — ${ev.event_type}`,
      dept_code: dept,
      diagnosis: {
        note: `playbook don hang: ${ev.event_type}`,
        event: ev.event_type, order_id: orderId, order_code: order.code,
        fulfillment_status: order.fulfillment_status, payment_status: order.payment_status,
        gaps: st.gaps,
      },
      decision: { action: 'delegate', reason: `Xu ly theo buoc ${ev.event_type}` },
      trigger_event_id: ev.id, status: 'running', autonomy_level: 1,
    });

    const steps = [];
    const done = async (t) => { if (t) steps.push({ task: t.code, id: Number(t.id), deduped: !!t.deduped }); };

    if (ev.event_type === 'order_created') {
      // (1) Kiem tra fulfillment: da tru kho / van don / cong no chua.
      if (st.gaps.length) {
        await done(await step(c, {
          planId: plan.id, order, suffix: 'fulfillment-check',
          objective: `Don ${order.code}: kiem tra thieu buoc xu ly (${st.gaps.join(', ')})`,
          dept: st.gaps.includes('stock_not_issued') || st.gaps.includes('no_shipment') ? 'supply' : 'finance',
          priority: 'high', tool: 'order.check_fulfillment', args: { order_id: orderId },
          verification: 'order.check_fulfillment',
        }));
      }
      // (2) CSKH: cham soc don moi, lien ket ticket.
      await done(await step(c, {
        planId: plan.id, order, suffix: 'cskh-contact',
        objective: `CSKH don ${order.code}: tiep nhan, kiem tra ticket lien ket va phan hoi KH`,
        dept: 'cskh', tool: 'order.check_fulfillment', args: { order_id: orderId },
        verification: 'order.check_fulfillment',
      }));
      // (3) Thong bao noi bo cho Sales.
      await done(await step(c, {
        planId: plan.id, order, suffix: 'sales-notify',
        objective: `Sales: xac nhan don moi ${order.code} (${order.amount})`,
        dept: 'sales', verification: 'order.check_fulfillment',
      }));
    } else if (ev.event_type === 'order_approval_pending') {
      const t = await step(c, {
        planId: plan.id, order, suffix: 'approval',
        objective: `Duyet don ${order.code} (${order.amount}) trong tham quyen`,
        dept, priority: 'high', slaHours: 8,
        tool: 'order.check_fulfillment', args: { order_id: orderId },
        verification: 'order.check_fulfillment',
      });
      // Giao cho NGUOI co quyen duyet that (khong tu duyet).
      await assignToHuman(c, t, { dept, preferRole: 'manager' });
      await done(t);
    } else if (ev.event_type === 'order_approved') {
      // Xac minh releaseOrder da chay (kho, van don, cong no).
      await done(await step(c, {
        planId: plan.id, order, suffix: 'release-verify',
        objective: st.gaps.length
          ? `Don ${order.code} da duyet nhung thieu: ${st.gaps.join(', ')} — xu ly ngay`
          : `Xac minh don ${order.code} da release day du (kho/van don/cong no)`,
        dept: st.gaps.some((g) => g.startsWith('stock') || g === 'no_shipment') ? 'supply' : 'finance',
        priority: st.gaps.length ? 'high' : 'normal',
        tool: 'order.check_fulfillment', args: { order_id: orderId }, verification: 'order.check_fulfillment',
      }));
    } else if (ev.event_type === 'order_rejected') {
      await done(await step(c, {
        planId: plan.id, order, suffix: 'reject-followup',
        objective: `Don ${order.code} bi tu choi: xac minh hoan kho/hoan tien va thong bao KH`,
        dept: 'sales', priority: 'high',
        tool: 'order.check_fulfillment', args: { order_id: orderId }, verification: 'order.check_fulfillment',
      }));
    } else if (ev.event_type === 'order_paid') {
      await done(await step(c, {
        planId: plan.id, order, suffix: 'payment-verify',
        objective: `Doi chieu thanh toan don ${order.code}: payment_status=${order.payment_status}, da thu ${st.paid_sum}/${order.amount}`,
        dept: 'finance', tool: 'order.check_fulfillment', args: { order_id: orderId },
        verification: 'order.check_fulfillment',
      }));
    } else if (ev.event_type === 'shipment_status') {
      const bad = ['failed', 'cancelled'].includes(String(payload.shipment_status || ''));
      await done(await step(c, {
        planId: plan.id, order, suffix: `shipment-${payload.shipment_id || 0}-${payload.shipment_status || 'x'}`,
        objective: bad
          ? `Van don ${payload.shipment_id} cua don ${order.code} ${payload.shipment_status}: xu ly lai va bao KH`
          : `Van don ${payload.shipment_id} cua don ${order.code} -> ${payload.shipment_status}`,
        dept: 'ops', priority: bad ? 'high' : 'normal',
        tool: 'order.check_fulfillment', args: { order_id: orderId }, verification: 'order.check_fulfillment',
      }));
      if (bad) {
        await done(await step(c, {
          planId: plan.id, order, suffix: `shipment-${payload.shipment_id || 0}-cskh`,
          objective: `CSKH: bao khach don ${order.code} bi cham/su co giao hang`,
          dept: 'cskh', priority: 'high', tool: 'order.check_fulfillment', args: { order_id: orderId },
          verification: 'order.check_fulfillment',
        }));
      }
    } else if (ev.event_type === 'order_cancelled' || ev.event_type === 'order_refunded') {
      await done(await step(c, {
        planId: plan.id, order, suffix: `${ev.event_type}-verify`,
        objective: `Xac minh ${ev.event_type === 'order_cancelled' ? 'hoan kho/huy van don' : 'hoan tien/hoan kho'} da ghi nhan cho don ${order.code}`,
        dept: 'finance', priority: 'high',
        tool: 'order.check_fulfillment', args: { order_id: orderId }, verification: 'order.check_fulfillment',
      }));
    } else if (ev.event_type === 'ticket_created') {
      await done(await step(c, {
        planId: plan.id, order, suffix: `ticket-${payload.ticket_id || 0}`,
        objective: `CSKH: phan loai va phan hoi ticket ${payload.ticket_code || payload.ticket_id} cua don ${order.code}`,
        dept: 'cskh', tool: 'order.check_fulfillment', args: { order_id: orderId },
        verification: 'order.check_fulfillment',
      }));
    }

    // Khong co task nao => plan khong treo o 'running'.
    if (!steps.length) {
      await c.run("UPDATE ai_plans SET status='completed', updated_at=? WHERE id=?", [new Date().toISOString(), plan.id]);
    }
    logger.info('order playbook', { order: order.code, event: ev.event_type, plan: plan.id, steps: steps.length });
    return { plan_id: plan.id, status: steps.length ? 'running' : 'completed', steps: steps.map((s) => s.task) };
  });
}

module.exports = { ORDER_EVENTS, handleOrderEvent, checkFulfillment };
