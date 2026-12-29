'use strict';
// event-observability.test.js — V17.957 F-05 (backlog observability + alerting)
// va F-09 (event versioning / contract integrity).
//
// Lo hong truoc fix:
//   F-05: queueStatus() chi dem TONG so event; khong ai biet event cu nhat theo
//         tung loai, khong co canh bao, event chet nam im trong bang.
//   F-09: khong co event_version; consumer xu ly mu event la; event khong hop le
//         bi coi nhu thanh cong va bien mat.
// Sau fix: measureBacklog() do lag theo loai event voi SLA rieng, raiseBacklogAlerts()
// dedupe canh bao va tu dong dong khi het van de, validateEvent() tu choi version la
// (defer/dead-letter) thay vi xu ly mu.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');

const db = require('../src/common/db');
const { get, run } = db;
const ev = require('../src/modules/ai/event-integrity');
const orchestrator = require('../src/modules/ai/orchestrator');

const S = Date.now();
const uniq = (p) => `${p}-${S}-${Math.random().toString(36).slice(2, 8)}`;

test('V27: pending legacy rows separate versioned runs, retry and a live owner block successors', async () => {
  // Exercise the real claim SQL against a transaction-local queue, including
  // its reclaim sweep, without touching any other consumer's fixtures.
  const rollback = new Error('rollback isolated queue');
  await assert.rejects(db.tx(async (c) => {
    await c.query('CREATE TEMP TABLE ai_events AS SELECT * FROM ai_events WITH NO DATA');
    await c.query('CREATE TEMP TABLE ai_plans AS SELECT * FROM ai_plans WITH NO DATA');
    await c.query('INSERT INTO ai_plans(trigger_event_id) VALUES (6)');
    await c.query(`INSERT INTO ai_events(id,entity_type,entity_id,status,attempts,aggregate_version)
      VALUES (1,'order',7,'pending',0,5), (2,'order',7,'pending',0,4),
             (3,'order',7,'pending',0,NULL), (4,'order',7,'pending',0,1),
             (5,'order',8,'processing',?,1), (6,'order',9,'processing',?,1)`,
    [orchestrator.MAX_ATTEMPTS, orchestrator.MAX_ATTEMPTS]);
    await c.query("UPDATE ai_events SET locked_until=clock_timestamp()-interval '1 second' WHERE id IN (5,6)");
    const claim = async () => (await orchestrator.claimEvents(5, c)).map((r) => Number(r.id));
    assert.deepEqual(await claim(), [2]);
    assert.equal((await c.get('SELECT status FROM ai_events WHERE id=5')).status, 'dead');
    const ack = await c.get('SELECT status,processed_at,locked_until FROM ai_events WHERE id=6');
    assert.equal(ack.status, 'done', 'lost acknowledgement after the final committed plan');
    assert.ok(ack.processed_at);
    assert.equal(ack.locked_until, null);
    await c.query("UPDATE ai_events SET status='pending',locked_until=clock_timestamp()+interval '1 hour' WHERE id=2");
    assert.deepEqual(await claim(), []);
    await c.query("UPDATE ai_events SET status='dead' WHERE id=2");
    assert.deepEqual(await claim(), [1]);
    await c.query("UPDATE ai_events SET aggregate_version=0 WHERE id=2");
    await c.query("UPDATE ai_events SET status='pending',locked_until=NULL WHERE id=2");
    assert.deepEqual(await claim(), []);
    await c.query("UPDATE ai_events SET status='done' WHERE id=1");
    assert.deepEqual(await claim(), [2]);
    await c.query("UPDATE ai_events SET status='done' WHERE id=2");
    assert.deepEqual(await claim(), [3]);
    await c.query("UPDATE ai_events SET status='done' WHERE id=3");
    assert.deepEqual(await claim(), [4]);
    throw rollback;
  }), (error) => error === rollback);
});

async function insertEvent({ type = 'test_event', status = 'pending', ageMinutes = 0, attempts = 0, version = 1 } = {}) {
  const key = uniq('EV');
  const created = new Date(Date.now() - ageMinutes * 60000).toISOString();
  await run(
    `INSERT INTO ai_events(event_type,dedupe_key,status,attempts,created_at,event_version)
     VALUES(?,?,?,?,?,?)`,
    [type, key, status, attempts, created, version]
  );
  const row = await get('SELECT * FROM ai_events WHERE dedupe_key=?', [key]);
  return row;
}

async function cleanup(rows) {
  for (const r of rows) {
    if (!r) continue;
    await run('DELETE FROM ai_events WHERE id=?', [r.id]);
  }
  await run("DELETE FROM ai_alerts WHERE alert_key LIKE ?", [`event_backlog:%:${S}%`]);
}

// ---------------------------------------------------------------------------
// F-05
// ---------------------------------------------------------------------------

test('F05-001: pending event age duoc do dung theo loai event', async () => {
  const t = `age_evt_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 45 });
  try {
    const r = await ev.measureBacklog(db);
    const g = r.groups.find((x) => x.event_type === t);
    assert.ok(g, 'phai co nhom cho event type');
    assert.equal(g.pending, 1);
    assert.ok(g.age_sec >= 44 * 60, `age phai >= 44 phut, thuc te ${g.age_sec}s`);
    assert.equal(g.breaching, false, '45 phut < SLA 60 phut mac dinh');
  } finally { await cleanup([a]); }
});

test('F05-002: event vuot SLA => breaching + sinh canh bao', async () => {
  const t = `stale_evt_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 200 });
  try {
    const r = await ev.measureBacklog(db);
    const g = r.groups.find((x) => x.event_type === t);
    assert.equal(g.breaching, true, '200 phut > SLA 60 phut');
    const raised = await ev.raiseBacklogAlerts(db);
    assert.ok(raised.alerts.some((x) => x.event_type === t && x.kind === 'backlog_age'));
    const open = await ev.openAlerts(db);
    assert.ok(open.some((x) => x.event_type === t), 'canh bao phai o trang thai open');
  } finally {
    await cleanup([a]);
    await run("UPDATE ai_alerts SET status='resolved' WHERE event_type=?", [t]);
  }
});

test('F05-003: canh bao duoc dedupe (khong spam), chi 1 ban ghi open', async () => {
  const t = `dedupe_evt_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 300 });
  try {
    await ev.raiseBacklogAlerts(db);
    await ev.raiseBacklogAlerts(db);
    await ev.raiseBacklogAlerts(db);
    const rows = await db.query("SELECT * FROM ai_alerts WHERE event_type=? AND status='open'", [t]);
    assert.equal(rows.length, 1, 'chi duoc 1 canh bao open cho moi khoa');
    assert.ok(Number(rows[0].occurrences) >= 3, 'occurrences phai dem so lan lap');
  } finally {
    await cleanup([a]);
    await run("UPDATE ai_alerts SET status='resolved' WHERE event_type=?", [t]);
  }
});

test('F05-004: event lap loi nhieu lan => retry_count duoc ghi nhan', async () => {
  const t = `retry_evt_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 200, attempts: 5 });
  try {
    await ev.raiseBacklogAlerts(db);
    const row = await get("SELECT * FROM ai_alerts WHERE event_type=? AND status='open'", [t]);
    assert.equal(Number(row.retry_count), 5);
  } finally {
    await cleanup([a]);
    await run("UPDATE ai_alerts SET status='resolved' WHERE event_type=?", [t]);
  }
});

test('F05-005: dead-letter event => canh bao severity urgent', async () => {
  const t = `dead_evt_${S}`;
  const a = await insertEvent({ type: t, status: 'dead', ageMinutes: 10 });
  try {
    await ev.raiseBacklogAlerts(db);
    const row = await get("SELECT * FROM ai_alerts WHERE event_type=? AND status='open'", [t]);
    assert.ok(row, 'phai co canh bao cho dead-letter');
    assert.equal(row.severity, 'urgent');
    assert.equal(row.alert_key, `event_backlog:dead:${t}`);
  } finally {
    await cleanup([a]);
    await run("UPDATE ai_alerts SET status='resolved' WHERE event_type=?", [t]);
  }
});

test('F05-006: consumer khong xu ly duoc event => backlog tang va duoc bao', async () => {
  const t = `no_consumer_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 120 });
  try {
    const st = await orchestrator.queueStatus(db);
    assert.equal(st.events.pending >= 1, true);
    assert.ok(Array.isArray(st.events.by_type));
    const g = st.events.by_type.find((x) => x.event_type === t);
    assert.ok(g && g.breaching, 'queueStatus phai lo ra event dang breaching');
  } finally { await cleanup([a]); }
});

test('F05-007: backlog xuong duoi nguong => canh bao tu dong resolved', async () => {
  const t = `recover_evt_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 200 });
  await ev.raiseBacklogAlerts(db);
  await run("UPDATE ai_events SET status='done' WHERE id=?", [a.id]);
  try {
    const out = await ev.raiseBacklogAlerts(db);
    assert.ok(out.resolved >= 1);
    const row = await get("SELECT status FROM ai_alerts WHERE event_type=? ORDER BY id DESC LIMIT 1", [t]);
    assert.equal(row.status, 'resolved');
  } finally { await cleanup([a]); }
});

test('F05-008: replay event khong tao side effect trung (dedupe_key)', async () => {
  const key = uniq('REPLAY');
  const first = await orchestrator.emitEvent({ event_type: 'test_replay', entity_type: 'x', entity_id: 1, dedupe_key: key });
  const second = await orchestrator.emitEvent({ event_type: 'test_replay', entity_type: 'x', entity_id: 1, dedupe_key: key });
  try {
    assert.equal(first.queued, true);
    assert.equal(second.queued, false, 'replay cung dedupe_key khong duoc tao event moi');
    const n = await get('SELECT COUNT(*) c FROM ai_events WHERE dedupe_key=?', [key]);
    assert.equal(Number(n.c), 1);
  } finally { await run('DELETE FROM ai_events WHERE dedupe_key=?', [key]); }
});

test('F05-009: canh bao co context van hanh, khong chua noi dung nghiep vu', async () => {
  const t = `ctx_evt_${S}`;
  const a = await insertEvent({ type: t, ageMinutes: 200 });
  try {
    await ev.raiseBacklogAlerts(db);
    const row = await get("SELECT detail FROM ai_alerts WHERE event_type=? AND status='open'", [t]);
    const d = typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail;
    assert.equal(d.event_type, t);
    for (const k of ['pending', 'dead', 'age_sec', 'sla_minutes', 'owner_service', 'trace']) {
      assert.ok(Object.prototype.hasOwnProperty.call(d, k), `thieu truong ${k}`);
    }
    assert.equal(Object.prototype.hasOwnProperty.call(d, 'payload'), false);
  } finally {
    await cleanup([a]);
    await run("UPDATE ai_alerts SET status='resolved' WHERE event_type=?", [t]);
  }
});

// ---------------------------------------------------------------------------
// F-09
// ---------------------------------------------------------------------------

test('F09-001: event hien tai hop le', () => {
  const v = ev.validateEvent({ event_type: 'order_created', event_version: 1 });
  assert.equal(v.ok, true);
  assert.equal(v.version, 1);
});

test('F09-002: legacy event thieu version duoc xu ly nhu version 1', () => {
  const v = ev.validateEvent({ event_type: 'order_created' });
  assert.equal(v.ok, true);
  assert.equal(v.version, 1);
});

test('F09-003: version la (moi hon consumer) => defer, khong xu ly mu', () => {
  const v = ev.validateEvent({ event_type: 'order_created', event_version: 99 });
  assert.equal(v.ok, false);
  assert.equal(v.action, 'defer');
});

test('F09-004: payload khong hop le / thieu type => dead_letter', () => {
  assert.equal(ev.validateEvent({}).action, 'dead_letter');
  assert.equal(ev.validateEvent({ event_type: 'x', event_version: 0 }).action, 'dead_letter');
  assert.equal(ev.validateEvent({ event_type: 'x', event_version: 'abc' }).action, 'dead_letter');
});

test('F09-005: envelope luon co version va correlation khi ghi', async () => {
  const key = uniq('ENV');
  const r = await orchestrator.emitEvent({ event_type: 'test_env', entity_type: 'x', entity_id: 7, dedupe_key: key, correlation_id: 'corr-1' });
  try {
    assert.equal(r.event_version, ev.EVENT_VERSION);
    const row = await get('SELECT * FROM ai_events WHERE dedupe_key=?', [key]);
    assert.equal(Number(row.event_version), ev.EVENT_VERSION);
    assert.equal(row.correlation_id, 'corr-1');
  } finally { await run('DELETE FROM ai_events WHERE dedupe_key=?', [key]); }
});

test('F09-006: envelope tu choi event_version khong hop le khi producer ghi', () => {
  assert.throws(() => ev.envelope({ event_type: 'x', event_version: 0 }), /event_version/);
  assert.throws(() => ev.envelope({}), /event_type/);
});

test('F09-007: duplicate event khong tao ban ghi thu 2', async () => {
  const key = uniq('DUP');
  await orchestrator.emitEvent({ event_type: 'test_dup', dedupe_key: key });
  const again = await orchestrator.emitEvent({ event_type: 'test_dup', dedupe_key: key });
  try {
    assert.equal(again.queued, false);
  } finally { await run('DELETE FROM ai_events WHERE dedupe_key=?', [key]); }
});

test('F09-008: out-of-order event giu aggregate_version de consumer tu choi ban cu', async () => {
  const key = uniq('AGG');
  await orchestrator.emitEvent({ event_type: 'test_agg', entity_type: 'order', entity_id: 3, dedupe_key: key, aggregate_version: 7 });
  try {
    const row = await get('SELECT aggregate_version FROM ai_events WHERE dedupe_key=?', [key]);
    assert.equal(Number(row.aggregate_version), 7);
  } finally { await run('DELETE FROM ai_events WHERE dedupe_key=?', [key]); }
});

test('F09-009: event version la khi xu ly => khong done, khong mat event', async () => {
  const a = await insertEvent({ type: 'future_evt', version: 99 });
  try {
    const r = await orchestrator.handleEvent(a);
    assert.equal(r.deferred, true);
    const row = await get('SELECT status, last_error FROM ai_events WHERE id=?', [a.id]);
    assert.equal(row.status, 'pending', 'event phai duoc giu lai de xu ly sau');
    assert.match(String(row.last_error), /version/i);
  } finally { await cleanup([a]); }
});

test('F05-008: loi DB khi doc hang doi => bao db_error, KHONG bao "0 event"', async () => {
  // Connection gia lap loi DB: truoc day .catch(() => ({c:0})) bien loi he thong
  // thanh "hang doi rong" => nguoi van hanh tuong he thong khoe.
  const broken = {
    get: async () => { throw new Error('connection refused'); },
    query: async () => { throw new Error('connection refused'); },
  };
  const st = await orchestrator.queueStatus(broken);
  assert.equal(st.db_ok, false, 'phai danh dau db khong doc duoc');
  assert.ok(Array.isArray(st.db_error) && st.db_error.length >= 1, 'phai co chi tiet loi');
  assert.match(String(st.db_error[0].error), /connection refused/);
  // Khong duoc coi la khoe: khong co executor => fallback_reason phai noi ro.
  assert.equal(st.executor.active, false);
});

test('F05-009: DB binh thuong => db_ok=true, khong co db_error', async () => {
  const st = await orchestrator.queueStatus(db);
  assert.equal(st.db_ok, true, JSON.stringify(st.db_error));
  assert.equal(st.db_error, null);
});
