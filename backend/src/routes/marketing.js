const express = require('express');
const { authenticate } = require('../common/auth');
const { ok, fail } = require('../common/errors');
const { tx } = require('../common/db');
const { requireScoped, scopedList, setBusinessScope, enforceDept } = require('../common/scope');
const mkt = require('../modules/marketing/service');

const router = express.Router();
router.use(authenticate);

// Phase 3: campaigns thuoc phong ban marketing => loc theo scope.
router.get('/campaigns', requireScoped('marketing.campaigns.read'), async (req, res) => {
  try {
    const rows = await scopedList(null, req.user, 'campaigns',
      'SELECT c.* FROM campaigns c ORDER BY c.id DESC LIMIT 100');
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
});
router.post('/campaigns', requireScoped('campaigns.write'), async (req, res) => {
  try {
    enforceDept(req.user, 'marketing', 'campaign');
    // Phase 3 + GOV-01: ghi resource_dept (marketing) + audit trong CUNG tx.
    const { name, channel, cost, start_date, end_date } = req.body || {};
    const out = await tx(async (c) => {
      const campaign = await mkt.createCampaign(c, {
        name, channel, cost, start_date: start_date || null, end_date: end_date || null,
        actor: req.user.username,
      });
      await setBusinessScope(c, 'campaigns', campaign.id, 'marketing');
      return campaign;
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.get('/marketing/roi', requireScoped('marketing.reports.read'), async (req, res) => {
  try {
    // ROI chi tinh tren campaign TRONG scope (fail-closed).
    const ids = (await scopedList(null, req.user, 'campaigns', 'SELECT c.id FROM campaigns c')).map((r) => r.id);
    const allRows = await mkt.roi(null);
    const set = new Set(ids.map(Number));
    const rows = allRows.filter((r) => set.has(Number(r.campaign_id)));
    const leads = rows.reduce((s, r) => s + Number(r.leads || 0), 0);
    const orders = rows.reduce((s, r) => s + Number(r.orders || 0), 0);
    const cost = rows.reduce((s, r) => s + Number(r.cost || 0), 0);
    const cpo = orders > 0 ? Math.round(cost / orders) : null;
    return ok(res, {
      campaigns: rows.length, leads, orders, cost, cpo,
      cpo_alert: cpo != null && cpo > 200000,
      rows,
    });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
