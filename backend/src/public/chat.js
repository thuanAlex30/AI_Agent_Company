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

router.post('/chat', publicChatLimiter, async (req, res) => {
  try {
    const message = String(req.body.message || '').slice(0, 500);
    if (!message.trim()) return res.status(400).json({ ok: false, error: { code: 'VALIDATION', message: 'Thieu message' } });
    const data = await agentRequest('/public-chat', {
      key: AGENT_PUBLIC_KEY, res,
      headers: { 'x-client-ip': require('../common/security').clientIp(req), 'x-request-id': req.requestId || '' },
      payload: { message, lookup_token: req.body.lookup_token || null, contact: req.body.contact || null },
    });
    return ok(res, { ...data, channel: 'web' });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
