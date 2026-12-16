'use strict';
// Probe tam thoi (V17.957 baseline) - se xoa sau khi hoan tat.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const db = require('../src/common/db');

(async () => {
  const t = await db.query('SELECT status, COUNT(*) n FROM ai_tasks GROUP BY status ORDER BY 2 DESC');
  console.log('TASKS:', t.map((x) => `${x.status}=${x.n}`).join(' '));
  const orphan = await db.get("SELECT COUNT(*) n FROM ai_tasks WHERE status='queued' AND assignee_agent IS NULL AND assignee_user IS NULL");
  console.log('ORPHAN_QUEUED:', orphan.n);
  const orphanOld = await db.get("SELECT COUNT(*) n FROM ai_tasks WHERE status='queued' AND assignee_agent IS NULL AND assignee_user IS NULL AND created_at < NOW() - INTERVAL '1 hour'");
  console.log('ORPHAN_QUEUED_OLD_1H:', orphanOld.n);
  const fb = await db.get('SELECT COUNT(*) n FROM ai_fallback');
  console.log('AI_FALLBACK:', fb.n);
  const fbOpen = await db.get("SELECT COUNT(*) n FROM ai_fallback WHERE status IN ('open','taken_over')");
  console.log('AI_FALLBACK_OPEN:', fbOpen.n);
  const e = await db.query('SELECT status, COUNT(*) n FROM ai_events GROUP BY status');
  console.log('EVENTS:', e.map((x) => `${x.status}=${x.n}`).join(' '));
  const oldest = await db.get("SELECT MIN(created_at) m, EXTRACT(EPOCH FROM (NOW()-MIN(created_at)))/60 mins FROM ai_events WHERE status='pending'");
  console.log('EVENT_OLDEST_PENDING_MIN:', oldest.m ? Math.round(Number(oldest.mins)) : null);
  const ap = await db.query('SELECT status, COUNT(*) n FROM approvals GROUP BY status');
  console.log('APPROVALS:', ap.map((x) => `${x.status}=${x.n}`).join(' '));
  const apDup = await db.query("SELECT ref_type, ref_id, COUNT(DISTINCT requester) rq, COUNT(*) n FROM approvals WHERE status='pending' GROUP BY ref_type, ref_id HAVING COUNT(DISTINCT requester) > 1");
  console.log('APPROVAL_DOCS_MULTI_REQUESTER:', apDup.length);
  const leaseStale = await db.get("SELECT COUNT(*) n FROM ai_tasks WHERE claim_expires_at IS NOT NULL AND claim_expires_at < NOW() AND status IN ('assigned','accepted','in_progress')");
  console.log('EXPIRED_LEASES_STILL_CLAIMED:', leaseStale.n);
  await db.closePool();
})().catch((e) => { console.error('PROBE_FAIL:', e.message); process.exit(1); });
