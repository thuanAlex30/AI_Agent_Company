const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrder } = require('../src/modules/sales/service');
const { moveStock } = require('../src/modules/supply/service');

test('ERP rejects malformed lines and out-of-range INTEGER quantities before an idempotent replay', async () => {
  const conn = {
    get() { assert.fail('invalid lines reached the database'); },
    run() { assert.fail('invalid lines reached a write'); },
  };
  const invalid = [null, { sku: [], qty: 1 }, { sku: ' ', qty: 1 },
    ...['0x10', '1e2', '1.0', true, [1], 0, -1, 2147483648].map(qty => ({ sku: 'A', qty }))];
  for (const line of invalid) {
    await assert.rejects(createOrder(conn, {
      customer_id: 1, idempotency_key: 'retry', items: [{ sku: 'B', qty: 1 }, line],
    }), { code: 'VALIDATION', status: 400 });
  }
});

test('ERP accepts the INTEGER upper boundary as a decimal string on replay', async () => {
  const conn = {
    get: async () => ({ id: 2, source: 'erp', customer_id: 1 }),
    query: async () => [{ sku: 'A', qty: 2147483647 }],
    run() { assert.fail('replay must not write'); },
  };
  const result = await createOrder(conn, {
    customer_id: 1, idempotency_key: 'retry', items: [{ sku: 'A', qty: '2147483647' }],
  });
  assert.deepEqual(result, { id: 2, deduped: true });
});

test('receipts and positive adjustments check the post-move balance after acquiring the SKU lock', async () => {
  let balance = Number.MAX_SAFE_INTEGER - 1;
  let locked = false;
  const writes = [];
  const conn = {
    lock() { assert.fail('stock uses NO KEY UPDATE'); },
    async get(sql) {
      if (sql.includes('FOR NO KEY UPDATE')) {
        locked = true;
        return { sku: 'A' };
      }
      assert.match(sql, /SUM\(qty\)/);
      assert.equal(locked, true);
      locked = false;
      return { s: String(balance) };
    },
    async run(sql, params) {
      writes.push(sql);
      if (sql.startsWith('INSERT INTO stock_moves')) balance += params[2];
      return { lastInsertRowid: 1 };
    },
  };
  await moveStock(conn, { sku: 'A', type: 'in', qty: 1 });
  assert.equal(balance, Number.MAX_SAFE_INTEGER);
  const count = writes.length;
  for (const type of ['in', 'adjust']) {
    await assert.rejects(moveStock(conn, { sku: 'A', type, qty: 1 }), { code: 'CONFLICT', status: 409 });
  }
  assert.equal(writes.length, count);
  await moveStock(conn, { sku: 'A', type: 'out', qty: -1 });
  assert.equal(balance, Number.MAX_SAFE_INTEGER - 1);
});
