'use strict';
// verification.js — XAC MINH NHIEM VU TU DU LIEU THAT (§III).
//
// Nguyen tac: KHONG tin `req.body.verification`, KHONG tin `{verified:true}` do
// client/AI gui, KHONG coi "task ton tai" la "nghiep vu da xong". Moi loai
// nghiep vu co cach xac minh rieng, doc lai DB sau khi thuc thi:
//   - PO      : PO ton tai, amount > 0, dung id da ghi.
//   - Ticket  : trang thai incident/ticket da doi that.
//   - Nhac no : co reminder_log moi sau thoi diem hanh dong.
//   - QA      : ban ghi qa_checks dung ref.
//   - Task con: TAT CA task con da dong (phan tich khong "xong" khi moi tao viec).
// Ket qua luu actor, thoi diem, phuong phap, du lieu doi chieu.

const { AppError } = require('../../common/errors');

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

/**
 * Xac minh theo tung loai nghiep vu. Tra { verified, method, checks, reason? }.
 * `c` la conn (tx) hoac db adapter.
 */
async function verifyByTool(c, { tool, action, task }) {
  const checks = [];
  const out = parseJson(action && action.output) || {};
  const input = parseJson(action && action.input) || {};
  const entity = out.verification && out.verification.entity ? out.verification : null;

  const exists = async (table, id, cols = '*') => {
    if (id == null) return null;
    return c.get(`SELECT ${cols} FROM ${table} WHERE id=?`, [id]);
  };

  switch (tool) {
    case 'po.create': {
      const poId = (entity && entity.id) || out.result?.id;
      const po = await exists('purchase_orders', poId, 'id, code, amount, status, supplier_id');
      const amountOk = po && Number(po.amount) > 0;
      checks.push({ check: 'purchase_orders.ton_tai', ok: !!po, id: poId });
      checks.push({ check: 'purchase_orders.amount>0', ok: !!amountOk, amount: po ? Number(po.amount) : null });
      // Khong tu bia gia: amount phai la so that > 0 (so khop du lieu da ghi).
      return { verified: !!po && amountOk, method: 'db:purchase_orders', checks };
    }
    case 'qa.record': {
      const id = (entity && entity.id) || out.result?.id;
      const row = await exists('qa_checks', id, 'id, ref_type, ref_id, result');
      checks.push({ check: 'qa_checks.ton_tai', ok: !!row, id });
      return { verified: !!row, method: 'db:qa_checks', checks };
    }
    case 'it.incident_update': {
      const id = Number(input.id || out.result?.id);
      const row = await exists('it_incidents', id, 'id, status, severity');
      const want = input.status ? String(input.status) : null;
      const statusOk = row && (!want || String(row.status) === want);
      checks.push({ check: 'it_incidents.ton_tai', ok: !!row, id });
      checks.push({ check: 'it_incidents.trang_thai', ok: !!statusOk, expected: want, actual: row ? row.status : null });
      return { verified: !!row && statusOk, method: 'db:it_incidents', checks };
    }
    case 'reminder.send': {
      const since = (action && action.executed_at) || new Date(Date.now() - 3600000).toISOString();
      const r = await c.get('SELECT COUNT(*) c FROM reminder_log WHERE created_at >= ?', [since]);
      const n = Number(r?.c || 0);
      checks.push({ check: 'reminder_log.moi', ok: n > 0, count: n, since });
      return { verified: n > 0, method: 'db:reminder_log', checks };
    }
    case 'sop.create':
    case 'sop.update': {
      const id = Number(input.id || out.result?.id);
      const row = await exists('sop_tasks', id, 'id, status, dept_code, title');
      checks.push({ check: 'sop_tasks.ton_tai', ok: !!row, id });
      return { verified: !!row, method: 'db:sop_tasks', checks };
    }
    case 'order.check_fulfillment': {
      // Xac minh lai TU DB ngay luc dong task (khong tin output cu cua tool):
      // neu van don/cong no bi xoa sau khi chay, task se KHONG completed.
      const orderId = Number(input.order_id || (entity && entity.id) || out.result?.order_id);
      const st = await require('./order-playbook').checkFulfillment(c, orderId);
      for (const g of st.gaps || []) checks.push({ check: `orders.buoc_${g}`, ok: false });
      checks.push({ check: 'orders.ton_tai', ok: !!st.found, id: orderId });
      checks.push({ check: 'orders.du_buoc', ok: !!st.ok, gaps: st.gaps });
      return {
        verified: !!st.found && st.ok === true,
        method: 'db:orders.fulfillment',
        checks,
        reason: st.ok ? undefined : `Thieu buoc: ${(st.gaps || []).join(', ') || 'khong ro'}`,
      };
    }
    case 'notification.send': {
      const key = input.idempotency_key;
      const row = key ? await c.get('SELECT id FROM notifications WHERE idempotency_key=? LIMIT 1', [key]) : null;
      checks.push({ check: 'notifications.da_gui', ok: !!row, key });
      return { verified: !!row, method: 'db:notifications', checks };
    }
    case 'task.create':
    case 'task.assign':
    case 'task.progress': {
      // Phan tich KHONG hoan thanh chi vi da tao task con: moi task con phai dong.
      const children = await c.query('SELECT id, code, status FROM ai_tasks WHERE parent_task_id=?', [task.id]);
      const open = children.filter((x) => !['completed', 'cancelled'].includes(String(x.status)));
      if (children.length) {
        checks.push({ check: 'khong_con_task_con_mo', ok: open.length === 0, children: children.length, open: open.length });
        return { verified: open.length === 0, method: 'db:ai_tasks.children', checks };
      }
      // Task la (khong co con): chi hop le khi co bang chung do nguoi xac minh ghi lai.
      const ev = parseJson(task.evidence);
      const hasEv = hasRealEvidence(ev);
      checks.push({ check: 'co_bang_chung_khong_rong', ok: hasEv });
      return { verified: hasEv, method: 'human:evidence', checks, reason: hasEv ? undefined : 'Khong co bang chung nao cho task la' };
    }
    default: {
      // Tool khac: dua vao ban ghi ma gateway da doc lai tu DB (verifyEntity),
      // nhung van doi hoi co doi tuong cu the, khong chap nhan rong.
      if (entity && entity.verified === true) {
        checks.push({ check: 'gateway.verifyEntity', ok: true, entity: entity.entity, id: entity.id });
        return { verified: true, method: `db:${entity.entity}`, checks };
      }
      checks.push({ check: 'co_doi_tuong_xac_minh', ok: false });
      return { verified: false, method: 'none', checks, reason: `Tool ${tool} khong co cach xac minh nghiep vu` };
    }
  }
}

/**
 * Tao doi tuong verification cua BACKEND cho task. Khong lay bat cu truong nao
 * tu client. Nem loi neu khong the xac minh (khong tu danh dau xong).
 */
async function buildVerification(c, taskOrId, { actor = null, method = null, action = null } = {}) {
  const task = typeof taskOrId === 'object' && taskOrId
    ? taskOrId
    : await c.get('SELECT * FROM ai_tasks WHERE id=?', [taskOrId]);
  if (!task) throw new AppError('NOT_FOUND', 'Khong tim thay task', 404);

  const evidence = parseJson(task.evidence);
  // `action` chi duoc truyen boi tool dang chay CHINH no (vd task.progress) va
  // van do backend tao, khong phai du lieu client.
  const act = action || await c.get(
    "SELECT * FROM ai_actions WHERE task_id=? AND status='executed' ORDER BY id DESC LIMIT 1", [task.id]
  );
  if (!act) {
    // Khong co hanh dong thuc thi nao => khong the xac minh nghiep vu.
    const err = new AppError('VALIDATION', 'Task chua co hanh dong thuc thi nao de xac minh', 400);
    err.details = { verification: { verified: false, reason: 'khong_co_action' } };
    throw err;
  }
  const outJson = parseJson(act.output);
  if (!hasRealEvidence(evidence) && !outJson && !hasRealEvidence(parseJson(act.input))) {
    throw new AppError('VALIDATION', 'Bang chung rong: khong the xac minh hoan thanh', 400);
  }
  const r = await verifyByTool(c, { tool: act.tool, action: act, task });
  if (!r.verified) {
    throw new AppError('VALIDATION', `Khong xac minh duoc nghiep vu (${r.method}): ${r.reason || 'du lieu doi chieu khong khop'}`, 400);
  }
  return {
    verified: true,
    source: 'backend',
    method: method || r.method,
    checks: r.checks,
    action_id: action ? null : act.id,
    tool: act.tool,
    verified_by: actor && actor.id ? actor.id : null,
    verified_by_name: actor && actor.username ? actor.username : 'system',
    verified_at: new Date().toISOString(),
  };
}

module.exports = { buildVerification, verifyByTool, hasRealEvidence };
