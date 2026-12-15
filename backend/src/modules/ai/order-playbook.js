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
 * Doc SELECT that. Khong nuut loi thanh 0/rong: loi DB phai b len de worker
 * phan loai verification_error (retry/human), khong duoc hieu la "khong co du lieu".
 */
async function strictGet(c, sql, params) {
  return c.get(sql, params);
}
async function strictAll(c, sql, params) {
  return c.query(sql, params);
}

/**
 * Doc trang thai that cua 1 don de biet con thieu buoc nao.
 * Dung chung cho playbook va cho tool `order.check_fulfillment` (verification).
 * Moi truy van loi deu b len (khong catch => khong gia success).
 */
async function checkFulfillment(c, orderId, sc = null) {
  const o = await strictGet(c, 'SELECT * FROM orders WHERE id=?', [Number(orderId)]);
  if (!o) return { found: false, order_id: Number(orderId) };
  // Kho da tru chua: stock_moves xuat (qty<0) gan voi MA DON (ref_code).
  // Bang stock_moves khong co ref_id — chi co ref_code, dung dung nhu supply ghi.
  const stockOut = await strictGet(c,
    "SELECT COUNT(*) c FROM stock_moves WHERE ref_code=? AND qty < 0", [o.code]);
  const shipments = await strictAll(c,
    'SELECT id, status, tracking_code FROM shipments WHERE order_id=?', [Number(orderId)]);
  const debts = await strictAll(c,
    "SELECT id, amount, paid, status FROM debts WHERE order_id=? AND type='receivable'", [Number(orderId)]);
  const tickets = await strictAll(c,
    'SELECT id, code, status FROM tickets WHERE order_id=?', [Number(orderId)]);
  const payments = await strictGet(c,
    'SELECT COALESCE(SUM(amount),0) s FROM payments WHERE order_id=?', [Number(orderId)]);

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

/**
 * VERIFIER RIENG CHO APPROVAL — khong dung checkFulfillment (don pending van 'ok').
 * Dieu kien hoan thanh:
 *  - don con ton tai va khong con o trang thai pending_approval;
 *  - co ban ghi approvals(ref_type='order') da QUYET DINH (approved hoac rejected);
 *  - nguoi quyet co ton tai, tai khoan con hoat dong va co level duoc phep duyet;
 *  - co audit_log Appendix cua quyet dinh (bang chung khong the tu ghi de).
 * Tra { verified, reason, checks, approval, order } — khong nem loi cho du lieu
 * chua dat (tra verified:false de worker tiep tuc cho), NHUNG loi DB nem len.
 */
async function verifyOrderApproval(c, orderId) {
  const order = await strictGet(c, 'SELECT id, code, fulfillment_status, status, updated_at FROM orders WHERE id=?', [Number(orderId)]);
  if (!order) return { verified: false, reason: 'don_khong_ton_tai', checks: [{ check: 'orders.ton_tai', ok: false }] };
  const pending = String(order.fulfillment_status || '') === 'pending_approval';
  const ap = await strictGet(c,
    "SELECT id, status, decided_by, decided_at, level, requester FROM approvals WHERE ref_type='order' AND ref_id=? ORDER BY id DESC LIMIT 1",
    [Number(orderId)]);
  const checks = [{ check: 'orders.ton_tai', ok: true }];
  checks.push({ check: 'orders.khong_con_pending_approval', ok: !pending, status: order.fulfillment_status });
  checks.push({ check: 'approvals.co_quyet_dinh', ok: !!ap && ['approved', 'rejected'].includes(String(ap.status)), status: ap ? ap.status : null });

  let authorityOk = false;
  let actorInfo = null;
  if (ap && ap.decided_by != null) {
    const u = await strictGet(c,
      "SELECT u.id, u.username, u.role, u.approval_level, u.account_status FROM users u WHERE u.id=?",
      [ap.decided_by]);
    actorInfo = u ? { id: u.id, username: u.username, role: u.role } : null;
    const { userLevel, canDecide } = require('../governance/approvals');
    const lvl = String(u?.approval_level || '').trim() || userLevel(null, u?.role);
    authorityOk = !!(u && u.account_status === 'active' && canDecide(lvl, ap.level));
  }
  checks.push({ check: 'approvals.nguoi_duyet_con_quyen', ok: authorityOk, decided_by: ap?.decided_by ?? null, level: ap?.level ?? null });

  const audit = ap ? await strictGet(c,
    "SELECT id FROM audit_log WHERE table_name='approvals' AND record_id=? AND CAST(new_json AS JSON)->>'status' IN ('approved','rejected') LIMIT 1",
    [ap.id]) : null;
  checks.push({ check: 'approvals.co_audit_quyet_dinh', ok: !!audit, audit_id: audit ? Number(audit.id) : null });

  // Rejected la quyet dinh that cua task approval — khong bao gio duoc phep release.
  const decision = String(ap?.status || '');
  const releaseOk = decision === 'approved' && !pending && ['confirmed', 'processing', 'shipping', 'shipped', 'completed', 'done'].includes(String(order.fulfillment_status || ''));
  const checkedAt = new Date().toISOString();
  return {
    verified: checks.every((x) => x.ok) && releaseOk,
    approverIsRequester: !!(ap && ap.decided_by != null && ap.requester != null && Number(ap.decided_by) === Number(ap.requester)),
      reason: pending ? 'don_van_dang_cho_phe_duyet'
        : !ap ? 'khong_co_ban_ghi_phe_duyet'
          : approverIsRequester ? 'nguoi_duyet_la_nguoi_yeu_cau'
            : decision === 'rejected' ? 'da_bi_tu_choi'
              : !authorityOk ? 'nguoi_duyet_khong_du_tham_quyen'
            : !audit ? 'khong_co_audit_quyet_dinh'
              : 'chua_thoa_dieu_kien_release_sau_phe_duyet',
    checks,
    approval: ap ? {
      id: Number(ap.id), status: ap.status, decided_by: ap.decided_by, decided_at: ap.decided_at,
      level: ap.level, requester: ap.requester ?? null,
    } : null,
    decider: actorInfo,
    order: { id: Number(order.id), code: order.code, fulfillment_status: order.fulfillment_status, version: order.updated_at || null },
    checked_at: checkedAt,
    decision_version: String(ap?.decided_at || ''),
  };
}

/** Phong ban cua 1 don: doc tu resource_dept (orders KHONG co cot dept_code). */
async function orderDept(c, orderId) {
  const row = await strictGet(c, 'SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['orders', Number(orderId)]);
  return row ? row.dept_code : null;
}

/** Gom thong tin 1 don tu payload event (khong tin payload: doc lai DB). */
async function orderFromEvent(c, ev) {
  const orderId = Number((ev.payload && JSON.parse(ev.payload || '{}').order_id) || ev.entity_id || 0);
  if (!Number.isInteger(orderId) || orderId <= 0) return null;
  return strictGet(c, 'SELECT * FROM orders WHERE id=?', [orderId]);
}

/** Tao plan + task cho 1 buoc, idempotent. */
async function step(c, { planId, order, suffix, objective, dept, priority = 'normal', tool = null, args = null, verification = null, slaHours = null, orderId = null }) {
  const tasks = require('./tasks');
  const key = `order:${order.id}:${suffix}`;
  // Hanh dong va verification LA HAI PHAN RIENG: action thuc hien cong viec,
  // verification doc lai DB de xac nhan ket qua. Khong dung chung mot tool.
  const instructions = tool
    ? JSON.stringify({ tool, args: args || {}, order_id: orderId || Number(order.id) }).slice(0, 8000)
    : verification
      ? JSON.stringify({ verification, order_id: orderId || Number(order.id) }).slice(0, 8000)
      : null;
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
/**
 * Gan ban ghi phe duyet dang mo voi nguoi duyet DU KIEN de truy vet (khong
 * phai quyet dinh). Khong duoc ghi vao decided_by/decided_at vi hai cot do
 * la bang chung QUYET DINH that, va decideApproval() se ghi de.
 */
async function bindApprovalAssignee(c, approvalId, userId) {
  if (!approvalId || !userId) return;
  const approval = await strictGet(c, 'SELECT id, status, decided_by, note FROM approvals WHERE id=?', [approvalId]);
  if (!approval || String(approval.status) !== 'pending' || approval.decided_by != null) return;
  await c.run(
    "UPDATE approvals SET note = ? WHERE id=? AND status='pending' AND decided_by IS NULL",
    [`${String(approval.note || '').trim()} [ai-assigned:${userId}]`.trim(), approvalId]
  );
}

/** Giao viec cho nguoi co quyen (workforce) va tra ve task da cap nhat. */
async function assignToHuman(c, task, { dept, preferRole = null, excludeUserId = null }) {
  if (!task || task.deduped) return task;
  const workforce = require('./workforce');
  const pick = await workforce.pickAssignee(c, { dept_code: dept, preferRole, excludeUserId }).catch(() => null);
  // Khong tim thay trong phong ban cua don => tim nguoi co tham quyen duyet o
  // cap cao hon (ceo/owner). Khong gia danh AI va khong tu duyet.
  const fallback = pick || await workforce.pickAssignee(c, {
    dept_code: 'ceo', preferRole: 'manager', excludeUserId,
  }).catch(() => null);
  if (!fallback) return task;   // khong co ai => de hang doi nguoi (fallback o worker)
  const tasks = require('./tasks');
  return tasks.assign(c, task.id, {
    agentKey: task.assignee_agent || null, userId: fallback.user_id,
    actor: 'orchestrator', actorType: 'ai', note: `giao cho ${fallback.username} (${fallback.title || dept})`,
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
    const order = await strictGet(c, 'SELECT * FROM orders WHERE id=?', [orderId]);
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
        fulfillment: st.fulfillment_status, payment: st.payment_status, gaps: st.gaps,
      },
      decision: { action: ev.event_type === 'order_approval_pending' ? 'approval' : 'verify', reason: `playbook ${ev.event_type}` },
      trigger_event_id: ev.id, status: 'running', autonomy_level: 1,
    });
    const steps = [];
    const done = async (t) => { if (t && !t.deduped) steps.push(t.code); return t; };

    if (ev.event_type === 'order_created') {
      // (1) Doc property that cua don. Khong tao task verify fulfillment neu don
      //     dang pending_approval (luc do chua co kho/van don/cong no).
      const needsApproval = String(order.fulfillment_status || '') === 'pending_approval';
      await done(await step(c, {
        planId: plan.id, order, suffix: 'intake',
        objective: `Kiem tra thong tin don ${order.code} va hang hoa`,
        dept, verification: needsApproval ? 'approval.verify_decision' : 'order.check_fulfillment',
      }));
      // (2) Phat hien don can duyet (khong tu duyet).
      if (needsApproval) {
        const ap = await strictGet(c,
          "SELECT id, requester, level FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' ORDER BY id DESC LIMIT 1",
          [orderId]);
        const t = await step(c, {
          planId: plan.id, order, suffix: 'approval',
          objective: `Don ${order.code} can duyet truoc release`,
          dept, priority: 'high', slaHours: 8,
          verification: 'approval.verify_decision', order_id: orderId,
        });
        const assigned = await assignToHuman(c, t, {
          dept, preferRole: 'manager', excludeUserId: ap ? Number(ap.requester) : null,
        });
        await bindApprovalAssignee(c, ap?.id, assigned?.assignee_user);
        await done(t);
      }
      // (3) Thong bao noi bo cho Sales.
      await done(await step(c, {
        planId: plan.id, order, suffix: 'sales-notify',
        objective: `Sales: xac nhan don moi ${order.code} (${order.amount})`,
        dept: 'sales', verification: needsApproval ? 'approval.verify_decision' : 'order.check_fulfillment',
      }));
    } else if (ev.event_type === 'order_approval_pending') {
      // Task CHO NGUOI DUYET. Khong co tool thuc thi, verification la approval decision.
      const ap = await strictGet(c,
        "SELECT id, requester, level FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' ORDER BY id DESC LIMIT 1",
        [orderId]);
      const t = await step(c, {
        planId: plan.id, order, suffix: 'approval',
        objective: `Duyet don ${order.code} (${order.amount}) trong tham quyen`,
        dept, priority: 'high', slaHours: 8,
        verification: 'approval.verify_decision', order_id: orderId,
      });
      // Gan ban ghi pending voi NGUOI (khong phai agent) se duyet, loai tru
      // nguoi yeu cau. Chi gan khi pending/decided_by con trong — khong ghi de
      // quyet dinh that da co.
      const assigned = await assignToHuman(c, t, {
        dept, preferRole: 'manager', excludeUserId: ap ? Number(ap.requester) : null,
      });
      await bindApprovalAssignee(c, ap?.id, assigned?.assignee_user);
      await done(t);
    } else if (ev.event_type === 'order_approved') {
      // Xac minh releaseOrder da chay (kho, van don, cong no).
      const t = await step(c, {
        planId: plan.id, order, suffix: 'release-verify',
        objective: st.gaps.length
          ? `Don ${order.code} da duyet nhung thieu: ${st.gaps.join(', ')} — xu ly ngay`
          : `Xac minh don ${order.code} da release day du (kho/van don/cong no)`,
        dept: st.gaps.some((g) => g.startsWith('stock') || g === 'no_shipment') ? 'supply' : 'finance',
        priority: st.gaps.length ? 'high' : 'normal',
        tool: 'order.check_fulfillment', args: { order_id: orderId }, verification: 'order.check_fulfillment',
      });
      // Bằng chứng phê duyệt là điều kiện TIÊN QUYẾT, không phải tùy chọn.
      const approvalResult = await verifyOrderApproval(c, orderId);
      if (!approvalResult.verified) {
        // Khong duoc chuyen queued -> blocked (khong hop le). Task chua co action
        // nen cung khong the vao verification_pending; giu nguyen trang thai va
        // ghi bang chung that (khong danh dau xong, khong tao action gia).
        await c.run('UPDATE ai_tasks SET evidence=?, updated_at=? WHERE id=?',
          [JSON.stringify({ approval: approvalResult, blocked_reason: approvalResult.reason || 'chua_ro' }), new Date().toISOString(), t.id]);
        await c.run('INSERT INTO ai_task_events(task_id,from_status,to_status,actor,actor_type,note,payload) VALUES(?,?,?,?,?,?,?)',
          [t.id, t.status, t.status, 'orchestrator', 'ai',
            `Khong the xac minh phe duyet: ${approvalResult.reason || 'chua ro'}`, JSON.stringify({ approval: approvalResult })]);
      } else {
        await done(t);
      }
    } else if (ev.event_type === 'order_rejected') {
      // Xac minh huy don / hoan kho / hoan tien — KHONG dung fulfillment check.
      await done(await step(c, {
        planId: plan.id, order, suffix: 'reject-followup',
        objective: `Don ${order.code} bi tu choi: doi chieu huy don, hoan kho va thong bao KH`,
        dept: 'sales', priority: 'high',
        verification: 'order.reversal_state',
      }));
    } else if (ev.event_type === 'order_paid') {
      await done(await step(c, {
        planId: plan.id, order, suffix: 'payment-verify',
        objective: `Doi chieu thanh toan don ${order.code}: payment_status=${order.payment_status}, da thu ${st.paid_sum}/${order.amount}`,
        dept: 'finance', verification: 'payment.reconcile_state',
      }));
    } else if (ev.event_type === 'shipment_status') {
      const bad = ['failed', 'cancelled'].includes(String(payload.shipment_status || ''));
      await done(await step(c, {
        planId: plan.id, order, suffix: `shipment-${payload.shipment_id || 0}-${payload.shipment_status || 'x'}`,
        objective: bad
          ? `Van don ${payload.shipment_id} cua don ${order.code} ${payload.shipment_status}: xu ly lai va bao KH`
          : `Van don ${payload.shipment_id} cua don ${order.code} -> ${payload.shipment_status}`,
        dept: 'ops', priority: bad ? 'high' : 'normal',
        verification: 'shipment.state',
      }));
      if (bad) {
        await done(await step(c, {
          planId: plan.id, order, suffix: `shipment-${payload.shipment_id || 0}-cskh`,
          objective: `CSKH: bao khach don ${order.code} bi cham/su co giao hang`,
          dept: 'cskh', priority: 'high', verification: 'ticket.state',
        }));
      }
    } else if (ev.event_type === 'order_cancelled' || ev.event_type === 'order_refunded') {
      const refund = ev.event_type === 'order_refunded';
      await done(await step(c, {
        planId: plan.id, order, suffix: `${ev.event_type}-verify`,
        objective: refund
          ? `Xac minh hoan tien/hoan kho da ghi nhan cho don ${order.code}`
          : `Xac minh huy van don/hoan kho da ghi nhan cho don ${order.code}`,
        dept: 'finance', priority: 'high',
        verification: refund ? 'order.refund_state' : 'order.reversal_state',
      }));
    } else if (ev.event_type === 'ticket_created') {
      await done(await step(c, {
        planId: plan.id, order, suffix: `ticket-${payload.ticket_id || 0}`,
        objective: `CSKH: phan loai va phan hoi ticket ${payload.ticket_code || payload.ticket_id} cua don ${order.code}`,
        dept: 'cskh', verification: 'ticket.state',
      }));
    }

    // Khong co task nao => plan khong treo o 'running'.
    if (!steps.length) {
      await c.run("UPDATE ai_plans SET status='completed', completed_at=? WHERE id=?", [new Date().toISOString(), plan.id]);
    }
    return { plan_id: Number(plan.id), status: 'running', steps };
  });
}

module.exports = {
  ORDER_EVENTS,
  checkFulfillment,
  verifyOrderApproval,
  orderDept,
  handleOrderEvent,
  step,
  assignToHuman,
};
