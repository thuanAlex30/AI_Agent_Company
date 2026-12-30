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
 *
 * Khong dung COUNT(*) > 0 lam bang chung: nghiep vu phai khop SO LUONG va GIA TRI.
 */
async function checkFulfillment(c, orderId, sc = null) {
  const o = await strictGet(c, 'SELECT * FROM orders WHERE id=?', [db.asNumericId(orderId)]);
  if (!o) return { found: false, order_id: db.asNumericId(orderId) };
  // Only movements whose ownership is proven by the ledger.
  const stockOutRows = await strictAll(c,
    'SELECT product_sku, SUM(qty) q FROM order_stock_moves WHERE order_id=? AND qty < 0 GROUP BY product_sku', [db.asNumericId(orderId)]);
  const shipments = await strictAll(c,
    'SELECT id, order_id, status, tracking_code FROM shipments WHERE order_id=?', [db.asNumericId(orderId)]);
  const debts = await strictAll(c,
    "SELECT id, order_id, amount, paid, status FROM debts WHERE order_id=? AND type='receivable'", [db.asNumericId(orderId)]);
  const tickets = await strictAll(c,
    'SELECT id, code, status, order_id FROM tickets WHERE order_id=?', [db.asNumericId(orderId)]);
  const payments = await strictGet(c,
    `SELECT COALESCE(SUM(p.amount),0) s, COUNT(*) n
       FROM payments p JOIN debts d ON d.id=p.debt_id AND d.order_id=p.order_id
      WHERE d.type='receivable' AND p.order_id=?`, [db.asNumericId(orderId)]);

  // So luong XUAT KHO KY VONG: explode combo giong issueStockForOrder (dong nguon).
  const expected = await strictAll(c,
    `SELECT CASE WHEN p.is_combo THEN part.child_sku ELSE i.product_sku END AS sku,
            SUM(i.qty::numeric * CASE WHEN p.is_combo THEN part.qty ELSE 1 END) AS qty
       FROM order_items i JOIN products p ON p.sku=i.product_sku
       LEFT JOIN product_combos part ON p.is_combo AND part.parent_sku=p.sku
      WHERE i.order_id=? GROUP BY 1 ORDER BY 1`, [db.asNumericId(orderId)]);
  const actualOut = new Map(stockOutRows.map(r => [r.product_sku, -BigInt(r.q)]));
  const stockShort = [];
  let excess = false;
  for (const { sku, qty } of expected) {
    if (sku == null || qty == null) continue;
    const actual = actualOut.get(sku) ?? 0n;
    if (actual < BigInt(qty)) stockShort.push({ sku, expected:qty,
      actual:actual <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(actual) : String(actual) });
    if (actual > BigInt(qty)) excess = true;
    actualOut.delete(sku);
  }

  const needsRelease = !['pending_approval', 'draft', 'cancelled', 'rejected'].includes(String(o.fulfillment_status || ''));
  const out = {
    found: true,
    order_id: db.asNumericId(o.id),
    code: o.code,
    amount: o.amount ?? 0,
    source: o.source || null,
    fulfillment_status: o.fulfillment_status || null,
    payment_status: o.payment_status || null,
    released_at: o.released_at || null,
    stock_out_moves: stockOutRows.length,
    stock_expected: expected,
    stock_short: stockShort,
    shipments: shipments.map((s) => ({ id: db.asNumericId(s.id), order_id: db.asNumericId(s.order_id), status: s.status, tracking_code: s.tracking_code || null })),
    debts: debts.map((d) => ({ id: db.asNumericId(d.id), order_id: d.order_id == null ? null : db.asNumericId(d.order_id), amount: d.amount ?? 0, paid: d.paid ?? 0, status: d.status })),
    tickets: tickets.map((t) => ({ id: db.asNumericId(t.id), code: t.code, status: t.status, order_id: t.order_id == null ? null : db.asNumericId(t.order_id) })),
    paid_sum: payments?.s ?? 0,
    payment_count: Number(payments?.n || 0),
  };
  // Thieu gi (chi tinh khi don DA duoc release/khong cho duyet).
  const gaps = [];
  if (needsRelease) {
    if (stockShort.length || !expected.length || expected.some(row => !row.sku || row.qty == null)) gaps.push('stock_not_issued');
    if (excess || actualOut.size) gaps.push('stock_mismatch');
    // Van don phai thuoc DUNG don va con hieu luc (khong phai ban da huy).
    if (!out.shipments.some((s) => s.status !== 'cancelled' && s.order_id === db.asNumericId(orderId))) gaps.push('no_shipment');
    // Cong no phai thu phai khop gia tri don (khong chi "co 1 dong").
    const receivable = out.debts.filter((d) => String(d.status) !== 'cancelled');
    if (!receivable.length) gaps.push('no_receivable');
    else if (receivable.reduce((sum, d) => sum + BigInt(d.amount), 0n) !== BigInt(out.amount)) gaps.push('receivable_mismatch');
  }
  // Payment phai doi chieu LEDGER, khong chi tin payment_status.
  if (out.payment_status === 'paid' && BigInt(out.paid_sum) !== BigInt(out.amount)) gaps.push('payment_status_mismatch');
  if (['unpaid', 'partial'].includes(String(out.payment_status)) && BigInt(out.paid_sum) >= BigInt(out.amount) && out.amount > 0) {
    gaps.push('ledger_exceeds_status');
  }
  out.gaps = gaps;
  out.ok = gaps.length === 0;
  return out;
}

/**
 * VERIFIER RIENG CHO APPROVAL — khong dung checkFulfillment (don pending van 'ok').
 *
 * Nam muc tach biet, khong duoc lan lon:
 *  1. decision   : dung approval record (ref_type='order', ref_id=order), da quyet dinh.
 *  2. authority  : nguoi quyet ton tai, con active, cap duyet du tai thoi diem quyet.
 *  3. separation : nguoi quyet KHONG phai nguoi yeu cau (ke ca CEO).
 *  4. audit      : audit_log CUA CHINH quyet dinh do (khong phai audit bat ky).
 *  5. release    : releaseOrder da chay that (orders.released_at), khong suy tu cot legacy.
 *
 * Ket qua co `outcome`:
 *  - 'pending'  : chua co quyet dinh => KHONG BAO GIO completed.
 *  - 'rejected' : quyet dinh tu choi => terminal, khong retry vo han.
 *  - 'released' : duyet + release day du => verified.
 *  - 'invalid'  : co quyet dinh nhung bang chung/tham quyen/audit/release khong dat.
 *
 * Khong nem loi cho du lieu chua dat (worker tiep tuc cho), NHUNG loi DB nem len.
 */
async function verifyOrderApproval(c, orderId, { approvalId = null } = {}) {
  const oid = db.asNumericId(orderId);
  const order = await strictGet(c,
    'SELECT id, code, amount, fulfillment_status, status, released_at, updated_at FROM orders WHERE id=?', [oid]);
  if (!order) {
    return {
      verified: false, outcome: 'invalid', reason: 'don_khong_ton_tai',
      checks: [{ check: 'orders.ton_tai', ok: false }],
      sections: { decision: { ok: false }, authority: { ok: false }, separation: { ok: false }, audit: { ok: false }, release: { ok: false } },
    };
  }

  // 1. DECISION — dung approval record cua DUNG don nay.
  const ap = approvalId
    ? await strictGet(c,
      "SELECT id, ref_type, ref_id, status, decided_by, decided_at, level, requester, note, decision_note FROM approvals WHERE id=?",
      [db.asNumericId(approvalId)])
    : await strictGet(c,
      "SELECT id, ref_type, ref_id, status, decided_by, decided_at, level, requester, note, decision_note FROM approvals WHERE ref_type='order' AND ref_id=? ORDER BY id DESC LIMIT 1",
      [oid]);
  const belongsToOrder = !!(ap && String(ap.ref_type) === 'order' && db.asNumericId(ap.ref_id) === oid);
  const decided = !!(ap && ['approved', 'rejected'].includes(String(ap.status)));
  const decisionOk = !!(ap && belongsToOrder && decided && ap.decided_by != null && ap.decided_at != null);
  const decision = String(ap?.status || '');

  // 2. AUTHORITY — tai thoi diem quyet (du lieu hien tai la xap xi chat nhat).
  let authorityOk = false;
  let actorInfo = null;
  if (ap && ap.decided_by != null) {
    const u = await strictGet(c,
      'SELECT id, username, role, approval_level, account_status FROM users WHERE id=?', [ap.decided_by]);
    actorInfo = u ? { id: u.id, username: u.username, role: u.role, active: String(u.account_status || '') === 'active' } : null;
    const { userLevel, canDecide } = require('../governance/approvals');
    const lvl = String(u?.approval_level || '').trim() || userLevel(null, u?.role);
    authorityOk = !!(u && String(u.account_status || '') === 'active' && canDecide(lvl, ap.level));
  }

  // 3. SEPARATION OF DUTIES.
  const approverIsRequester = !!(ap && ap.decided_by != null && ap.requester != null
    && db.asNumericId(ap.decided_by) === db.asNumericId(ap.requester));
  const separationOk = !!ap && ap.decided_by != null && !approverIsRequester;

  // 4. AUDIT — audit_log cua CHINH approval nay, dung action va dung quyet dinh.
  let audit = null;
  if (ap && decided) {
    audit = await strictGet(c,
      `SELECT id, actor, created_at FROM audit_log
        WHERE table_name='approvals' AND record_id=? AND action='update'
          AND CAST(new_json AS JSON)->>'status'=?
        ORDER BY id DESC LIMIT 1`, [ap.id, decision]);
  }
  const auditOk = !!audit;

  // 5. RELEASE — bang chung that la releaseOrder da chay (released_at),
  //    KHONG dung cot `status` legacy de thay the.
  const released = order.released_at != null;
  const releaseOk = decision === 'approved' && released;
  // Du lieu doi sau khi duyet: release phai xay ra SAU quyet dinh, neu khong
  // approval khong con mo ta dung trang thai da duoc duyet.
  const releaseAfterDecision = !!(released && ap?.decided_at
    && new Date(order.released_at).getTime() >= new Date(ap.decided_at).getTime() - 1000);

  const sections = {
    decision: { ok: decisionOk, approval_id: ap ? db.asNumericId(ap.id) : null, belongs_to_order: belongsToOrder, status: ap?.status ?? null },
    authority: { ok: authorityOk, decided_by: ap?.decided_by ?? null, level: ap?.level ?? null, decider: actorInfo },
    separation: { ok: separationOk, approver_is_requester: approverIsRequester, requester: ap?.requester ?? null },
    audit: { ok: auditOk, audit_id: audit ? db.asNumericId(audit.id) : null, expected_status: decided ? decision : null },
    release: { ok: releaseOk && releaseAfterDecision, released_at: order.released_at || null, fulfillment_status: order.fulfillment_status || null, after_decision: releaseAfterDecision },
  };
  const checks = Object.entries(sections).map(([k, v]) => ({ check: `approval.${k}`, ok: !!v.ok, detail: v }));

  const allOk = decisionOk && authorityOk && separationOk && auditOk && releaseOk && releaseAfterDecision;
  const outcome = (ap && String(ap.status) === 'pending') ? 'pending'
    : !decisionOk ? 'invalid'
      : decision === 'rejected' ? 'rejected'
        : allOk ? 'released' : 'invalid';

  return {
    verified: outcome === 'released',
    outcome,
    reason: outcome === 'pending' ? 'don_van_dang_cho_phe_duyet'
      : outcome === 'rejected' ? 'da_bi_tu_choi'
        : !belongsToOrder ? 'approval_khong_thuoc_don'
          : !authorityOk ? 'nguoi_duyet_khong_du_tham_quyen'
            : approverIsRequester ? 'nguoi_duyet_la_nguoi_yeu_cau'
              : !auditOk ? 'khong_co_audit_quyet_dinh'
                : !released ? 'chua_release'
                  : !releaseAfterDecision ? 'release_truoc_quyet_dinh' : 'chua_thoa_dieu_kien',
    approverIsRequester,
    sections,
    checks,
    approval: ap ? {
      id: db.asNumericId(ap.id), status: ap.status, decided_by: ap.decided_by, decided_at: ap.decided_at,
      level: ap.level, requester: ap.requester ?? null, ref_type: ap.ref_type, ref_id: db.asNumericId(ap.ref_id),
    } : null,
    decider: actorInfo,
    order: {
      id: db.asNumericId(order.id), code: order.code, amount: order.amount ?? 0,
      fulfillment_status: order.fulfillment_status, released_at: order.released_at || null,
      version: order.updated_at || null,
    },
    checked_at: new Date().toISOString(),
    decision_version: ap ? `${ap.id}:${decision}:${ap.decided_at || ''}` : null,
  };
}

/** Phong ban cua 1 don: doc tu resource_dept (orders KHONG co cot dept_code). */
async function orderDept(c, orderId) {
  const row = await strictGet(c, 'SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['orders', db.asNumericId(orderId)]);
  return row ? row.dept_code : null;
}

/** Tao plan + task cho 1 buoc, idempotent. */
async function step(c, { planId, order, suffix, objective, dept, priority = 'normal', tool = null, args = null, verification = null, slaHours = null, orderId = null, extra = null }) {
  const tasks = require('./tasks');
  const key = `order:${order.id}:${suffix}`;
  // Hanh dong va verification LA HAI PHAN RIENG: action thuc hien cong viec,
  // verification doc lai DB de xac nhan ket qua. Khong dung chung mot tool.
  const bind = { order_id: orderId || db.asNumericId(order.id), ...(extra && typeof extra === 'object' ? extra : {}) };
  const instructions = tool
    ? JSON.stringify({ tool, args: args || {}, ...bind }).slice(0, 8000)
    : verification
      ? JSON.stringify({ verification, ...bind }).slice(0, 8000)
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
  // KHONG nuot loi DB: loi truy van phai noi len (transaction rollback, event
  // retry co gioi han) thay vi bi hieu nham thanh "khong co nguoi" — task se
  // treo im lang ma khong ai biet he thong dang loi.
  const pick = await workforce.pickAssignee(c, { dept_code: dept, preferRole, excludeUserId });
  // Khong tim thay trong phong ban cua don => tim nguoi co tham quyen duyet o
  // cap cao hon (ceo/owner). Khong gia danh AI va khong tu duyet.
  const fallback = pick || await workforce.pickAssignee(c, {
    dept_code: 'ceo', preferRole: 'manager', excludeUserId,
  });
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
async function handleOrderEvent(ev, { createPlan, transaction = db.tx } = {}) {
  const payload = (() => { try { return typeof ev.payload === 'object' && ev.payload ? ev.payload : JSON.parse(ev.payload || '{}'); } catch { return {}; } })();
  const orderId = db.asNumericId(payload.order_id || ev.entity_id || 0);
  if (orderId == null) {
    return transaction(async (c) => {
      const plan = await createPlan(c, {
        objective: `Su kien ${ev.event_type} thieu order_id — khong the xu ly`,
        diagnosis: { note: 'payload khong co order_id', event: ev.event_type },
        decision: { action: 'needs_human', reason: 'Du lieu su kien khong du' },
        trigger_event_id: ev.id, status: 'needs_human', autonomy_level: 1,
      });
      return { plan_id: plan.id, status: 'needs_human', steps: [] };
    });
  }

  return transaction(async (c) => {
    // Idempotent theo EVENT: event bi retry (lease het han / loi tam) khong duoc
    // tao plan thu 2 cho cung 1 su kien.
    const existing = await c.get('SELECT id, status FROM ai_plans WHERE trigger_event_id=? ORDER BY id LIMIT 1', [ev.id]);
    if (existing) {
      const t = await c.get('SELECT COUNT(*) n FROM ai_tasks WHERE plan_id=?', [existing.id]);
      return { plan_id: db.asNumericId(existing.id), status: existing.status, steps: [], deduped: true, tasks: Number(t?.n || 0) };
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
    if (plan.deduped) return { plan_id: db.asNumericId(plan.id), status: plan.status, steps, deduped: true };
    const done = async (t) => { if (t && !t.deduped) steps.push(t.code); return t; };

    if (ev.event_type === 'order_created') {
      // (1) Doc property that cua don. Khong tao task verify fulfillment neu don
      //     dang pending_approval (luc do chua co kho/van don/cong no).
      const needsApproval = String(order.fulfillment_status || '') === 'pending_approval';
      // Approval record duoc gan vao DUNG task xac minh no (khong de task
      // xac minh nham approval khac cung don).
      const ap = needsApproval
        ? await strictGet(c,
          "SELECT id, requester, level FROM approvals WHERE ref_type='order' AND ref_id=? AND status='pending' ORDER BY id DESC LIMIT 1",
          [orderId])
        : null;
      await done(await step(c, {
        planId: plan.id, order, suffix: 'intake',
        objective: `Kiem tra thong tin don ${order.code} va hang hoa`,
        dept, verification: needsApproval ? 'approval.verify_decision' : 'order.check_fulfillment',
        orderId, extra: needsApproval ? { approval_id: ap?.id ?? null } : null,
      }));
      // (2) Phat hien don can duyet (khong tu duyet).
      if (needsApproval) {
        const t = await step(c, {
          planId: plan.id, order, suffix: 'approval',
          objective: `Don ${order.code} can duyet truoc release`,
          dept, priority: 'high', slaHours: 8,
          verification: 'approval.verify_decision', orderId,
          extra: { approval_id: ap?.id ?? null },
        });
        const assigned = await assignToHuman(c, t, {
          dept, preferRole: 'manager', excludeUserId: ap ? db.asNumericId(ap.requester) : null,
        });
        if (!t.deduped) await bindApprovalAssignee(c, ap?.id, assigned?.assignee_user);
        await done(t);
      }
      // (3) Thong bao noi bo cho Sales.
      await done(await step(c, {
        planId: plan.id, order, suffix: 'sales-notify',
        objective: `Sales: xac nhan don moi ${order.code} (${order.amount})`,
        dept: 'sales', verification: needsApproval ? 'approval.verify_decision' : 'order.check_fulfillment',
        orderId, extra: needsApproval ? { approval_id: ap?.id ?? null } : null,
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
        verification: 'approval.verify_decision', orderId,
        extra: { approval_id: ap?.id ?? null },
      });
      // Gan ban ghi pending voi NGUOI (khong phai agent) se duyet, loai tru
      // nguoi yeu cau. Chi gan khi pending/decided_by con trong — khong ghi de
      // quyet dinh that da co.
      const assigned = await assignToHuman(c, t, {
        dept, preferRole: 'manager', excludeUserId: ap ? db.asNumericId(ap.requester) : null,
      });
      if (!t.deduped) await bindApprovalAssignee(c, ap?.id, assigned?.assignee_user);
      await done(t);
    } else if (ev.event_type === 'order_approved') {
      // Bang chung phe duyet la dieu kien TIEN QUYET, khong phai tuy chon.
      const approvalResult = await verifyOrderApproval(c, orderId);
      const approvalId = approvalResult.approval?.id ?? null;
      if (approvalResult.outcome === 'rejected') {
        // Terminal outcome rieng: don bi tu choi => doi chieu huy/hoan kho/hoan tien.
        // Khong tao vong retry vo han cho mot quyet dinh da dong.
        await done(await step(c, {
          planId: plan.id, order, suffix: 'approved-but-rejected',
          objective: `Don ${order.code} bi tu choi du co event approved: doi chieu huy don, hoan kho, hoan tien`,
          dept: 'finance', priority: 'high',
          verification: 'order.reversal_state', orderId,
        }));
      } else if (approvalResult.verified) {
        // Release da xay ra THAT (released_at) => xac minh kho/van don/cong no.
        await done(await step(c, {
          planId: plan.id, order, suffix: 'release-verify',
          objective: st.gaps.length
            ? `Don ${order.code} da duyet nhung thieu: ${st.gaps.join(', ')} — xu ly ngay`
            : `Xac minh don ${order.code} da release day du (kho/van don/cong no)`,
          dept: st.gaps.some((g) => g.startsWith('stock') || g === 'no_shipment') ? 'supply' : 'finance',
          priority: st.gaps.length ? 'high' : 'normal',
          tool: 'order.check_fulfillment', args: { order_id: orderId },
          verification: 'order.check_fulfillment', orderId,
        }));
      } else {
        // Chua du bang chung phe duyet: giao task xac minh DUNG approval record.
        // Khong danh dau xong, khong tao action gia.
        await done(await step(c, {
          planId: plan.id, order, suffix: 'approval-evidence',
          objective: `Doi chieu phe duyet don ${order.code}: ${approvalResult.reason || 'chua ro bang chung'}`,
          dept, priority: 'high',
          verification: 'approval.verify_decision', orderId,
          extra: { approval_id: approvalId },
        }));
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
      return { plan_id: db.asNumericId(plan.id), status: 'completed', steps };
    }
    return { plan_id: db.asNumericId(plan.id), status: 'running', steps };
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
