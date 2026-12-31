'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {quoteCart} = require('../src/public/pricing-engine');

test('production rejects simulated payments before opening the server', () => {
  for (const settings of [{VNPAY_DEMO_MODE:'local'}, {VNPAY_DEMO_MODE:'sandbox'}, {PAYOS_MODE:'local'}]) {
    const result = spawnSync(process.execPath, [require.resolve('../src/config')], {
      encoding:'utf8', env:{NODE_ENV:'production', ...settings},
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Demo payments are disabled/);
  }
});

test('checkout rejects invalid units and overflowing baskets before inventory or promotions', async () => {
  for (const prices of [[-1],[0.5],[Infinity],[NaN],[Number.MAX_SAFE_INTEGER,1]]) {
    const products = prices.map((price,i)=>({sku:'X'+i,price}));
    const conn = {
      get: async ()=>assert.fail('unexpected downstream query'),
      all: async sql=>{assert.match(sql,/FROM products WHERE/);return products;},
      query: async sql=>{assert.match(sql,/FROM product_prices WHERE/);return [];},
    };
    const lines = products.map(({sku})=>({sku,qty:1}));
    await assert.rejects(quoteCart(conn,{lines}), {code:'INVALID_PRICE',status:409});
  }
});
