const test = require('node:test');
const assert = require('node:assert/strict');
const { cancelOrder } = require('../src/modules/sales/service');

test('cancellation stops before reversing stock when receipts and order links disagree', async () => {
  for (const [payment_status, paid, mismatched] of [['unpaid', 50, 1], ['partial', 0, 0], ['paid', 0, 0]]) {
    const conn = {
      lock: async () => ({ id: 1, customer_id: 2, fulfillment_status: 'approved', payment_status, amount: 100 }),
      async get(sql) {
        if (sql.includes('COUNT(*) c FROM payments')) return { c: 0 };
        if (sql.includes('FROM debts d WHERE')) return { billed: 100, paid, wrong_customer: 0, wrong_balance: 0 };
        if (sql.includes('FROM payments p JOIN debts')) return { paid, mismatched };
        assert.fail('unexpected read ' + sql);
      },
      query() { assert.fail('stock must remain untouched'); },
      run() { assert.fail('cancellation must not write'); },
    };
    await assert.rejects(cancelOrder(conn, 1, 'sales'), { status: 409, code: 'CONFLICT' });
  }
});
