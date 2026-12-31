'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const {once} = require('node:events');

test('Disabled gateways expose configuration only, without cookies or payment access', async t => {
  process.env.VNPAY_DEMO_MODE = 'off';
  process.env.PAYOS_MODE = 'off';
  const app = express();
  app.use(express.json());
  app.use('/vnpay', require('../src/public/vnpay').router);
  app.use('/payos', require('../src/public/payos'));
  const server = app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  for (const gateway of ['/vnpay','/payos']) {
    const response = await fetch(base+gateway+'/config');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('set-cookie'),null);
    assert.match(response.headers.get('cache-control'),/no-store/);
    const data = (await response.json()).data;
    assert.deepEqual(data, gateway === '/vnpay' ? {mode:'off',channels:[],hasToken:false} : {mode:'off'});
    const denied = await fetch(base+gateway+'/create',{
      method:'POST',headers:{'Content-Type':'application/json'},body:'{}'
    });
    assert.equal(denied.status,404);
    assert.equal((await fetch(base+gateway+'/status/'+'a'.repeat(32))).status,404);
  }
  assert.equal((await fetch(base+'/vnpay/ipn')).status,404);
});
