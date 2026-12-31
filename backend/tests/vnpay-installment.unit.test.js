'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const isp = require('../src/public/vnpay-installment');

const row = { ref: 'abc123', amount: '5000000', created_at: '2026-12-31T18:00:00Z' };
const customer = {
  surname: 'Nguyễn Đình', forename: 'Đạt', address: '2 Đường Núi', city: 'Hà Nội',
  mobile: '090 000 0000', email: 'test@example.com',
};
const sign = data => crypto.createHmac('sha512', 'unit-test-only-key').update(data).digest('hex');
const txnId = '666821925535879169';

function gateway(t) {
  const vars = {
    VNPAY_DEMO_MODE: 'sandbox', VNPAY_TMN_CODE: 'TESTONLY',
    VNPAY_HASH_SECRET: 'unit-test-only-key', VNPAY_PUBLIC_ORIGIN: 'https://example.com',
    VNPAY_ISP_CLIENT_ID: 'test', VNPAY_ISP_USERNAME: 'test', VNPAY_ISP_PASSWORD: 'test-only',
    VNPAY_ISP_CLIENT_SECRET: '',
  };
  const original = Object.keys(vars).map(key => [key, process.env[key]]);
  Object.assign(process.env, vars);
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const config = { fee: 100000000, initCount: 0 };
  global.fetch = async (url, options) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, 'https://sandbox.vnpayment.vn');
    assert.equal(options.redirect, 'error');
    const reply = body => new Response(JSON.stringify({ rspCode: '00', ...body }));
    if (pathname === '/isp-svc/oauth/authenticate') {
      assert.deepEqual(JSON.parse(options.body), { clientId: 'test', username: 'test', password: 'test-only' });
      return reply({ data: { tokenType: 'Bearer', accessToken: 'fake' } });
    }
    assert.equal(options.headers.Authorization, 'Bearer fake');
    if (pathname === '/isp-svc/category/get-installment-info') {
      assert.equal(options.method, 'GET');
      assert.equal(searchParams.get('secureHash'), sign('TESTONLY|500000000|VND'));
      const total = 500000000 + config.fee;
      const info = {
        recurringNumberOfIsp: 6, recurringFrequency: 'monthly', amount: 500000000, currCode: 'VND',
        recurringAmount: Math.round(total / 6), totalIspAmount: total, feeAmount: config.fee,
      };
      return reply({ secureHash: 'a'.repeat(128), data: [{
        issuerCode: 'VTB', issuerName: 'Test', schemes: [{ scheme: 'JCB', recurringInfo: [info, { ...info, currCode: 'USD' }] }],
      }] });
    }
    assert.equal(pathname, '/isp-svc/payment/init');
    config.initCount++;
    const body = JSON.parse(options.body);
    assert.equal(body.secureHash, sign(body.reqId +
      '|abc123|Thanh toan tra gop abc123|TESTONLY|VTB|JCB|100000000|monthly|6|500000000|600000000|VND' +
      '|||Dat|Nguyen Dinh|0900000000|test@example.com|2 Duong Nui|Ha Noi|VN|127.0.0.1|Browser' +
      '|https://example.com/api/public/vnpay/return|https://example.com/thanh-toan/vnpay?ref=abc123|2.1.0|vn|20270101010000'));
    const fee = config.replyFee ?? config.fee;
    const secureHash = sign(['00', 'OK', txnId, 500000000, fee, 'VND', '', 'key'].join('|'));
    const payload = JSON.stringify({
      rspCode: '00', rspMsg: 'OK', transaction: { id: txnId, amount: 500000000, feeAmount: fee, currCode: 'VND' },
      dataKey: config.tamper ? 'different' : 'key', secureHash,
    });
    return new Response(payload.replace('"' + txnId + '"', txnId));
  };
  return config;
}

async function selection() {
  const plans = await isp.plans(row.amount);
  assert.equal(plans.length, 1);
  const [{ id, ...plan }] = plans;
  assert.deepEqual(plan, {
    issuerCode: 'VTB', issuerName: 'Test', scheme: 'JCB', periods: 6, frequency: 'monthly',
    recurringAmount: 1000000, total: 6000000, fee: 1000000,
  });
  return { row, customer, planId: id, ip: '::ffff:127.0.0.1', userAgent: 'Browser' };
}

test('ISP signs normalized customer data and preserves the numeric transaction ID', async t => {
  gateway(t);
  assert.deepEqual(await isp.init(await selection()), { ispTxnId: txnId, dataKey: 'key', tmnCode: 'TESTONLY' });
});

test('ISP rejects a modified payment key or an unexpected signed fee', async t => {
  const config = gateway(t);
  const args = await selection();
  config.tamper = true;
  await assert.rejects(isp.init(args), /Invalid ISP signature/);
  config.tamper = false;
  config.replyFee = 0;
  await assert.rejects(isp.init(args), /Invalid ISP transaction/);
});

test('ISP rechecks the selected offer and stays disabled outside sandbox', async t => {
  const config = gateway(t);
  const args = await selection();
  config.fee = 0;
  await assert.rejects(isp.init(args), { publicError: true });
  assert.equal(config.initCount, 0);
  process.env.VNPAY_DEMO_MODE = 'local';
  assert.equal(isp.enabled(), false);
  await assert.rejects(isp.plans(row.amount), /disabled/);
});
