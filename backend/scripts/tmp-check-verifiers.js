// scripts/tmp-check-verifiers.js (tam thoi, se xoa) - chay SQL cua verifier tren don that
require('../tests/setup');
const db = require('../src/common/db');
const v = require('../src/modules/ai/verification');
(async () => {
  const o = await db.get("SELECT id FROM orders WHERE released_at IS NOT NULL ORDER BY id DESC LIMIT 1");
  if (!o) { console.log('no order'); return; }
  for (const tool of ['order.reversal_state', 'order.refund_state', 'payment.reconcile_state', 'order.check_fulfillment']) {
    const r = await v.verifyByTool(db, { tool, action: { input: JSON.stringify({ order_id: o.id }), output: null }, task: { id: 0 } });
    console.log(tool, '=> verified:', r.verified, 'checks:', (r.checks || []).map((c) => `${c.check}:${c.ok}`).join(', '));
  }
})();
