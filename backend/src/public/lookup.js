// public/lookup.js — P3 tra cứu đơn 2 yếu tố (mã DHxxx + SĐT/email, hoặc X-Lookup-Token)
// Chống dò quét: rate-limit + delay đều + 404 chung. Chỉ trả status/timeline/remain.
const express = require('express');
const crypto = require('crypto');
const { ok, fail } = require('../common/errors');
const { get, all } = require('../common/db');
const { nowISO } = require('../common/db');
const { businessDayVN } = require('../common/db');
const { publicLookupLimiter } = require('./limiters');

const router = express.Router();
// SEC-03/PAY-01 FIX v7: limiter GAN THEO ROUTE — router.use se dem ca webhook/orders/chat
router.use(express.json({ limit: '100kb' }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normContact(s) {
  const raw = String(s || '').trim().toLowerCase().replace(/\s+/g, '');
  // [U6] SĐT nhập bằng +84/84/dấu chấm-gạch phải khớp SĐT đã lưu dạng 0...
  let v = raw.replace(/[\.\-()]/g, '');
  if (v.startsWith('+84')) v = '0' + v.slice(3);
  else if (/^84\d{9,10}$/.test(v)) v = '0' + v.slice(2);
  return v;
}
function vietQrFor(code, amount) {
  const bank = String(process.env.VIETQR_BANK_BIN || '').trim();
  const accountNo = String(process.env.VIETQR_ACCOUNT_NO || '').trim();
  const accountName = String(process.env.VIETQR_ACCOUNT_NAME || '').trim();
  const amt = Math.round(Number(amount) || 0);
  const configured = Boolean(bank && accountNo);
  return {
    configured, bank_bin: bank || null, account_no: accountNo || null,
    account_name: accountName || null, amount: amt, content: code,
    qr_url: configured ? `https://img.vietqr.io/image/${encodeURIComponent(bank)}-${encodeURIComponent(accountNo)}-compact2.png?amount=${amt}&addInfo=${encodeURIComponent(code)}${accountName ? '&accountName=' + encodeURIComponent(accountName) : ''}` : null,
  };
}

async function buildTimeline(orderId, orderStatus, order = null) {
  const ships = await all('SELECT * FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 3', [orderId]);
  const ship = ships[0] || null;
  // Map ERP status -> buoc web
  const steps = ['received', 'approved', 'making', 'shipping', 'done'];
  // PHASE 4 (A2/D10): doc 2 truc MOI (giao hang + thanh toan) neu co, thay vi
  // chi doc cot `status` cu => khong con bao "hoan tat" khi chua giao hang.
  const ful = order && order.fulfillment_status ? String(order.fulfillment_status) : null;
  const pay = order && order.payment_status ? String(order.payment_status) : null;
  let idx = 0;
  if (ful) {
    if (ful === 'pending_approval' || ful === 'draft') idx = 0;
    else if (ful === 'approved') idx = 1;
    else if (ful === 'in_progress') idx = 2;
    else if (ful === 'delivered') idx = 4;
  } else {
    if (['pending_approval', 'pending', 'approved'].includes(orderStatus)) idx = orderStatus === 'pending_approval' ? 0 : 1;
    else if (orderStatus === 'in_progress') idx = 2;
    else if (['paid', 'partial', 'done'].includes(orderStatus)) idx = 4;
  }
  if (ship) {
    if (ship.status === 'shipping') idx = Math.max(idx, 3);
    else if (ship.status === 'done') idx = 4;
    else if (ship.status === 'failed') idx = 3;
  }
  if ((ful && ['cancelled', 'rejected'].includes(ful)) || (!ful && ['cancelled', 'refunded'].includes(orderStatus))) {
    return { steps: steps.map((s) => ({ key: s, done: false })), current: ful || orderStatus, cancelled: true };
  }
  // A2: "hoan tat" chi khi DA GIAO va DA THANH TOAN.
  const complete = idx >= 4 && pay === 'paid';
  return {
    steps: steps.map((s, i) => ({ key: s, done: i <= idx })),
    current: complete ? 'done' : steps[idx],
    cancelled: false,
    payment_status: pay || undefined,
    complete,
  };
}

router.get('/orders/:code', publicLookupLimiter, async (req, res) => {
  const t0 = Date.now();
  try {
    const code = String(req.params.code || '').slice(0, 32).trim();
    const contact = normContact(req.query.contact || req.headers['x-contact'] || '');
    const token = String(req.headers['x-lookup-token'] || '').slice(0, 128);
    const order = await get('SELECT * FROM orders WHERE code=? OR lookup_code=?', [code, code]);
    let authed = false;
    let customer = null;
    if (order) {
      customer = await get('SELECT * FROM customers WHERE id=?', [order.customer_id]);
      if (token) {
        const h = crypto.createHash('sha256').update(token).digest('hex');
        const row2 = await get('SELECT * FROM order_lookup_tokens WHERE order_id=? AND token_hash=? AND expires_at > ?', [order.id, h, nowISO()]);
        if (row2) authed = true;
      } else if (contact) {
        const ph = (customer?.phone || '').trim();
        const em = (customer?.email || '').trim().toLowerCase();
        if (ph && normContact(ph) === contact) authed = true;
        else if (em && normContact(em) === contact) authed = true;
      }
    }
    // Delay đều ~300ms chống timing-attack
    const elapsed = Date.now() - t0;
    if (elapsed < 300) await sleep(300 - elapsed);
    if (!order || !authed) {
      return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Khong tim thay don' } });
    }
    const debts = await all("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [order.id]);
    const amount = Number(order.amount);
    const paid = debts.reduce((s, d) => s + Number(d.paid || 0), 0);
    // [L5] remain phai theo 2 truc trang thai, khong chi cong no:
    //  - da huy / bi tu choi  => khong con phai thu (hien ly do)
    //  - da hoan tien        => remain 0
    const ful = String(order.fulfillment_status || '');
    const pay = String(order.payment_status || '');
    const closedStatus = ['cancelled', 'rejected'];
    const isClosed = closedStatus.includes(ful) || (!ful && closedStatus.includes(String(order.status)));
    const isRefunded = pay === 'refunded' || (!pay && String(order.status) === 'refunded');
    // [L5] Tien da nhan nhung chua phan bo (dang cho duyet) => khong bao khach tra lai.
    const heldRow = await get("SELECT COALESCE(SUM(amount),0) s FROM unallocated_payments WHERE order_id=? AND status IN ('held','refund_queued')", [order.id]);
    const held = Number(heldRow?.s || 0);
    let remain = Math.max(0, amount - paid - held);
    let remainReason = null;
    if (isClosed) { remain = 0; remainReason = 'Don da huy hoac bi tu choi'; }
    else if (isRefunded) { remain = 0; remainReason = 'Don da duoc hoan tien'; }
    const ships = await all('SELECT id, carrier, tracking_code, status, ship_fee FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 1', [order.id]);
    const timeline = await buildTimeline(order.id, order.status, order);
    return ok(res, {
      code: order.code,
      pay_method: order.pay_method || null,
      delivery_type: order.delivery_type || null,
      awaiting_approval: ful === 'pending_approval',
      vietqr: (order.pay_method === 'bank' && ful !== 'pending_approval' && !isClosed && remain > 0)
        ? vietQrFor(order.code, remain)
        : null,
      status: order.status,
      // PHASE 4: tra 2 truc moi de FE hien thi dung (khong chi 1 cot gop).
      fulfillment_status: order.fulfillment_status || null,
      payment_status: order.payment_status || null,
      amount,
      paid,
      remain,
      remain_reason: remainReason,
      held_amount: held,
      order_date: order.order_date,
      shipment: ships[0] ? { carrier: ships[0].carrier, status: ships[0].status, ship_fee: Number(ships[0].ship_fee || 0) } : null,
      timeline,
    });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
