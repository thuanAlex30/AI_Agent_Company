// No setup, pool or server. Exercise the real services with a read-only transaction.
const test = require('node:test');
const assert = require('node:assert/strict');
const sales = require('../src/modules/sales/service');
const gov = require('../src/modules/governance/approvals');

const order = { id: 7, customer_id: 20, contract_id: 3, status: 'pending_approval', fulfillment_status: 'pending_approval' };
const signed = { id: 3, customer_id: 20, status: 'signed' };
const decision = { decider: 4, decision: 'approved' };
const conflict = { code: 'CONFLICT', status: 409 };

function transaction(contract, document = order, refType = 'order') {
  const approval = { id: 9, ref_type: refType, ref_id: document.id, requester: 2, level: 'manager', status: 'pending' };
  const locks = [];
  return {
    locks,
    afterRelease(callback) { assert.equal(typeof callback, 'function'); },
    async get(sql) {
      if (sql.includes('FROM approvals')) return approval;
      if (sql.includes('FROM users')) return { id: decision.decider, role: 'owner', account_status: 'active' };
      if (sql.includes('FROM customers')) return { id: order.customer_id };
      if (sql.includes('JOIN orders')) {
        assert.match(sql, /FOR UPDATE OF ct$/);
        locks.push('contract');
        return contract;
      }
      if (sql.includes('FROM contracts')) {
        assert.doesNotMatch(sql, /FOR UPDATE/);
        return contract;
      }
      assert.fail('Unexpected read ' + sql);
    },
    async lock(sql) {
      if (sql.includes('FROM contracts')) { locks.push('contract'); return contract; }
      if (sql.includes('FROM orders')) { locks.push('order'); return document; }
      assert.fail('Unexpected lock ' + sql);
    },
    async query(sql) {
      assert.match(sql, /FROM approvals .*FOR UPDATE$/);
      locks.push('approvals');
      return [approval];
    },
    async run(sql) { assert.fail('Unexpected write ' + sql); },
  };
}

test('an order approval checks the locked contract and customer before any write', async () => {
  for (const contract of [
    null, { ...signed, status: 'pending_approval' }, { ...signed, status: 'terminated' },
    { ...signed, customer_id: 21 }, { ...signed, id: 8 },
  ]) {
    const c = transaction(contract);
    await assert.rejects(gov.decideApproval(c, 9, decision), conflict);
    assert.deepEqual(c.locks, ['contract', 'order', 'approvals']);
  }
});

test('release refuses a legacy approved order with an unsigned or mismatched contract', async () => {
  for (const contract of [{ ...signed, status: 'draft' }, { ...signed, customer_id: 21 }]) {
    const c = transaction(contract, { ...order, fulfillment_status: 'approved' });
    await assert.rejects(sales.releaseOrder(c, order.id), conflict);
    assert.deepEqual(c.locks, ['order']);
  }
});

test('creation rejects cross-customer and closed contracts before locking inventory', async () => {
  for (const contract of [{ ...signed, customer_id: 21 }, { ...signed, status: 'rejected' }, { ...signed, status: 'terminated' }]) {
    const c = transaction(contract);
    await assert.rejects(sales.createOrder(c, { ...order, code: 'TEST', items: [{ sku: 'TEST', qty: 1 }] }), conflict);
    assert.deepEqual(c.locks, ['contract']);
  }
});

test('terminal contracts cannot receive new requests or stale decisions', async () => {
  for (const status of ['signed', 'rejected', 'terminated']) {
    const contract = { ...signed, status };
    const c = transaction(contract, contract, 'contract');
    await assert.rejects(gov.requestApproval(c, { ref_type: 'contract', ref_id: contract.id, requester: 2 }), conflict);
    await assert.rejects(gov.decideApproval(c, 9, { ...decision, decision: 'rejected' }), conflict);
  }
});

test('unlinked orders and matching signed contracts pass, unsigned contracts can wait for approval', () => {
  assert.doesNotThrow(() => sales.assertOrderContract({ ...order, contract_id: null }, null));
  assert.doesNotThrow(() => sales.assertOrderContract(order, { ...signed, customer_id: '20' }));
  assert.doesNotThrow(() => sales.assertOrderContract(order, { ...signed, status: 'pending_approval' }, false));
});
