// public/lookup.js — P3 tra cứu đơn 2 yếu tố (mã DHxxx + SĐT/email, hoặc X-Lookup-Token)
// Chống dò quét: rate-limit + delay đều + 404 chung. Chỉ trả status/timeline/remain.
const express = require('express');
const crypto = require('crypto');
const { ok, fail } = require('../common/errors');
const { get, all, isExpired } = require('../common/db');
const { publicLookupLimiter } = require('./limiters');

const router = express.Router();
// SEC-03/PAY-01 FIX v7: limiter GAN THEO ROUTE — router.use se dem ca webhook/orders/chat
router.use(express.json({ limit: '100kb' }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normContact(s) {
  const raw = String(s || '').trim().toLowerCase().replace(/\s+/g, '');
  // [U6] SĐT nhập bằng +84/84/dấu chấm-gạch phải khớp SĐT đã lưu dạng 0...
  if (raw.includes('@')) return String(s).trim().toLowerCase();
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

/**
 * Timeline tra cuu don — PHAN BIET RO 2 TRUC: giao hang va thanh toan.
 *
 * LOI CU (da sua): `idx >= 4` (da giao) va `pay === 'paid'` duoc gop vao 1
 * dieu kien `complete`, nhung `steps[i].done` van dua vao `idx` => don DA GIAO
 * nhung CHUA TRA TIEN hien timeline "hoan tat" het trong khi `complete=false`.
 * Khach nhin thay mau thuan: "xong het roi ma van con no".
 *
 * CACH DUNG: tach hanh trinh giao hang (5 buoc) khoi trang thai thanh toan.
 * Buoc 'done' chi duoc danh dau xong khi DA GIAO **VA** DA THANH TOAN.
 */
async function buildTimeline(orderId, orderStatus, order = null) {
  const ships = await all('SELECT * FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 3', [orderId]);
  const ship = ships[0] || null;
  const steps = ['received', 'approved', 'making', 'shipping', 'done'];

  const ful = order && order.fulfillment_status ? String(order.fulfillment_status) : null;
  const pay = order && order.payment_status ? String(order.payment_status) : null;

  // --- Truc 1: GIAO HANG (0..4, chua tinh buoc 'done') ---
  let shipIdx = 0;
  if (ful) {
    if (ful === 'pending_approval' || ful === 'draft') shipIdx = 0;
    else if (ful === 'approved') shipIdx = 1;
    else if (ful === 'in_progress') shipIdx = 2;
    else if (ful === 'delivered') shipIdx = 3;
  } else {
    if (orderStatus === 'pending_approval') shipIdx = 0;
    else if (['pending', 'approved'].includes(orderStatus)) shipIdx = 1;
    else if (orderStatus === 'in_progress') shipIdx = 2;
    else if (['paid', 'partial', 'done'].includes(orderStatus)) shipIdx = 3;
  }
  // Van don la nguon su that CHI TIET hon ve giao hang.
  if (ship) {
    if (ship.status === 'shipping' || ship.status === 'failed') shipIdx = Math.max(shipIdx, 3);
    else if (ship.status === 'done') shipIdx = Math.max(shipIdx, 3);
  }

  // --- Truc 2: THANH TOAN + TRANG THAI DONG ---
  const closedFul = ['cancelled', 'rejected'];
  const isClosed = (ful && closedFul.includes(ful)) || (!ful && ['cancelled', 'refunded'].includes(orderStatus));
  const isRefunded = pay === 'refunded' || (!pay && orderStatus === 'refunded');

  if (isClosed) {
    return {
      steps: steps.map((s) => ({ key: s, done: false })),
      current: ful || orderStatus, cancelled: true,
      payment_status: pay || undefined, complete: false,
    };
  }

  // delivered = truc GIAO HANG xong. Fallback theo cot `status` cu CHI khi don
  // chua co fulfillment_status. Truoc day dieu kien `['paid','partial','done']`
  // ap dung ca khi da co fulfillment_status => don MOI TRA TIEN (chua giao) bi
  // bao "da giao". Thanh toan khong duoc suy ra giao hang.
  const delivered = shipIdx >= 3 && (ful
    ? (ful === 'delivered' || (ship && ship.status === 'done'))
    : (['paid', 'partial', 'done'].includes(orderStatus) || (ship && ship.status === 'done')));
  const paid = pay === 'paid' || isRefunded;
  const complete = delivered && paid;

  return {
    steps: steps.map((s, i) => ({
      key: s,
      // Buoc 'done' chi xong khi CA HAI truc deu xong.
      done: i < 4 ? i <= shipIdx : complete,
    })),
    // `current` = buoc dang dien ra theo truc giao hang, KHONG nhay len 'done'
    // chi vi da giao (con cho thanh toan).
    current: complete ? 'done' : steps[Math.min(shipIdx, 3)],
    cancelled: false,
    delivered,
    complete,
    // Khach can biet ro dang cho gi: giao hang xong nhung chua tra du.
    awaiting_payment: delivered && !paid,
    payment_status: pay || undefined,
  };
}

router.get('/orders/:code', publicLookupLimiter, async (req, res) => {
  const t0 = Date.now();
  try {
    const code = String(req.params.code || '').slice(0, 32).trim();
    // PRIVACY: thong tin lien he KHONG duoc dat trong query string.
    // Query string bi luu o: browser history, access log cua nginx/CDN,
    // referer header gui sang ben thu 3, analytics. => uu tien header.
    // `req.query.contact` chi con de khong pha client cu dang cache; se bo han
    // o phien ban sau va da ghi trong docs.
    const contact = normContact(
      req.headers['x-contact'] || req.query.contact || ''
    );
    const token = String(req.headers['x-lookup-token'] || '').slice(0, 128);
    const order = await get('SELECT * FROM orders WHERE code=? OR lookup_code=?', [code, code]);
    let authed = false;
    let customer = null;
    if (order) {
      customer = await get('SELECT * FROM customers WHERE id=?', [order.customer_id]);
      if (token) {
        const h = crypto.createHash('sha256').update(token).digest('hex');
        // `order_lookup_tokens.expires_at` la TEXT (migration 003) va trong DB
        // ton tai CA HAI dinh dang: ISO-UTC ('...T...Z') va gio VN khong TZ
        // ('YYYY-MM-DD HH:mm:ss'). So sanh CHUOI (hoac so sanh trong SQL) giua
        // hai dinh dang nay sai: '2026-12-22T19:00Z' < '2026-12-23 01:00' theo
        // chuoi du thuc te con han. => So sanh thoi diem that bang isExpired.
        const row2 = await get('SELECT id, expires_at FROM order_lookup_tokens WHERE order_id=? AND token_hash=?', [order.id, h]);
        if (row2 && !isExpired(row2.expires_at)) authed = true;
      } else if (contact) {
        // SO SANH HANG THOI GIAN: `===` thoat som o ky tu khac nhau => do dai
        // thoi gian tiet lo tien to dung. Hash ve cung do dai roi timingSafeEqual.
        const eq = (a, b) => {
          const ha = crypto.createHash('sha256').update(String(a)).digest();
          const hb = crypto.createHash('sha256').update(String(b)).digest();
          return crypto.timingSafeEqual(ha, hb);
        };
        const ph = normContact((customer && customer.phone) || '');
        const em = normContact(((customer && customer.email) || '').toLowerCase());
        if (ph && eq(ph, contact)) authed = true;
        else if (em && eq(em, contact)) authed = true;
      }
    }
    // Delay đều ~300ms chống timing-attack
    const elapsed = Date.now() - t0;
    if (elapsed < 300) await sleep(300 - elapsed);
    if (!order || !authed) {
      // Khong cache ca ket qua that bai (tranh dung cache de doan ma don).
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Vary', 'X-Contact, X-Lookup-Token');
      return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: 'Khong tim thay don' } });
    }
    // DU LIEU RIENG TU: cam moi tang cache (browser, CDN, reverse proxy).
    // `private` de proxy dung cache theo URL ma bo qua header xac thuc.
    // `Vary` de neu co cache nao van ton tai thi key phai tach theo header.
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Vary', 'X-Contact, X-Lookup-Token');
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
