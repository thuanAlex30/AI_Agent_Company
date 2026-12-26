const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/common/db');

test('overview checks optional employee owners in the transaction before writing', async (t) => {
  const operations = [];
  const employees = new Map([
    [1, { dept_code: 'legal' }],
    [2, { dept_code: 'product' }],
    [3, { dept_code: 'hr' }],
    [4, { dept_code: null }],
  ]);
  const conn = {
    async get(sql, params) {
      assert.match(sql, /FROM employees WHERE id=\?/);
      operations.push(['lookup', ...params]);
      return employees.get(params[0]);
    },
    async run(sql, params) {
      const [, table] = /^INSERT INTO (\w+)/.exec(sql);
      operations.push([table, ...params]);
      return { lastInsertRowid: '25' };
    },
  };
  t.mock.method(db, 'get', () => assert.fail('owner lookup outside transaction'));
  t.mock.method(db, 'tx', (work) => work(conn));
  const router = require('../src/routes/overview');

  for (const [path, table, dept, id] of [
    ['/risks', 'risks', 'legal', 1],
    ['/product-features', 'product_features', 'product', 2],
  ]) {
    const { route } = router.stack.find((layer) => layer.route?.path === path && layer.route.methods.post);
    async function post(owner, role = dept) {
      operations.length = 0;
      const body = { title: 'Test' };
      if (owner !== undefined) body.owner = owner;
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(value) { this.body = value; },
      };
      await route.stack.at(-1).handle({ user: { username: 'test', role }, body }, res);
      return res;
    }

    await t.test(path + ' stores the normalized owner with the resource and audit', async () => {
      for (const [input, expected, role] of [
        [String(id), id, dept], [3, 3, 'owner'], [undefined, null, dept], [null, null, dept], ['', null, dept],
      ]) {
        const res = await post(input, role);
        assert.deepEqual(res.body, { ok: true, data: { id: 25 } });
        if (expected !== null) assert.deepEqual(operations.shift(), ['lookup', expected]);
        assert.deepEqual(operations.map(([name]) => name), [table, 'audit_log', 'resource_dept']);
        assert.equal(operations[0][3], expected);
        assert.deepEqual(operations[1].slice(1, 5), ['test', 'create', table, 25]);
        assert.deepEqual(operations[2], ['resource_dept', table, 25, dept, expected]);
      }
    });

    await t.test(path + ' refuses missing or inaccessible employees before any write', async () => {
      for (const [owner, status, code] of [[3, 403, 'FORBIDDEN'], [4, 403, 'FORBIDDEN'], [5, 404, 'NOT_FOUND']]) {
        const res = await post(owner);
        assert.equal(res.statusCode, status);
        assert.equal(res.body.error.code, code);
        assert.deepEqual(operations, [['lookup', owner]]);
      }
      const denied = await post(3, 'hr');
      assert.equal(denied.statusCode, 403);
      assert.deepEqual(operations, []);
    });

    await t.test(path + ' rejects malformed IDs before an employee lookup', async () => {
      for (const owner of [true, [1], {}, 0, -1, 1.5, '1.0', 'abc', '9007199254740992']) {
        const res = await post(owner);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.error.code, 'VALIDATION');
        assert.deepEqual(res.body.error.details.fields, ['owner']);
        assert.deepEqual(operations, []);
      }
    });
  }
});
