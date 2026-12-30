const express = require('express');
const { authenticate, requirePerm, userPermissions } = require('../common/auth');
const { ok, fail } = require('../common/errors');
const { tx } = require('../common/db');
const { requireScoped, scopedList, assertBusinessScope, setBusinessScope, resolveResourceDept } = require('../common/scope');
const { chatLimiter } = require('../common/security');
const hd = require('../modules/helpdesk/service');
const notify = require('../common/notify');

const router = express.Router();
router.use(authenticate);

const { agentRequest } = require('../common/agent-request');
const cfgKeys = require('../config');
const AGENT_KEY = cfgKeys.AGENT_INTERNAL_KEY;

async function chatDebtSummary(user, customerId, message) {
  if (!customerId || !userPermissions(user.role).includes('finance.read')) return null;
  const normalized = message.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  if (!/\b(no|thieu|du no|han thanh toan|da tra|con lai)\b/.test(normalized)) return null;
  const rows = await scopedList(null, user, 'debts',
    `SELECT o.code AS order_code, d.amount - d.paid AS remain, d.due_date,
            COUNT(*) OVER () AS count, SUM(d.amount - d.paid) OVER () AS total
       FROM debts d LEFT JOIN orders o ON o.id=d.order_id AND o.customer_id=d.customer_id
      WHERE d.customer_id=? AND d.type='receivable' AND d.status IN ('open','overdue')
        AND d.amount>d.paid ORDER BY d.due_date, d.id LIMIT 3`, [customerId]);
  return { customer_id: customerId, count: rows[0]?.count ?? 0, total: rows[0]?.total ?? 0,
    debts: rows.map(({ order_code, remain, due_date }) => ({ order_code, remain, due_date })) };
}

// POST /api/cskh/chat -> proxy sang agent_svc (HTTP, port 3100).
// Backend giu auth + RBAC + rate-limit; agent giu rule-engine + RAG + guardrail.
router.post('/cskh/chat', requireScoped('chat.write'), chatLimiter, async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const message = String(req.body.message || '').trim().slice(0, 2000);
    if (!message) return res.status(400).json({ ok: false, error: { code: 'VALIDATION', message: 'Thiếu tin nhắn' } });
    const customerId = require('../common/validate').reqIntPos(req.body, 'customer_id', { optional: true }) ?? null;
    if (customerId != null) await assertBusinessScope(null, req.user, 'customers', customerId);
    const data = await agentRequest('/chat', {
      key: AGENT_KEY, res, headers: { 'x-request-id': req.requestId || '' },
      payload: { message, customer_id: customerId, actor: req.user.username,
        debt_summary: await chatDebtSummary(req.user, customerId, message) },
    });
    return ok(res, { ...data, channel: 'web' });
  } catch (e) { return fail(res, e); }
});

// Phase 3: tickets theo resource_dept (cskh xem het ticket; sales chi thay
// ticket cua khach minh).
router.get('/cskh/tickets', requireScoped('cskh.tickets.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'tickets',
      'SELECT t.* FROM tickets t ORDER BY t.id DESC LIMIT 200');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/cskh/tickets', requirePerm('tickets.write'), async (req, res) => {
  try {
    // Phase 3 + GOV-01: ghi resource_dept + audit trong CUNG transaction.
    const out = await tx(async (c) => {
      if (req.body.customer_id) await assertBusinessScope(c, req.user, 'customers', req.body.customer_id);
      const t = await hd.createTicket(c, {
        customer_id: req.body.customer_id || null, category: req.body.category || 'easy',
        subject: req.body.subject || null, content: req.body.content,
        priority: req.body.priority || 'normal', actor: req.user.username,
      });
      // Phase 3: ticket thuoc phong ban cua KH (fallback cskh).
      const dept = await resolveResourceDept(c, 'tickets', { customerId: req.body.customer_id || null });
      await setBusinessScope(c, 'tickets', t.id, dept || 'cskh');
      // REALTIME (cung transaction): bao cho CSKH trong phong ban.
      await notify.onTicketCreated(c, { ticket: t, actorUsername: req.user.username });
      return t;
    });
    await notify.flushOutbox();
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.patch('/cskh/tickets/:id', requirePerm('tickets.write'), async (req, res) => {
  try {
    // Phase 3 (P0-4): IDOR — doi URL id ticket cua phong ban khac.
    await assertBusinessScope(null, req.user, 'tickets', req.params.id);
    // P1-14: mutation trong tx (audit cung tx — INV-2).
    const out = await tx((conn) => hd.setTicket(conn, req.params.id, { status: req.body.status, assignee: req.body.assignee ?? null }, req.user.username));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.get('/cskh/sla', requireScoped('cskh.sla.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'tickets',
      'SELECT t.id, t.code, t.priority, t.sla_due FROM tickets t WHERE t.status IN (\'open\',\'processing\') AND t.sla_due IS NOT NULL AND t.sla_due < CURRENT_TIMESTAMP ORDER BY t.sla_due');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.get('/cskh/csat', requireScoped('cskh.csat.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'ratings',
      'SELECT r.stars FROM ratings r');
    const avg = rows.length ? Math.round((rows.reduce((s, r) => s + Number(r.stars || 0), 0) / rows.length) * 100) / 100 : 0;
    return ok(res, { avg, count: rows.length });
  } catch (e) { return fail(res, e); }
});
router.post('/ratings', requirePerm('tickets.write'), async (req, res) => {
  try {
    // Phase 3 (P0-4): rating chi gan voi don/ticket TRONG scope.
    const out = await tx(async (c) => {
      await assertBusinessScope(c, req.user, 'customers', req.body.customer_id);
      for (const [table, id] of [['orders', req.body.order_id], ['tickets', req.body.ticket_id]]) {
        if (!id) continue;
        await assertBusinessScope(c, req.user, table, id);
        const row = await c.lock(`SELECT customer_id FROM ${table} WHERE id=?`, [id]);
        if (row?.customer_id == null || String(row.customer_id) !== String(req.body.customer_id))
          throw new (require('../common/errors').AppError)('NOT_FOUND', 'Không tìm thấy giao dịch của khách hàng.', 404);
      }
      const r = await hd.addRating(c, {
        customer_id: req.body.customer_id, order_id: req.body.order_id || null,
        ticket_id: req.body.ticket_id || null, stars: req.body.stars,
        comment: req.body.comment || null, actor: req.user.username,
      });
      await setBusinessScope(c, 'ratings', r.id, 'cskh');
      return r;
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;

