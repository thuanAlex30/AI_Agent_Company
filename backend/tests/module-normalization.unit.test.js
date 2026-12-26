const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/common/db');
const it = require('../src/modules/it/service');
const qa = require('../src/modules/qa/service');

async function callRoute(router, method, path, params = {}) {
  const { route } = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
  const req = { user: { username: 'test-owner', role: 'owner' }, ...params };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await route.stack.at(-1).handle(req, res);
  return res;
}

test('module routes validate inputs and create one scoped audit record', async (t) => {
  const writes = [];
  const conn = {
    async get() { return { dept_code: 'hr' }; },
    async run(sql, params) { writes.push({ sql, params }); return { lastInsertRowid: '25' }; },
  };
  t.mock.method(db, 'tx', (work) => work(conn));
  t.mock.method(db, 'get', conn.get);
  const campaigns = require('../src/routes/marketing');
  const overview = require('../src/routes/overview');
  const hr = require('../src/routes/hr');
  const cases = [
    [campaigns, '/campaigns', 'campaigns', 'marketing', { name: 'Launch', channel: 'seo', cost: '10' }, { id: 25 }],
    [overview, '/it-incidents', 'it_incidents', 'it', { code: 'IT-1', title: 'Incident' }, { id: 25, code: 'IT-1' }],
  ];
  for (const [router, path, table, dept, body, data] of cases) {
    writes.length = 0;
    const response = await callRoute(router, 'post', path, { body });
    assert.deepEqual(response.body, { ok: true, data });
    assert.equal(writes.length, 3);
    assert.match(writes[0].sql, new RegExp(`^INSERT INTO ${table}\\b`));
    assert.match(writes[1].sql, /^INSERT INTO audit_log\b/);
    assert.deepEqual(writes[1].params.slice(0, 4), ['test-owner', 'create', table, 25]);
    assert.match(writes[2].sql, /^INSERT INTO resource_dept\b/);
    assert.deepEqual(writes[2].params, [table, 25, dept, null]);
    if (table === 'campaigns') assert.equal(writes[0].params[2], 10);
  }

  writes.length = 0;
  for (const cost of [false, [], -1, 'junk', 1.5, '9007199254740992']) {
    const response = await callRoute(campaigns, 'post', '/campaigns', { body: { name: 'Launch', channel: 'seo', cost } });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.body.error.details.fields, ['cost']);
  }
  const badSeverity = await callRoute(overview, 'post', '/it-incidents', { body: { title: 'Incident', code: 'IT-1', severity: false } });
  assert.equal(badSeverity.statusCode, 400);
  const badMonth = await callRoute(hr, 'get', '/hr/payroll-preview', { query: { month: '2026-13' } });
  assert.equal(badMonth.statusCode, 400);
  assert.deepEqual(badMonth.body.error.details.fields, ['month']);
  const badHours = await callRoute(hr, 'post', '/trainings', { body: { employee_id: 25, topic: 'Training', hours: true } });
  assert.equal(badHours.statusCode, 400);
  assert.deepEqual(badHours.body.error.details.fields, ['hours']);
  assert.deepEqual(writes, []);

  await callRoute(hr, 'post', '/trainings', { body: { employee_id: 25, topic: 'Training', hours: '1.5' } });
  assert.deepEqual(writes[0].params, [25, 'Training', 1.5, 'planned']);
  await callRoute(hr, 'post', '/recruitments', { body: { position: 'Analyst', dept_code: 'hr' } });
  assert.deepEqual(writes[2].params.slice(0, 4), ['Analyst', 'hr', 1, 'open']);
});

test('IT incidents accept zero MTTR and reject invalid integer values before writing', async () => {
  const writes = [];
  const conn = {
    async get(sql) { return sql.includes('AVG') ? { a: 0 } : { c: '0', status: 'fixing' }; },
    async run(sql, params) { writes.push(params); },
  };
  for (const mttr_min of [-1, 2.5, true, 2147483648, 'invalid']) {
    await assert.rejects(it.setStatus(conn, 25, { status: 'resolved', mttr_min }), { code: 'VALIDATION', status: 400 });
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(await it.setStatus(conn, 25, { status: 'resolved', mttr_min: '0' }), { id: 25, status: 'resolved' });
  assert.deepEqual(writes[0], ['resolved', 0, 25]);
  assert.equal((await it.health(conn)).mttr_min, 0);
});

test('QA rejects invalid SKU and repeat values without letting them reach PostgreSQL', async () => {
  const lookups = [];
  const conn = {
    async get(sql, params) { lookups.push(params); return { sku: 'SKU-25', id: 25 }; },
    async run() { return { lastInsertRowid: '25' }; },
  };
  await assert.rejects(qa.create(conn, { ref_type: 'product', ref_id: {}, result: 'pass' }), { code: 'VALIDATION', status: 400 });
  assert.deepEqual(lookups, []);
  const input = { ref_type: 'product', ref_id: 'SKU-25', result: 'pass' };
  await assert.rejects(qa.create(conn, { ...input, repeat_of: 'NaN' }), { code: 'VALIDATION', status: 400 });
  assert.deepEqual(lookups, [['SKU-25']]);
  assert.deepEqual(await qa.create(conn, { ...input, repeat_of: '25' }), { id: 25 });
  assert.deepEqual(lookups.slice(1), [['SKU-25'], [25]]);
});
