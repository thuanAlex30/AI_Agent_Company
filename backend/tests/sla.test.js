const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const hd = require('../src/modules/helpdesk/service');

test('sla1: urgent ~+2h, high ~+4h (gio lich)', async () => {
  const base = new Date('2026-11-05T08:00:00Z');
  const parseUTC = (s) => { assert.match(s, /Z$/); return new Date(s); };
  const u = parseUTC(hd.slaDue('urgent', base));
  const h = parseUTC(hd.slaDue('high', base));
  assert.ok(Math.abs((u - base) / 3600000 - 2) < 0.05, 'urgent phai +2h');
  assert.ok(Math.abs((h - base) / 3600000 - 4) < 0.05, 'high phai +4h, khong phai 8h');
});

test('sla2: reopen tang reopen_count (FCR) + listSLA dung VIEW SLA_BREACH', async () => {
  const t = await hd.createTicket(null, { content: 'test sla ' + Date.now(), priority: 'normal', actor: 'test' });
  await hd.setTicket(null, t.id, { status: 'processing' }, 'test');
  await hd.setTicket(null, t.id, { status: 'resolved' }, 'test');
  const r = await hd.setTicket(null, t.id, { status: 'open' }, 'test');
  assert.equal(r.reopen_count, 1);
  const sla = await hd.listSLA(null);
  assert.ok(Array.isArray(sla));
});

test('sla3: thieu stars -> 400, thieu order/ticket -> 400 (cam rating nhap)', async () => {
  await assert.rejects(() => hd.addRating(null, { customer_id: 1, stars: null }), (e) => e.status === 400);
  await assert.rejects(() => hd.addRating(null, { customer_id: 1, stars: 5 }), (e) => e.status === 400 && /order_id|ticket_id/.test(e.message));
});

test('production: SLA is timezone independent and concurrent identical transitions apply once', async () => {
  const db = require('../src/common/db');
  const ticket = await db.tx(async c => {
    await c.query("SET LOCAL TIME ZONE 'Asia/Ho_Chi_Minh'");
    const created = await hd.createTicket(c, {content:'SLA concurrency',priority:'urgent'});
    const row = await c.get('SELECT extract(epoch from sla_due)*1000 AS due FROM tickets WHERE id=?',[created.id]);
    assert.equal(Number(row.due), Date.parse(created.sla_due));
    return created;
  });
  const results = await Promise.allSettled([1,2].map(() =>
    hd.setTicket(null,ticket.id,{status:'processing'},'sla-test')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,400);
  const audit = await db.get("SELECT COUNT(*) AS n FROM audit_log WHERE table_name='tickets' AND record_id=? AND action='update'",[ticket.id]);
  assert.equal(Number(audit.n),1);
});
