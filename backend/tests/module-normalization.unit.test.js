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
    async get(sql) {
      if (!sql.includes('AVG')) return { c: '0', status: 'fixing' };
      assert.match(sql, /AVG\(i\.mttr_min\) AS minutes/);
      return { minutes: 0, open_count: 0, p1_count: 0 };
    },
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

test('supply routes normalize scoped IDs, dates and signed stock quantities', async t => {
  const supply = require('../src/modules/supply/service');
  const router = require('../src/routes/supply');
  const moved = [];
  t.mock.method(db, 'get', async () => ({ dept_code: 'supply' }));
  t.mock.method(supply, 'moveStock', async (_, input) => { moved.push(input); return { id: 1 }; });
  const headers = { 'idempotency-key': 'request-1' };
  for (const path of ['/stock/in', '/stock/out']) {
    const result = await callRoute(router, 'post', path, { headers, body: { sku: 'SKU-1', qty: '2', ref_code: ' A ' } });
    assert.equal(result.statusCode, 200);
    const bad = await callRoute(router, 'post', path, { headers, body: { sku: 'SKU-1', qty: [2] } });
    assert.equal(bad.statusCode, 400);
  }
  assert.deepEqual(moved.map(v => [v.type, v.qty, v.ref_code, v.idempotency_key]), [
    ['in', 2, 'A', 'request-1'], ['out', -2, 'A', 'request-1'],
  ]);
  for (const body of [{ supplier_id: true }, { supplier_id: '1e3' }, { need_date: '2026-02-29' }, { need_date: '2026-13-01' }]) {
    const result = await callRoute(router, 'post', '/purchase-orders', { headers, body: { code: 'PO1', amount: 50, ...body } });
    assert.equal(result.statusCode, 400);
    assert.deepEqual(result.body.error.details.fields, Object.keys(body));
  }
  const invalidId = await callRoute(router, 'post', '/purchase-orders/:id/receive', { params: { id: '1.0' } });
  assert.equal(invalidId.statusCode, 400);
});

test('PO creation accepts a replay only for the same buyer and purchase data', async () => {
  const supply = require('../src/modules/supply/service');
  const input = { code: 'P1', amount: 100, supplier_id: 8, need_date: '2028-02-29', created_by: 5, idempotency_key: 'create-1' };
  const conn = {
    async query(sql) { assert.match(sql, /pg_advisory_xact_lock/); return []; },
    async get() { return { ...input, id: 2, supplier_id: '8', amount: '100', created_by: '5' }; },
    run() { assert.fail('retry must not write'); },
  };
  assert.deepEqual(await supply.createPO(conn, input), { id: 2, deduped: true });
  for (const change of [{ amount: 200 }, { created_by: 6 }, { code: 'P2' }, { supplier_id: 9 }, { need_date: null }]) {
    await assert.rejects(supply.createPO(conn, { ...input, ...change }), { code: 'CONFLICT' });
  }
});

test('receipt validates all lines, forwards the request key and posts inventory and payable once', async t => {
  const router = require('../src/routes/supply');
  const writes = [];
  const moves = [];
  const po = { id: 2, code: 'P1', status: 'approved', amount: 100 };
  const conn = {
    async get(sql, params) {
      if (sql.includes('FROM products') && ['A','B'].includes(params[0])) return { sku:params[0] };
      return sql.includes('FROM resource_dept') ? { dept_code:'supply' } : null;
    },
    async lock(sql) { return sql.includes('purchase_orders') ? { ...po } : { sku: 'A' }; },
    async query(sql) { return sql.includes('FROM stock_moves') ? moves : []; },
    async run(sql, values) {
      writes.push({ sql, values });
      if (sql.startsWith('INSERT INTO stock_moves')) {
        const [product_sku, , qty, ref_code, , idempotency_key] = values;
        moves.push({ product_sku, qty, ref_code, idempotency_key });
      }
      if (sql.startsWith('UPDATE purchase_orders')) po.status = 'received';
      return { changes: 1, lastInsertRowid: writes.length };
    },
  };
  t.mock.method(db, 'tx', work => work(conn));
  t.mock.method(db, 'get', async () => ({ dept_code: 'supply' }));
  const receive = items => callRoute(router, 'post', '/purchase-orders/:id/receive', {
    params: { id: '2' }, headers: { 'idempotency-key': 'retry-1' }, body: { items },
  });
  const first = { sku: 'B', qty: '2' };
  for (const invalid of [[], null, [first, null], [first, { sku: {}, qty: 1 }],
    ...[true, [1], 0, -1, '1e3', 1.5, '9007199254740992'].map(qty => [first, { sku: 'A', qty }])]) {
    assert.equal((await receive(invalid)).statusCode, 400);
  }
  assert.equal(writes.length, 0);
  assert.equal((await receive([{ sku:'missing', qty:1 }])).statusCode, 404);
  assert.equal(writes.length, 0);
  const items = [first, { sku: 'A', qty: 3 }];
  const posted = await receive(items);
  assert.equal(posted.statusCode, 200, JSON.stringify(posted.body.error));
  assert.equal(posted.body.data.status, 'received');
  assert.deepEqual(moves.map(m => [m.idempotency_key, m.qty]), [['po-retry-1-A-2', 3], ['po-retry-1-B-1', 2]]);
  const debts = writes.filter(w => w.sql.startsWith('INSERT INTO debts'));
  assert.equal(debts.length, 1);
  assert.ok(debts[0].values.includes('Payable P1 [payable-po-2]'));
  const n = writes.length;
  assert.equal((await receive(items)).body.data.deduped, true);
  assert.equal((await receive([first])).statusCode, 409);
  assert.equal((await receive([first, { sku: 'A', qty: 4 }])).statusCode, 409);
  assert.equal(writes.length, n);
});

test('QA and SOP persist numeric IDs, scope and the actor name separately', async t => {
  const writes = [];
  const conn = {
    async get() { return { sku: 'A' }; },
    async run(sql, values) { writes.push({ sql, values }); return { lastInsertRowid: 18 }; },
  };
  t.mock.method(db, 'tx', work => work(conn));
  // This router captures tx at module load. Isolate this test's connection.
  const path = require.resolve('../src/routes/supply');
  const previous = require.cache[path];
  delete require.cache[path];
  t.after(() => {
    if (previous) require.cache[path] = previous;
    else delete require.cache[path];
  });
  const router = require(path);
  const user = { id: 5, username: 'owner-5', role: 'owner' };
  const result = await callRoute(router, 'post', '/qa-checks', {
    user, body: { ref_type: 'product', ref_id: 'A', result: 'pass' },
  });
  assert.equal(result.statusCode, 200);
  assert.equal(writes[0].values.at(-1), 5);
  assert.equal(writes[1].values[0], 'owner-5');
  assert.deepEqual(writes[2].values, ['qa_checks', 18, 'qa', null]);
  const body = { dept_code: 'supply', title: ' Check ', owner: '7', due_date: '2027-01-01' };
  for (const invalid of [{ owner: '1.2' }, { due_date: '2026-02-29' }]) {
    const res = await callRoute(router, 'post', '/sop-tasks', { user, body: { ...body, ...invalid } });
    assert.equal(res.statusCode, 400);
  }
  assert.equal(writes.length, 3);
  assert.equal((await callRoute(router, 'post', '/sop-tasks', { user, body })).statusCode, 200);
  assert.deepEqual(writes[3].values, ['supply', 'Check', 7, '2027-01-01']);
  assert.deepEqual(writes[4].values, ['sop_tasks', 18, 'supply', null]);
  assert.equal(writes[5].values[0], 'owner-5');
});

test('stock service rejects coercion before reading or writing inventory', async () => {
  const supply = require('../src/modules/supply/service');
  const conn = { run() { assert.fail('unexpected stock write'); } };
  for (const qty of ['0x10', '1e3', '2.0', [1], true, 0, -1, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(supply.moveStock(conn, { sku: 'A', type: 'in', qty }), { code: 'VALIDATION' });
  }
});
