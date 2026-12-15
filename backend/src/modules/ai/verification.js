'use strict';
// verification.js — XAC MINH NHIEM VU TU DU LIEU THAT (§III, V17.5).
//
// Nguyen tac:
//  - KHONG tin `req.body.verification`, KHONG tin `{verified:true}` do AI khai.
//  - KHONG dung mot tool kiem tra tong quat cho moi loai hanh dong.
//  - Loi DB KHONG duoc nuot thanh 0/rong: verification_error, khong phai success.
//  - Khong co verifier rieng cho tool => verified:false (fail-closed).
//  - buildVerification CHI su dung ai_tasks.verification_method do BACKEND luu
//    khi tao task, khong su dung method do worker/client truyen vao.

const { AppError } = require('../../common/errors');

const VERIFIERS = new Set([
  'po.create', 'qa.record', 'it.incident_update', 'reminder.send',
  'sop.create', 'sop.update', 'order.check_fulfillment', 'approval.verify_decision',
  'order.reversal_state', 'order.refund_state', 'payment.reconcile_state',
  'shipment.state', 'ticket.state', 'notification.send',
  'task.create', 'task.assign', 'task.progress', 'human:evidence',
]);

function parseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return null; }
}

/** Bang chung co that su mang thong tin khong (khong chap nhan {} hay chi co verified). */
function hasRealEvidence(ev) {
  if (!ev || typeof ev !== 'object') return false;
  const keys = Object.keys(ev).filter((k) => !['verified', 'verified_by', 'verified_at', 'source'].includes(k));
  return keys.filter((k) => ev[k] != null && String(ev[k]).trim() !== '').length > 0;
}

/** DB error duoc gan nhan dien de worker phan loai verification_error (retry/human). */
function dbFailure(err) {
  const e = new Error(`verification_db_error: ${String(err && err.message || err).slice(0, 300)}`);
  e.code = 'VERIFICATION_DB_ERROR';
  e.retryable = true;
  return e;
}

const exists = async (c, table, id, cols = '*') => {
  if (!/^[a-z_][a-z0-9_]*$/.test(String(table))) throw new Error('invalid table');
  if (id == null) return null;
  return c.get(`SELECT ${cols} FROM ${table} WHERE id=?`, [id]);
};

/**
 * Xac minh theo tung loai nghiep vu. Tra { verified, method, checks, reason? }.
 * Nem loi (VERIFICATION_DB_ERROR) khi khong truy van duoc DB.
 */
async function verifyByTool(c, { tool, action, task }) {
  const checks = [];
  const out = parseJson(action && action.output) || {};
  const input = parseJson(action && action.input) || {};
  const outOrder = out.result && out.result.order ? out.result.order : out.result;
  const orderId = Number(input.order_id || out.order_id || outOrder?.order_id || out.result?.order_id || task?.order_id);

  try {
    switch (tool) {
      case 'po.create': {
        const poId = out.result?.id || input.po_id;
        const po = await exists(c, 'purchase_orders', poId, 'id, code, amount, status, supplier_id');
        const amountOk = po && Number(po.amount) > 0;
        checks.push({ check: 'purchase_orders.ton_tai', ok: !!po, id: poId });
        checks.push({ check: 'purchase_orders.amount>0', ok: !!amountOk, amount: po ? Number(po.amount) : null });
        return { verified: !!po && amountOk, method: 'db:purchase_orders', checks };
      }
      case 'qa.record': {
        const id = out.result?.id || input.id;
        const row = await exists(c, 'qa_checks', id, 'id, ref_type, ref_id, result');
        checks.push({ check: 'qa_checks.ton_tai', ok: !!row, id });
        return { verified: !!row, method: 'db:qa_checks', checks };
      }
      case 'it.incident_update': {
        const id = Number(input.id || out.result?.id);
        const row = await exists(c, 'it_incidents', id, 'id, status, severity');
        const want = input.status ? String(input.status) : null;
        const statusOk = row && (!want || String(row.status) === want);
        checks.push({ check: 'it_incidents.ton_tai', ok: !!row, id });
        checks.push({ check: 'it_incidents.trang_thai', ok: !!statusOk, expected: want, actual: row ? row.status : null });
        return { verified: !!row && statusOk, method: 'db:it_incidents', checks };
      }
      case 'reminder.send': {
        // Phai la reminder cua CHINH action nay: loc theo debt/ref va id > id truoc action.
        const since = action.executed_at || new Date(Date.now() - 3600000).toISOString();
        const refId = input.debt_id || input.ref_id || input.id || null;
        const beforeId = Number(action.before_max_id || 0);
        const rows = await c.query(
          'SELECT id, ref_type, ref_id, created_at FROM reminder_log WHERE created_at >= ? ORDER BY id DESC LIMIT 50', [since]);
        const mine = rows.filter((r) => (refId == null || Number(r.ref_id) === Number(refId)) && Number(r.id) > beforeId);
        checks.push({ check: 'reminder_log.cua_action_nay', ok: mine.length > 0, count: mine.length, ref_id: refId, since });
        return { verified: mine.length > 0, method: 'db:reminder_log.action', checks };
      }
      case 'sop.create':
      case 'sop.update': {
        const id = Number(input.id || out.result?.id);
        const row = await exists(c, 'sop_tasks', id, 'id, status, dept_code, title');
        const want = input.status ? String(input.status) : null;
        const statusOk = row && (!want || String(row.status) === want);
        checks.push({ check: 'sop_tasks.ton_tai', ok: !!row, id });
        checks.push({ check: 'sop_tasks.trang_thai', ok: !!statusOk, expected: want, actual: row ? row.status : null });
        return { verified: !!row && statusOk, method: 'db:sop_tasks', checks };
      }
      case 'order.check_fulfillment': {
        const st = await require('./order-playbook').checkFulfillment(c, orderId);
        if (!st.found) {
          checks.push({ check: 'orders.ton_tai', ok: false, id: orderId });
          return { verified: false, method: 'db:orders.fulfillment', checks, reason: 'don_khong_ton_tai' };
        }
        for (const g of st.gaps || []) checks.push({ check: `orders.buoc_${g}`, ok: false });
        checks.push({ check: 'orders.ton_tai', ok: true, id: orderId });
        checks.push({ check: 'orders.du_buoc', ok: !!st.ok, gaps: st.gaps });
        return {
          verified: st.ok === true,
          method: 'db:orders.fulfillment',
          checks,
          reason: st.ok ? undefined : `Thieu buoc: ${(st.gaps || []).join(', ') || 'khong ro'}`,
        };
      }
      case 'approval.verify_decision': {
        // Khong tin checkFulfillment: don pending van co the 'ok'.
        // Chi xac minh DUNG approval record cua task (neu task chi dinh id).
        const approvalId = Number(input.approval_id || 0) || null;
        const r = await require('./order-playbook').verifyOrderApproval(c, orderId, { approvalId });
        // Bao ve them: nguoi duyet khong duoc la nguoi yeu cau (separation of duties).
        if (r.approverIsRequester) {
          r.verified = false;
          r.reason = 'nguoi_duyet_la_nguoi_yeu_cau';
        }
        return {
          verified: !!r.verified,
          outcome: r.outcome,
          method: 'db:approvals.decision',
          checks: r.checks,
          sections: r.sections,
          reason: r.reason,
          approval: r.approval,
          decider: r.decider,
          order: r.order,
          decision_version: r.decision_version,
          checked_at: r.checked_at,
        };
      }
      case 'order.reversal_state': {
        const o = await exists(c, 'orders', orderId, 'id, code, fulfillment_status');
        if (!o) return { verified: false, method: 'db:orders.reversal', checks: [{ check: 'orders.ton_tai', ok: false }], reason: 'don_khong_ton_tai' };
        const cancelled = ['cancelled', 'rejected', 'returned'].includes(String(o.fulfillment_status));
        const activeShipments = await c.get("SELECT COUNT(*) c FROM shipments WHERE order_id=? AND status NOT IN ('cancelled')", [orderId]);
        // Hoan kho ghi theo LEDGER: move dao co ref_code 'REV-<ma don>' va
        // reversal_of tro ve move goc cua don. Khong duoc tin COUNT cua move bat ky.
        const reversal = await c.get(
          `SELECT COALESCE(SUM(r.qty),0) s, COUNT(*) n FROM stock_moves r
            JOIN stock_moves m ON m.id = r.reversal_of
           WHERE m.ref_code = ? AND r.qty > 0`, [o.code]);
        const originalOut = await c.get('SELECT COALESCE(SUM(-qty),0) s FROM stock_moves WHERE ref_code=? AND qty < 0', [o.code]);
        const needBack = Number(originalOut?.s || 0);
        const gotBack = Number(reversal?.s || 0);
        checks.push({ check: 'orders.trang_thai_dao', ok: cancelled, status: o.fulfillment_status });
        checks.push({ check: 'khong_con_van_don_active', ok: Number(activeShipments?.c || 0) === 0 });
        checks.push({ check: 'hoan_kho_du_so_luong', ok: needBack > 0 ? gotBack >= needBack : Number(reversal?.n || 0) > 0, expected: needBack, actual: gotBack });
        const ok = cancelled && Number(activeShipments?.c || 0) === 0
          && (needBack > 0 ? gotBack >= needBack : Number(reversal?.n || 0) > 0);
        return { verified: ok, method: 'db:orders.reversal', checks };
      }
      case 'order.refund_state': {
        const o = await exists(c, 'orders', orderId, 'id, code, payment_status, fulfillment_status, amount');
        if (!o) return { verified: false, method: 'db:orders.refund', checks: [{ check: 'orders.ton_tai', ok: false }], reason: 'don_khong_ton_tai' };
        // payments KHONG co cot `type`: hoan tien ghi bang amount AM (recordPayment
        // voi amount = -paid). Doi chieu ledger, khong tin payment_status.
        const ledger = await c.get(
          "SELECT COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END),0) refunded, COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END),0) collected, COUNT(*) n FROM payments WHERE order_id=?",
          [orderId]);
        const refunded = Number(ledger?.refunded || 0);
        const collected = Number(ledger?.collected || 0);
        const refundRows = await c.get('SELECT COUNT(*) n FROM payments WHERE order_id=? AND amount < 0', [orderId]);
        const debtOpen = await c.get("SELECT COUNT(*) n FROM debts WHERE order_id=? AND type='receivable' AND status NOT IN ('cancelled','done')", [orderId]);
        checks.push({ check: 'orders.trang_thai_hoan_tien', ok: String(o.payment_status) === 'refunded', status: o.payment_status });
        checks.push({ check: 'payments.co_giao_dich_hoan', ok: refunded > 0, refunded, rows: Number(refundRows?.n || 0) });
        checks.push({ check: 'hoan_du_tien_da_thu', ok: collected === 0 || refunded >= collected, collected, refunded });
        checks.push({ check: 'khong_con_cong_no_mo', ok: Number(debtOpen?.n || 0) === 0 });
        const ok = String(o.payment_status) === 'refunded' && refunded > 0
          && (collected === 0 || refunded >= collected) && Number(debtOpen?.n || 0) === 0;
        return { verified: ok, method: 'db:orders.refund', checks };
      }
      case 'payment.reconcile_state': {
        const o = await exists(c, 'orders', orderId, 'id, amount, payment_status');
        if (!o) return { verified: false, method: 'db:payments.reconcile', checks: [{ check: 'orders.ton_tai', ok: false }], reason: 'don_khong_ton_tai' };
        const p = await c.get('SELECT COALESCE(SUM(amount),0) s, COUNT(*) c FROM payments WHERE order_id=?', [orderId]);
        const paid = Number(p?.s || 0);
        const count = Number(p?.c || 0);
        const status = String(o.payment_status);
        const ok = (status === 'paid' && paid >= Number(o.amount) && count > 0)
          || (['unpaid', 'pending', 'partial'].includes(status) && paid < Number(o.amount));
        checks.push({ check: 'payments.khop_trang_thai', ok, status, paid, amount: Number(o.amount), count });
        return { verified: ok, method: 'db:payments.reconcile', checks };
      }
      case 'shipment.state': {
        const id = Number(input.shipment_id || out.result?.id);
        const want = String(input.status || input.shipment_status || out.result?.status || '');
        const row = id ? await exists(c, 'shipments', id, 'id, status, order_id') : null;
        checks.push({ check: 'shipments.ton_tai', ok: !!row, id });
        checks.push({ check: 'shipments.trang_thai', ok: !!row && (!want || String(row.status) === want), expected: want, actual: row?.status || null });
        checks.push({ check: 'shipments.dung_don', ok: !!row && Number(row.order_id) === Number(orderId) });
        return { verified: !!row && (!want || String(row.status) === want) && Number(row?.order_id) === Number(orderId), method: 'db:shipments.state', checks };
      }
      case 'ticket.state': {
        const id = Number(input.ticket_id || out.result?.id);
        const want = String(input.status || out.result?.status || '');
        const row = id ? await exists(c, 'tickets', id, 'id, status, code, order_id') : null;
        const changed = !!row && (want ? String(row.status) === want : String(row.status) !== 'new');
        // Ticket phai LIEN KET dung don khi task thuoc 1 don.
        const linkedOk = !!row && (orderId == null || Number(row.order_id) === Number(orderId));
        checks.push({ check: 'tickets.ton_tai', ok: !!row, id });
        checks.push({ check: 'tickets.trang_thai', ok: changed, expected: want || 'khong_con_new', actual: row?.status || null });
        checks.push({ check: 'tickets.dung_don', ok: linkedOk, order_id: row?.order_id ?? null, expected_order: orderId ?? null });
        return { verified: changed && linkedOk, method: 'db:tickets.state', checks };
      }
      case 'notification.send': {
        const key = input.idempotency_key || out.result?.idempotency_key || out.idempotency_key;
        const row = key ? await c.get('SELECT id FROM notifications WHERE idempotency_key=? LIMIT 1', [key]) : null;
        checks.push({ check: 'notifications.da_ghi', ok: !!row, key });
        return { verified: !!row, method: 'db:notifications', checks };
      }
      case 'task.create':
      case 'task.assign':
      case 'task.progress': {
        const children = await c.query('SELECT id, code, status FROM ai_tasks WHERE parent_task_id=?', [task.id]);
        const open = children.filter((x) => !['completed', 'cancelled'].includes(String(x.status)));
        if (children.length) {
          checks.push({ check: 'khong_con_task_con_mo', ok: open.length === 0, children: children.length, open: open.length });
          return { verified: open.length === 0, method: 'db:ai_tasks.children', checks };
        }
        // Task la: chi duoc xac minh bang verification_method rieng cua task,
        // khong duoc tu "co evidence" => complete.
        const vmethod = String(task.verification_method || '');
        if (vmethod && vmethod !== tool && VERIFIERS.has(vmethod)) {
          const delegated = await verifyByTool(c, { tool: vmethod, action, task });
          return { ...delegated, method: `db:${vmethod}:delegated` };
        }
        // Khong co verifier rieng hop le => khong the tu "co evidence" => complete.
        checks.push({ check: 'co_verifier_rieng', ok: false, method: vmethod });
        return { verified: false, method: 'none', checks, reason: `Khong co verifier nghiep vu cho ${vmethod || tool}` };
      }
      default: {
        // FAIL-CLOSED: khong co verifier rieng => khong the tu danh dau xong.
        // entity.verified (gateway doc ton tai) khong du chung minh nghiep vu.
        checks.push({ check: 'co_verifier_rieng', ok: false, tool });
        return { verified: false, method: 'none', checks, reason: `Tool ${tool} khong co cach xac minh nghiep vu` };
      }
    }
  } catch (err) {
    if (err.code === 'VERIFICATION_DB_ERROR') throw err;
    throw dbFailure(err);
  }
}

/**
 * Tao doi tuong verification cua BACKEND cho task. Khong lay bat cu truong nao
 * tu client. verification_method duoc DOC TU ai_tasks (do backend ghi luc tao),
 * khong tin method do caller truyen vao.
 */
async function buildVerification(c, taskOrId, { actor = null } = {}) {
  const task = typeof taskOrId === 'object' && taskOrId
    ? taskOrId
    : await c.get('SELECT * FROM ai_tasks WHERE id=?', [taskOrId]);
  if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);

  const vmethod = String(task.verification_method || '');
  if (!vmethod || !VERIFIERS.has(vmethod)) {
    const err = new AppError('VALIDATION', 'Task khong co verification_method hop le — khong the xac minh', 400);
    err.details = { verification: { verified: false, reason: 'khong_co_verification_method_hop_le', method: vmethod } };
    throw err;
  }

  const evidence = parseJson(task.evidence);
  const act = await c.get(
    "SELECT * FROM ai_actions WHERE task_id=? AND status='executed' ORDER BY id DESC LIMIT 1", [task.id]);
  // Task CHO NGUOI (approval) khong co action thuc thi: evidence la quyet dinh that
  // trong DB (approvals + audit). Van phai co verification_method hop le.
  if (!act && !hasRealEvidence(evidence)) {
    const err = new AppError('VALIDATION', 'Task chua co hanh dong/bang chung de xac minh', 400);
    err.details = { verification: { verified: false, reason: 'khong_co_action' } };
    throw err;
  }
  const outJson = act ? parseJson(act.output) : null;
  if (!hasRealEvidence(evidence) && !outJson && !(act && hasRealEvidence(parseJson(act.input)))) {
    throw new AppError('VALIDATION', 'Bang chung rong: khong the xac minh hoan thanh', 400);
  }
  const r = await verifyByTool(c, {
    tool: vmethod,
    action: act || { input: evidence, output: null },
    task,
  });
  if (!r.verified) {
    const err = new AppError('VALIDATION', `Khong xac minh duoc nghiep vu (${r.method}): ${r.reason || 'du lieu doi chieu khong khop'}`, 400);
    err.details = { verification: r };
    throw err;
  }
  return {
    verified: true,
    source: 'backend',
    method: r.method,
    tool: vmethod,
    checks: r.checks || [],
    evidence: {
      approval: r.approval || null, decider: r.decider || null, order: r.order || null,
      action_id: act ? act.id : null,
      input: act ? parseJson(act.input) : parseJson(evidence),
      output: outJson,
    },
    verified_by: actor && actor.id ? actor.id : null,
    verified_by_name: actor && actor.username ? actor.username : 'system',
    verified_at: new Date().toISOString(),
    verified_version: task.updated_at || task.completed_at || null,
  };
}

module.exports = { buildVerification, verifyByTool, hasRealEvidence, dbFailure, VERIFIERS };
