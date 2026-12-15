// order-events.js — 1 diem DUY NHAT de phat su kien AI cho don hang.
//
// Truoc day chi don ERP (routes/sales.js) phat order_created; don storefront,
// duyet, thanh toan, huy/hoan, van don, ticket deu KHONG phat => AI khong bao
// gio biet don da tao/da duyet/da thu tien.
//
// Nguyen tac:
//   - Goi TRONG transaction nghiep vu (conn) => event va du lieu cung commit/rollback.
//   - dedupe_key ON DINH theo order + event (+ hau to) => 5 request cung
//     Idempotency-Key khong sinh 5 bo event; ON CONFLICT DO NOTHING o tang SQL.
//   - Payload toi thieu va nhat quan de playbook doc duoc ma khong phai query lai.
//   - Khong bao gio nem loi ra ngoai: loi AI khong duoc lam hong nghiep vu.
'use strict';

const EVENTS = Object.freeze({
  CREATED: 'order_created',
  APPROVAL_PENDING: 'order_approval_pending',
  APPROVED: 'order_approved',
  REJECTED: 'order_rejected',
  PAID: 'order_paid',
  CANCELLED: 'order_cancelled',
  REFUNDED: 'order_refunded',
  SHIPMENT_STATUS: 'shipment_status',
  TICKET_CREATED: 'ticket_created',
});

/** Payload chuan cua 1 su kien don (khong tu them truong la). */
function orderPayload(order, { event, extra = null, source = null } = {}) {
  const o = order || {};
  return {
    event: event || null,
    order_id: o.id == null ? null : Number(o.id),
    code: o.code || null,
    amount: o.amount == null ? null : Number(o.amount),
    customer_id: o.customer_id == null ? null : Number(o.customer_id),
    source: source || o.source || null,
    fulfillment_status: o.fulfillment_status || null,
    payment_status: o.payment_status || null,
    status: o.status || null,
    ...(extra && typeof extra === 'object' ? extra : {}),
  };
}

/**
 * Phat 1 su kien don hang.
 *
 * @param conn      transaction dang mo (bat buoc de dong nhat voi nghiep vu)
 * @param order     ban ghi order (id, code, amount, customer_id, ...)
 * @param event     ten event (dung EVENTS)
 * @param extra     du lieu them (order_id cua van don, shipment_status, ...)
 * @param opts      { dept_code, source, suffix }
 * @returns {Promise<{queued:boolean,dedupe_key:string}|null>}
 */
async function emitOrderEvent(conn, order, event, extra = null, opts = {}) {
  if (!order || order.id == null || !event) return null;
  const orchestrator = require('../modules/ai/orchestrator');
  // orders KHONG co cot dept_code: scope nam trong resource_dept.
  let dept = opts.dept_code || order.dept_code || null;
  if (!dept) {
    const c = (conn && typeof conn.get === 'function') ? conn : null;
    if (c) {
      const rd = await c.get('SELECT dept_code FROM resource_dept WHERE table_name=? AND record_id=?', ['orders', Number(order.id)]).catch(() => null);
      dept = rd ? rd.dept_code : null;
    }
  }
  // suffix phan biet nhieu su kien cung loai tren 1 don (vd. nhieu van don).
  const suffix = opts.suffix ? `:${opts.suffix}` : '';
  return orchestrator.emitEvent({
    event_type: event,
    entity_type: 'orders',
    entity_id: Number(order.id),
    dept_code: dept,
    payload: orderPayload(order, { event, extra, source: opts.source }),
    dedupe_key: `order:${order.id}:${event}${suffix}`,
    conn,
  });
}

/** Phat nhieu su kien cho cung don (vd. created + approval_pending). */
async function emitOrderEvents(conn, order, events, opts = {}) {
  const out = [];
  for (const ev of events) {
    if (!ev) continue;
    const event = typeof ev === 'string' ? ev : ev.event;
    const extra = typeof ev === 'string' ? null : ev.extra;
    out.push(await emitOrderEvent(conn, order, event, extra, opts));
  }
  return out;
}

module.exports = { EVENTS, emitOrderEvent, emitOrderEvents, orderPayload };
