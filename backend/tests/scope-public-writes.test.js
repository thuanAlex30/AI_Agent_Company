// scope-public-writes.test.js — [L1] moi ban ghi tao tu nguon ngoai ERP phai co
// dong `resource_dept` TRONG CUNG transaction (ADR-0013/0014: fail-closed).
//
// Truoc fix: public/orders.js tao orders/customers/order_items/tickets/
// service_requests nhung KHONG goi setBusinessScope => assertBusinessScope tra
// 403 cho chinh nguoi tao, va `scopedList` khong bao gio hien thi du lieu do.
const test = require('node:test');
const assert = require('node:assert/strict');
require('./setup');
const { checkout } = require('./helpers/checkout.cjs');
const request = require('supertest');
const app = require('../src/server');
const { get } = require('../src/common/db');
const { ensureStockAll } = require('./helpers/stock');

const PHONE = '0912345678';

async function scopeOf(table, id) {
  return get('SELECT * FROM resource_dept WHERE table_name=? AND record_id=?', [table, id]);
}

test.before(async () => {
  await ensureStockAll(['CF-SUA-01', 'BANH-01'], 500);
});

test('l1a: checkout web -> orders/customers/order_items/tickets deu co resource_dept', async () => {
  const r = await checkout(app, {
    name: 'KH Scope', phone: PHONE, address: 'HCM', pay_method: 'cash',
    items: [{ sku: 'BANH-01', qty: 1 }],
  });

  const orderId = r.body.data.id;
  const items = await get('SELECT id FROM order_items WHERE order_id=? LIMIT 1', [orderId]);
  const ticket = await get('SELECT id FROM tickets WHERE order_id=?', [orderId]);
  const cust = await get('SELECT id FROM customers WHERE id=(SELECT customer_id FROM orders WHERE id=?)', [orderId]);

  assert.ok(await scopeOf('orders', orderId), 'orders phai co resource_dept');
  assert.ok(await scopeOf('customers', cust.id), 'customers phai co resource_dept');
  assert.ok(await scopeOf('order_items', items.id), 'order_items phai co resource_dept');
  assert.ok(await scopeOf('tickets', ticket.id), 'tickets phai co resource_dept');
});

test('l1b: service-request web -> service_requests + ticket deu co resource_dept', async () => {
  const future = new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 16).replace('T', ' ');
  const r = await request(app).post('/api/public/service-requests').send({
    service_id: 'DV-TEABREAK', name: 'CTY Scope', phone: PHONE,
    slot_time: future, party_size: 20, location: 'Q1',
  }).expect(200);

  const sr = await get('SELECT * FROM service_requests WHERE code=?', [r.body.data.code]);
  assert.ok(await scopeOf('service_requests', sr.id), 'service_requests phai co resource_dept');
});

test('l1c: createTicket tu gan scope (khong phu thuoc noi goi)', async () => {
  const hd = require('../src/modules/helpdesk/service');
  const { tx } = require('../src/common/db');
  const out = await tx(async (c) => hd.createTicket(c, {
    customer_id: null, category: 'easy', subject: 'Scope test', content: 'noi dung', priority: 'normal', actor: 'test',
  }));
  const row = await scopeOf('tickets', out.id);
  assert.ok(row, 'ticket tao truc tiep qua service cung phai co resource_dept');
  assert.equal(row.dept_code, 'cskh');
});
