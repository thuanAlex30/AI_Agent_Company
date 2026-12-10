// helpers/webhook.js — ky + gui webhook ngan hang gia lap (dung chung cho test tien).
const crypto = require('crypto');
const request = require('supertest');
const app = require('../../src/server');

async function postWebhook(payload) {
  const ts = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify(payload);
  const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${ts}.`).update(raw).digest('hex');
  return request(app).post('/api/public/payments/webhook')
    .set('x-signature', sig).set('x-timestamp', ts)
    .set('Content-Type', 'application/json').send(raw);
}

module.exports = { postWebhook };
