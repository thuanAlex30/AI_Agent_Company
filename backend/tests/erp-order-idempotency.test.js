// Simulate when a concurrent commit becomes visible. Never open a database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrder } = require('../src/modules/sales/service');

const input = {
  created_by: 11, customer_id: 12, employee_id: 13, contract_id: 14, idempotency_key: 'retry',
  items: [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 4 }],
};
const original = {
  id: 15, created_by: '11', customer_id: '12', employee_id: '13', contract_id: '14',
  source: 'erp', status: 'pending', code: 'DH-ORIGINAL', amount: 700,
};

function transaction(stage, changes = {}) {
  const row = { ...original, ...changes };
  let reads = 0;
  return {
    async get(sql) {
      if (sql.includes('FROM orders')) return ++reads >= stage ? row : null;
      if (sql.includes('FROM customers')) return { id: 12 };
      if (sql.includes('FROM products')) return { price: 100 };
      if (sql.includes('FROM stock_moves')) return { s: stage === 2 ? 0 : 10 };
      assert.fail('Unexpected read ' + sql);
    },
    async lock(sql) {
      if (sql.includes('FROM contracts')) return { id: 14, customer_id: 12, status: 'signed' };
      assert.match(sql, /FROM products/);
      return { sku: 'A' };
    },
    async query(sql, params) {
      assert.match(sql, /FROM order_items/);
      assert.deepEqual(params, [original.id]);
      return [{ sku: 'A', qty: 3 }, { sku: 'B', qty: 4 }];
    },
    async insertIdempotent(table) {
      assert.equal(table, 'orders');
      assert.equal(stage, 3);
      return { deduped: true, row };
    },
    async run(sql) { assert.fail('Unexpected write ' + sql); },
  };
}

for (const [stage, label] of [[1, 'initial lookup'], [2, 'wait for depleted stock'], [3, 'insert conflict']]) {
  test('ERP retries validate owner, source and SKU totals at ' + label, async () => {
    const exact = await createOrder(transaction(stage), input);
    assert.equal(exact.deduped, true);
    assert.equal(exact.id, original.id);
    const split = [{ sku: 'B', qty: '4' }, { sku: 'A', qty: 1 }, { sku: 'A', qty: 2 }];
    assert.equal((await createOrder(transaction(stage), { ...input, items: split })).id, original.id);
    const conflict = { code: 'CONFLICT', status: 409 };
    for (const changes of [{ source: 'storefront' }, { created_by: 21 }, { employee_id: null }, { customer_id: 22 }, { contract_id: null }]) {
      await assert.rejects(createOrder(transaction(stage, changes), input), conflict);
    }
    for (const changes of [{ code: 'OTHER' }, { items: [{ sku: 'A', qty: 7 }] }, { items: [{ sku: 'A', qty: 4 }, { sku: 'B', qty: 3 }] }]) {
      await assert.rejects(createOrder(transaction(stage), { ...input, ...changes }), conflict);
    }
  });
}
