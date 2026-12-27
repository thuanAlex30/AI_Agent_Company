const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/common/db');
const logger = require('../src/common/logger');
const router = require('../src/routes/sales');
const trend = require('../src/modules/sales/trend');
const { APPROVED_REVENUE_SQL } = require('../src/modules/sales/service');

const day = '2024-02-29';
const range = { from: day, to: day };
const sales = { role: 'sales' };
const amount = '9007199254740993';
const empty = { days: [{ day, revenue: '0', orders: 0 }], revenue: '0', orders: 0 };

// Exercise the real permission middleware with an already-authenticated user.
function request(path, user, query) {
  const { route } = router.stack.find((layer) => layer.route?.path === path && layer.route.methods.get);
  return new Promise((resolve, reject) => {
    const res = {
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode || 200, body }); },
    };
    route.dispatch({ method: 'GET', user, query }, res, (err) => {
      if (err) resolve({ status: err.status, code: err.code });
      else reject(new Error('Missing response'));
    });
  });
}

function checkSql(sql, params) {
  assert.ok(sql.includes(APPROVED_REVENUE_SQL));
  assert.match(sql, /o\.order_date BETWEEN \?::date AND \?::date/);
  assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE)\b/i);
  assert.equal(db.qmarksToPg(sql).match(/\$\d+/g).length, params.length);
  assert.ok(!sql.includes(day));
}

test('trend and details require KPI access, details additionally require orders.read', async (t) => {
  t.mock.method(logger, 'warn', () => {});
  const get = t.mock.method(db, 'get', async () => empty);
  for (const role of ['accountant', 'staff', 'manager']) {
    assert.equal((await request('/sales/trend', { role }, range)).status, 403);
  }
  for (const role of ['accountant', 'cfo', 'manager']) {
    assert.equal((await request('/sales/trend/orders', { role }, { day })).status, 403);
  }
  assert.equal(get.mock.callCount(), 0);
  const res = await request('/sales/trend', { role: 'cfo' }, range);
  assert.deepEqual(res.body, { ok: true, data: { ...range, ...empty } });
  assert.deepEqual(get.mock.calls[0].arguments[1][0], ['finance']);
});

test('one scoped aggregate includes leap day, zero days and exact money', async (t) => {
  const from = '2024-02-28';
  const data = { days: [{ day: from, revenue: amount, orders: 1 }, ...empty.days], revenue: amount, orders: 1 };
  const get = t.mock.method(db, 'get', async (sql, params) => {
    checkSql(sql, params);
    assert.match(sql, /JOIN resource_dept rd ON rd\.table_name='orders' AND rd\.record_id=o\.id/);
    assert.match(sql, /rd\.dept_code=ANY\(\?::text\[\]\)/);
    assert.match(sql, /SUM\(o\.amount\).*COUNT\(\*\)/);
    assert.match(sql, /generate_series.*[\s\S]*LEFT JOIN daily/);
    assert.match(sql, /COALESCE\(SUM\(d\.revenue\), 0\)::text/);
    assert.deepEqual(params, [['sales', 'cskh', 'marketing'], from, day, from, 1]);
    return data;
  });
  const result = await trend.daily({ role: 'manager', dept_code: 'sales' }, { from, to: day, dept_code: 'hr' });
  assert.deepEqual(result, { from, to: day, ...data });
  assert.equal(get.mock.callCount(), 1);
});

test('details use a single scoped snapshot, stable ordering and an empty page still has a total', async (t) => {
  const row = { id: '9', code: 'SO9', order_date: day, amount, payment_status: 'paid', fulfillment_status: 'delivered', status: 'paid' };
  const get = t.mock.method(db, 'get', async (sql, params) => {
    checkSql(sql, params);
    assert.match(sql, /JOIN resource_dept.*[\s\S]*rd\.dept_code=ANY/);
    assert.match(sql, /FROM eligible ORDER BY id DESC LIMIT \? OFFSET \?/);
    assert.match(sql, /COUNT\(\*\) FROM eligible/);
    assert.match(sql, /o\.amount::text/);
    assert.match(sql, /ORDER BY o\.id DESC/);
    assert.deepEqual(params.slice(0, 3), [['sales'], day, day]);
    return { rows: params.at(-1) ? [] : [row], total: 1 };
  });
  const res = await request('/sales/trend/orders', sales, { day });
  assert.deepEqual(res.body, { ok: true, data: { rows: [row], total: 1 } });
  assert.deepEqual(get.mock.calls[0].arguments[1].slice(-2), [50, 0]);
  assert.deepEqual(await trend.orders(sales, { day, limit: '5', offset: '5' }), { rows: [], total: 1 });
  assert.deepEqual(get.mock.calls[1].arguments[1].slice(-2), [5, 5]);
  assert.equal(get.mock.callCount(), 2);
});

test('business scope distinguishes global, administrative and personal reads', async (t) => {
  const get = t.mock.method(db, 'get', async () => empty);
  const staff = { role: 'staff', dept_code: 'sales' };
  await assert.rejects(trend.daily(staff, range), { status: 403 });
  await assert.rejects(trend.daily({ role: 'director' }, range), { status: 403 });
  assert.equal(get.mock.callCount(), 0);
  await trend.daily({ ...staff, employee_code: 'E1' }, range);
  const [sql, params] = get.mock.calls[0].arguments;
  checkSql(sql, params);
  assert.match(sql, /rd\.owner_employee_id=o\.employee_id/);
  assert.match(sql, /e\.id=o\.employee_id[\s\S]*e\.dept_code=rd\.dept_code AND e\.code=\?/);
  assert.deepEqual(params, [['sales'], 'E1', day, day, day, 0]);
  await trend.daily({ role: 'coo' }, range);
  assert.deepEqual(get.mock.calls[1].arguments[1][0], ['ceo']);
  await trend.daily({ role: 'owner' }, range);
  assert.doesNotMatch(get.mock.calls[2].arguments[0], /resource_dept/);
});

test('invalid dates, ranges and page bounds fail before querying, inclusive 366 days works', async (t) => {
  const get = t.mock.method(db, 'get', async () => ({
    ...empty, days: Array.from({ length: 366 }, (_, i) => ({
      day: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), revenue: '0', orders: 0,
    })),
  }));
  for (const from of [undefined, '0000-01-01', '2023-02-29', '2024-2-29', [day], '2024-03-01', '2023-02-28']) {
    await assert.rejects(trend.daily(sales, { from, to: day }), { status: 400 });
  }
  for (const query of [{ day: '' }, { limit: '0' }, { limit: '101' }, { offset: '-1' }, { offset: '1000001' }, { limit: ['5'] }]) {
    await assert.rejects(trend.orders(sales, { day, ...query }), { status: 400 });
  }
  assert.equal(get.mock.callCount(), 0);
  await trend.daily(sales, { from: '2024-01-01', to: '2024-12-31' });
  assert.equal(get.mock.calls[0].arguments[1].at(-1), 365);
});

test('failed and incomplete results never become zero revenue or an empty page', async (t) => {
  const get = t.mock.method(db, 'get', async () => null);
  await assert.rejects(trend.daily(sales, range), { status: 500 });
  await assert.rejects(trend.orders(sales, { day }), { status: 500 });
  get.mock.mockImplementation(async () => { throw new Error('unavailable'); });
  await assert.rejects(trend.daily(sales, range), /unavailable/);
  await assert.rejects(trend.orders(sales, { day }), /unavailable/);
});
