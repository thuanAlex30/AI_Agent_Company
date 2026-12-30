// public/chat.js — proxy chat public sang agent_svc (giữ key ở server)
const express = require('express');
const { ok, fail } = require('../common/errors');
const { publicChatLimiter } = require('./limiters');

const router = express.Router();
// SEC-03/PAY-01 FIX v7: limiter GAN THEO ROUTE
router.use(express.json({ limit: '50kb' }));

const { agentRequest } = require('../common/agent-request');
const cfgKeys = require('../config');
const AGENT_PUBLIC_KEY = cfgKeys.AGENT_PUBLIC_KEY;

async function chatOrder(req, message) {
  const code = message.match(/\b(?:DHW|LK)-[A-Z0-9]{4,12}(?:-[A-Z0-9])?\b/i)?.[0].toUpperCase();
  if (!code) return null;
  const token = req.headers['x-lookup-token'] || req.body.lookup_token;
  let order;
  if (token) {
    if (typeof token !== 'string' || token.length > 128) return null;
    order = await require('./lookup').authorizedLookup(code, { token });
    if (!order) return null;
    const balance = await require('./order-balance').orderBalance(order);
    order = { ...order, ...balance };
  } else {
    // A customer id, contact or order object supplied by the client proves nothing.
    const iam = require('./customer-iam');
    const account = await iam.optionalCustomer(req);
    if (!account) return null;
    try { order = await iam.getOrder(account.id, code); }
    catch (e) { if (e.code === 'NOT_FOUND') return null; throw e; }
  }
  return {
    requested_code: code, code: order.code, amount: order.amount, paid: order.paid, remain: order.remain,
    held_amount: order.held_amount, refund_queued: order.refund_queued,
    status: order.status, fulfillment_status: order.fulfillment_status, payment_status: order.payment_status,
  };
}

router.post('/chat', publicChatLimiter, async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const message = String(req.body.message || '').slice(0, 500);
    if (!message.trim()) return res.status(400).json({ ok: false, error: { code: 'VALIDATION', message: 'Thieu message' } });
    const data = await agentRequest('/public-chat', {
      key: AGENT_PUBLIC_KEY, res,
      headers: { 'x-client-ip': require('../common/security').clientIp(req), 'x-request-id': req.requestId || '' },
      payload: { message, order: await chatOrder(req, message) },
    });
    return ok(res, { ...data, channel: 'web' });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
