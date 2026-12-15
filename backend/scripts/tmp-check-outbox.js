// scripts/tmp-check-outbox.js (tam thoi, se xoa)
require('../tests/setup');
const db = require('../src/common/db');
(async () => {
  const p = await db.get("SELECT COUNT(*) c FROM notification_outbox WHERE status='pending'");
  console.log('pending outbox rows:', p.c);
})();
