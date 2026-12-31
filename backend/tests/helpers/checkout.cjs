const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const request = require('supertest');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');

function attempt(app, payload) {
  const proof = crypto.randomBytes(32).toString('hex');
  const key = digest(proof + digest(JSON.stringify(payload)));
  return () => request(app).post('/api/public/orders')
    .set('Idempotency-Key', key).send({ ...payload, proof });
}

async function prepareCheckout(app, input) {
  const delivery_type = input.delivery_type || 'pickup';
  const shipping_method = delivery_type === 'pickup' ? 'pickup' : 'standard';
  const cart = { items: input.items, delivery_type, shipping_method };
  const quote = await request(app).post('/api/public/orders/quote').send(cart).expect(200);
  assert.ok(quote.body.data.complete && quote.body.data.quote_id);
  return attempt(app, { ...input, ...cart, expected_account: null, quote_id: quote.body.data.quote_id });
}

async function checkout(app, input, status = 200) {
  const submit = await prepareCheckout(app, input);
  return submit().expect(status);
}

async function rejectInvalidItem(app, input, status) {
  const cart = { items: input.items, delivery_type: 'pickup', shipping_method: 'pickup' };
  const quote = await request(app).post('/api/public/orders/quote').send(cart).expect(status);
  const submit = attempt(app, { ...input, ...cart, expected_account: null, quote_id: '0'.repeat(64) });
  const rejected = await submit().expect(409);
  assert.equal(rejected.body.error.code, 'QUOTE_CHANGED');
  assert.equal(rejected.body.error.message, quote.body.error.message);
  return quote;
}

module.exports = { prepareCheckout, checkout, rejectInvalidItem };
