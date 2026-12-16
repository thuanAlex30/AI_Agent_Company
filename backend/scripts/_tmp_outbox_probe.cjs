'use strict';
// Probe tam thoi (V17.957 baseline) - vi sao notifications test le that bai.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');
(async () => {
  const p = await db.get("SELECT COUNT(*) n FROM notification_outbox WHERE status='pending'");
  console.log('PENDING_OUTBOX:', p.n);
  const min = await db.get('SELECT MIN(id) a, MAX(id) b FROM notification_outbox');
  console.log('OUTBOX_RANGE:', min.a, min.b);
  const st = await db.query('SELECT status, COUNT(*) n FROM notification_outbox GROUP BY status');
  console.log('OUTBOX_BY_STATUS:', st.map((x) => `${x.status}=${x.n}`).join(' '));
  await db.closePool();
})().catch((e) => { console.error('PROBE_FAIL:', e.message); process.exit(1); });
