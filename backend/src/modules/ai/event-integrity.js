'use strict';
// event-integrity.js — F-05 + F-09 (V17.957).
//
// F-05 EVENT BACKLOG OBSERVABILITY
//   Truoc day khong ai biet hang doi event dang ton bao nhieu, cu nhat bao lau,
//   event nao bi lap loi lien tuc, hay chet. `queueStatus()` chi dem tong so.
//   O day: do lag theo TUNG LOAI event (SLA nghiep vu khac nhau), sinh canh bao
//   co dedupe (1 canh bao dang mo / khoa, khong spam), co tenant/dept, severity,
//   retry, owner-service va trace id; KHONG chua secret hay noi dung nghiep vu.
//
// F-09 EVENT VERSIONING
//   Moi event co `event_version`; consumer tu choi version la (khong am tham
//   bo qua), va giu envelope thong nhat khi doc/ghi.

const db = require('../../common/db');

/** Version envelope hien tai cua ai_events. */
const EVENT_VERSION = 1;

/**
 * SLA xu ly (phut) theo loai event. Mac dinh `default`, override theo prefix
 * hoac ten cu the trong `ai_event_sla` cua manifest/ENV:
 *   AI_EVENT_SLA_MINUTES='{"default":60,"order_created":15}'
 */
function slaMinutes() {
  const base = { default: 60 };
  const raw = process.env.AI_EVENT_SLA_MINUTES;
  if (!raw) return base;
  try {
    const extra = JSON.parse(raw);
    return { ...base, ...(extra && typeof extra === 'object' ? extra : {}) };
  } catch { return base; }
}

function slaFor(eventType, cfg) {
  const t = String(eventType || '');
  return Number(cfg[t] ?? cfg.default ?? 60);
}

/**
 * Do backlog theo loai event.
 * @returns {{generated_at:string, groups:Array, totals:object}}
 */
async function measureBacklog(conn = null, { now = new Date(), user = null } = {}) {
  const scope = user ? require('./scope-guard').deptScopeWhere(user) : { sql: 'TRUE', params: [] };
  const c = conn && typeof conn.query === 'function' ? conn : db;
  const cfg = slaMinutes();
  const rows = await c.query(
    `SELECT event_type,
            COUNT(*) FILTER (WHERE status IN ('pending','processing')) AS pending,
            COUNT(*) FILTER (WHERE status = 'dead') AS dead,
            COUNT(*) FILTER (WHERE status = 'failed') AS failed,
            MIN(created_at) FILTER (WHERE status IN ('pending','processing')) AS oldest,
            MAX(attempts) AS max_attempts
       FROM ai_events WHERE ${scope.sql}
      GROUP BY event_type
      ORDER BY event_type`, scope.params
  );
  const groups = rows.map((r) => {
    const oldestMs = r.oldest ? new Date(r.oldest).getTime() : null;
    const ageSec = oldestMs == null ? 0 : Math.max(0, Math.round((now.getTime() - oldestMs) / 1000));
    const sla = slaFor(r.event_type, cfg);
    return {
      event_type: r.event_type,
      pending: Number(r.pending || 0),
      dead: Number(r.dead || 0),
      failed: Number(r.failed || 0),
      oldest_at: r.oldest || null,
      age_sec: ageSec,
      sla_minutes: sla,
      breaching: ageSec > sla * 60,
      max_attempts: Number(r.max_attempts || 0),
    };
  });
  const totals = groups.reduce((a, g) => ({
    pending: a.pending + g.pending, dead: a.dead + g.dead, failed: a.failed + g.failed,
    breaching: a.breaching + (g.breaching ? 1 : 0),
  }), { pending: 0, dead: 0, failed: 0, breaching: 0 });
  return { generated_at: now.toISOString(), event_version: EVENT_VERSION, groups, totals };
}

/**
 * Sinh canh bao cho backlog. Idempotent: `alert_key` on dinh theo loai van de +
 * event type, va chi 1 canh bao `open` cho moi key (unique partial index).
 * Da co canh bao mo => chi tang `occurrences` + cap nhat last_seen (khong spam).
 *
 * @returns {{created:number, refreshed:number, resolved:number, alerts:Array}}
 */
async function raiseBacklogAlerts(conn = null, { now = new Date() } = {}) {
  const c = conn && typeof conn.query === 'function' ? conn : db;
  const report = await measureBacklog(c, { now });
  const out = { created: 0, refreshed: 0, resolved: 0, alerts: [] };
  const activeKeys = new Set();

  for (const g of report.groups) {
    if (!g.pending && !g.dead) continue;
    const kind = g.dead > 0 ? 'dead' : (g.breaching ? 'backlog_age' : null);
    if (!kind) continue;
    const key = `event_backlog:${kind}:${g.event_type}`;
    activeKeys.add(key);
    const severity = g.dead > 0 ? 'urgent' : (g.age_sec > g.sla_minutes * 120 ? 'high' : 'normal');
    // Khong chua secret/noi dung nghiep vu: chi so lieu van hanh.
    const detail = {
      event_type: g.event_type, pending: g.pending, dead: g.dead, failed: g.failed,
      age_sec: g.age_sec, sla_minutes: g.sla_minutes, max_attempts: g.max_attempts,
      owner_service: 'backend:ai-orchestrator', trace: `event_type:${g.event_type}`,
    };
    const r = await c.query(
      `INSERT INTO ai_alerts(alert_key,source,severity,event_type,age_sec,retry_count,detail)
       VALUES(?, 'event_backlog', ?, ?, ?, ?, ?)
       ON CONFLICT (alert_key) WHERE status='open'
       DO UPDATE SET occurrences = ai_alerts.occurrences + 1, last_seen_at = CURRENT_TIMESTAMP,
                     age_sec = EXCLUDED.age_sec, retry_count = EXCLUDED.retry_count, detail = EXCLUDED.detail
       RETURNING id, (xmax = 0) AS inserted`,
      [key, severity, g.event_type, g.age_sec, g.max_attempts, JSON.stringify(detail)]
    );
    if (r[0] && r[0].inserted) out.created += 1; else out.refreshed += 1;
    out.alerts.push({ key, severity, kind, event_type: g.event_type });
  }

  // Tu dong dong canh bao da het van de (backlog xuong duoi nguong / dead-letter da xu ly).
  const open = await c.query("SELECT id, alert_key FROM ai_alerts WHERE source='event_backlog' AND status='open'");
  for (const a of open) {
    if (activeKeys.has(a.alert_key)) continue;
    await c.run("UPDATE ai_alerts SET status='resolved', resolved_at=CURRENT_TIMESTAMP WHERE id=? AND status='open'", [a.id]);
    out.resolved += 1;
  }
  return out;
}

/** Cac canh bao dang mo (cho /api/ready, control tower, monitoring). */
async function openAlerts(conn = null, { limit = 100 } = {}) {
  const c = conn && typeof conn.query === 'function' ? conn : db;
  return c.query(
    `SELECT id, alert_key, source, severity, status, event_type, dept_code, age_sec, retry_count,
            occurrences, first_seen_at, last_seen_at, detail
       FROM ai_alerts WHERE status='open' ORDER BY
       CASE severity WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, id
       LIMIT ${Math.min(Math.max(Number(limit) || 100, 1), 500)}`
  );
}

// ---------------------------------------------------------------------------
// F-09: event contract
// ---------------------------------------------------------------------------

/** Envelope chuan khi ghi event (giu cac cot lich su, them version + correlation). */
function envelope({ event_type, entity_type = null, entity_id = null, dept_code = null, payload = null,
  dedupe_key = null, event_version = EVENT_VERSION, correlation_id = null, aggregate_version = null } = {}) {
  if (!event_type) throw new Error('event_type la bat buoc');
  const v = Number(event_version);
  if (!Number.isInteger(v) || v < 1) throw new Error(`event_version khong hop le: ${event_version}`);
  return {
    event_type: String(event_type), entity_type, entity_id, dept_code,
    payload: payload == null ? null : JSON.stringify(payload).slice(0, 4000),
    dedupe_key: dedupe_key || `${event_type}:${entity_type || '-'}:${entity_id ?? '-'}`,
    event_version: v, correlation_id, aggregate_version,
  };
}

/**
 * Consumer kiem tra event co xu ly duoc khong.
 * Version la (cao hon, hoac thap hon muc toi thieu) => KHONG xu ly mu;
 * tra `ok:false` de caller ghi nhan dead-letter/thong bao, khong bo qua im lang.
 */
function validateEvent(ev, { supported = EVENT_VERSION, minSupported = 1 } = {}) {
  if (!ev || !ev.event_type) return { ok: false, reason: 'event_thieu_type', action: 'dead_letter' };
  const v = Number(ev.event_version == null ? EVENT_VERSION : ev.event_version);
  if (!Number.isInteger(v) || v < minSupported) return { ok: false, reason: `event_version_qua_cu:${ev.event_version}`, action: 'dead_letter', version: v };
  if (v > supported) return { ok: false, reason: `event_version_chua_ho_tro:${v}`, action: 'defer', version: v };
  return { ok: true, version: v };
}

module.exports = {
  EVENT_VERSION,
  measureBacklog, raiseBacklogAlerts, openAlerts,
  envelope, validateEvent, slaMinutes, slaFor,
};
