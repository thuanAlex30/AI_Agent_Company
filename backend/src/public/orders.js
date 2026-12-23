// public/orders.js — P2 checkout web→ERP (khép kín công ty)
// Tuân thủ: giá server resolvePrice, combo explode trừ kho thành phần,
// khử trùng KH, receivable+shipment+ticket qua service sở hữu, lookup token.
const express = require('express');
const crypto = require('crypto');
const { ok, fail, AppError } = require('../common/errors');
const { tx, insertedId, findByIdOrCode } = require('../common/db');
const { reqStr } = require('../common/validate');
const { publicOrderLimiter } = require('./limiters');
const { resolvePrice } = require('./price');
const pricing = require('./pricing-engine');
// [L1] Moi ban ghi tao tu nguon ngoai ERP phai gan scope TRONG cung transaction.
const { setBusinessScope, resolveResourceDept } = require('../common/scope');

const router = express.Router();
// SEC-03/PAY-01 FIX v7: limiter GAN THEO ROUTE — router.use o day se dem ca webhook/lookup/chat
router.use(express.json({ limit: '100kb' }));

// [U6] Chuan hoa SDT VN: bo space/cham/gach, +84|84 -> 0.
function normalizePhoneVN(s) {
  let v = String(s || '').trim().replace(/[\s.\-()]/g, '');
  if (v.startsWith('+84')) v = '0' + v.slice(3);
  else if (/^84\d{9,10}$/.test(v)) v = '0' + v.slice(2);
  return v;
}
function isPhoneVN(s) {
  return /^0\d{9,10}$/.test(normalizePhoneVN(s));
}
// [U6] VietQR that tu cau hinh moi truong (khong hardcode so tai khoan).
// Thieu cau hinh => configured=false (FE an anh QR, chi hien noi dung CK).
function vietQrConfig() {
  const bank = String(process.env.VIETQR_BANK_BIN || '').trim();
  const accountNo = String(process.env.VIETQR_ACCOUNT_NO || '').trim();
  const accountName = String(process.env.VIETQR_ACCOUNT_NAME || '').trim();
  return { bank, accountNo, accountName, configured: Boolean(bank && accountNo) };
}
function vietQrFor(code, amount) {
  const c = vietQrConfig();
  const amt = Math.round(Number(amount) || 0);
  const qrUrl = c.configured
    ? `https://img.vietqr.io/image/${encodeURIComponent(c.bank)}-${encodeURIComponent(c.accountNo)}-compact2.png?amount=${amt}&addInfo=${encodeURIComponent(code)}${c.accountName ? '&accountName=' + encodeURIComponent(c.accountName) : ''}`
    : null;
  return {
    configured: c.configured, bank_bin: c.bank || null, account_no: c.accountNo || null,
    account_name: c.accountName || null, amount: amt, content: code, qr_url: qrUrl,
  };
}
function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
}
function contactHash(phone, email) {
  return crypto.createHash('sha256').update(String(phone || '').trim().toLowerCase() + '|' + String(email || '').trim().toLowerCase()).digest('hex');
}
function lookupToken() {
  return crypto.randomBytes(24).toString('hex');
}
// [L16] Khong xoa ky tu khi luu: giu nguyen van (chi trim + gioi han do dai).
// An toan dua vao escape luc render (React text node) — repo khong dung
// dangerouslySetInnerHTML.
function sanitize(s, max = 500) {
  return String(s ?? '').trim().slice(0, max);
}

// [L17] Xu ly khi trung Idempotency-Key:
//  - cung key nhung payload KHAC => 409 (khong tra ve don cu)
//  - cung key nhung KHAC CHU SO HUU => 409 (khong tra du lieu don nguoi khac)
//  - dedupe => cap lookup_token MOI nhung CO GIOI HAN so token song song
//    (token cu chi luu hash, khong doc lai duoc, nen khong the tra lai token cu).
const MAX_LIVE_LOOKUP_TOKENS = 5;
async function dedupeOrderResponse(c, dup, idemHash, owner = {}) {
  const oldHash = dup.idempotency_hash;
  // FAIL-CLOSED: don cu khong co hash (tao truoc khi co cot) thi KHONG the chung
  // minh day la cung payload. Truoc day dieu kien `oldHash && idemHash` bo qua
  // kiem tra => ai dung trung Idempotency-Key cung nhan duoc lookup_token MOI
  // cua don nguoi khac (key do client tu dat, khong phai bi mat).
  if (!oldHash || !idemHash || String(oldHash) !== String(idemHash)) {
    throw new AppError('CONFLICT', 'Idempotency-Key da dung cho mot don khac (payload khac)', 409);
  }
  // Hash khong phai bang chung SO HUU: idempotency key la do client tu dat nen
  // co the trung giua 2 khach. Chi tra loi khi dung chu so huu cua don.
  const acc = owner.customerAccountId == null ? null : Number(owner.customerAccountId);
  const dupAcc = dup.customer_account_id == null ? null : Number(dup.customer_account_id);
  let sameOwner;
  if (dupAcc != null || acc != null) {
    sameOwner = dupAcc != null && acc != null && dupAcc === acc;
  } else {
    const cu = await c.get('SELECT phone, email FROM customers WHERE id=?', [dup.customer_id]);
    const ph = String(owner.phone || '').trim();
    const em = String(owner.email || '').trim().toLowerCase();
    sameOwner = Boolean(cu) && (
      (ph && String(cu.phone || '') === ph)
      || (em && String(cu.email || '').toLowerCase() === em));
  }
  if (!sameOwner) {
    throw new AppError('CONFLICT', 'Idempotency-Key da dung cho mot don khac (payload khac)', 409);
  }
  const { toSqlDateTime } = require('../common/db');
  const rawTok = lookupToken();
  const tokHash = crypto.createHash('sha256').update(rawTok).digest('hex');
  await c.run('INSERT INTO order_lookup_tokens(order_id,token_hash,expires_at) VALUES(?,?,?)',
    [dup.id, tokHash, toSqlDateTime(new Date(Date.now() + 30 * 86400000))]);
  // Gioi han token song song: expires_at la TEXT (2 dinh dang gio) nen so sanh
  // het han lam o JS bang Time.isExpired, khong so sanh chuoi/timestamp trong SQL.
  const Time = require('../common/time');
  const live = await c.query('SELECT id, expires_at FROM order_lookup_tokens WHERE order_id=? ORDER BY id DESC', [dup.id]);
  const stale = live.filter((t) => Time.isExpired(t.expires_at, new Date())).map((t) => t.id);
  if (stale.length) await c.run(`DELETE FROM order_lookup_tokens WHERE id IN (${stale.map(() => '?').join(',')})`, stale);
  const keep = live.filter((t) => !stale.includes(t.id)).slice(0, MAX_LIVE_LOOKUP_TOKENS).map((t) => t.id);
  if (keep.length) {
    await c.run(`DELETE FROM order_lookup_tokens WHERE order_id=? AND id NOT IN (${keep.map(() => '?').join(',')})`, [dup.id, ...keep]);
  }
  const awaiting = String(dup.fulfillment_status || '') === 'pending_approval';
  return {
    id: Number(dup.id), code: dup.code, amount: Number(dup.amount), status: dup.status,
    fulfillment_status: dup.fulfillment_status || null, payment_status: dup.payment_status || null,
    awaiting_approval: awaiting, pay_method: dup.pay_method || null, delivery_type: dup.delivery_type || null,
    vietqr: (dup.pay_method === 'bank' && !awaiting) ? vietQrFor(dup.code, dup.amount) : null,
    lookup_token: rawTok, deduped: true,
  };
}

async function findOrCreateCustomer(c, { name, phone, email, address }) {
  const ph = String(phone || '').trim();
  const em = String(email || '').trim().toLowerCase();
  let cust = null;
  if (ph) cust = await c.get('SELECT * FROM customers WHERE phone=?', [ph]);
  if (!cust && em) cust = await c.get('SELECT * FROM customers WHERE lower(email)=?', [em]);
  const hash = contactHash(ph, em);
  if (cust) {
    await c.run('UPDATE customers SET contact_hash=?, email=COALESCE(email,?), address=COALESCE(address,?) WHERE id=?', [hash, email || null, address || null, cust.id]);
    // [L1] KH cu co the chua co dong scope (du lieu truoc migration) — bo sung
    // trong cung tx, khong ghi de phong ban da gan.
    const had = await c.get('SELECT 1 AS x FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', cust.id]);
    if (!had) {
      const dept = await resolveResourceDept(c, 'customers', { ownerEmployeeId: cust.owner_employee_id });
      await setBusinessScope(c, 'customers', cust.id, dept, cust.owner_employee_id);
    }
    return (await c.get('SELECT * FROM customers WHERE id=?', [cust.id]));
  }
  // PHASE 6 (A11): ma khach khong dua vao dong ho (truoc day lap sau ~16,7 phut).
  const code = require('../common/codes').newBusinessCode('KHW', 6);
  const r = await c.run(
    'INSERT INTO customers(code,name,phone,email,address,type,contact_hash) VALUES(?,?,?,?,?,?,?)',
    [code, sanitize(name, 120), ph || null, em || null, sanitize(address, 300), 'retail', hash]
  );
  const id = insertedId(r, 'customers');
  // [L1] Gan scope cho KH moi tao (cung transaction).
  const dept = await resolveResourceDept(c, 'customers', {});
  await setBusinessScope(c, 'customers', id, dept);
  return c.get('SELECT * FROM customers WHERE id=?', [id]);
}

// POST /api/public/orders/quote — bao gia gio hang (server la nguon su that)
// Tra ve tung dong, subtotal, discount, phi ship, tong tien. KHONG tao don.
router.post('/orders/quote', publicOrderLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const out = await pricing.quoteCart(null, {
      lines: Array.isArray(body.items) ? body.items : [],
      promoCode: body.promo_code || null,
      shippingMethod: body.shipping_method || null,
      deliveryType: String(body.delivery_type || 'delivery') === 'pickup' ? 'pickup' : 'delivery',
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// GET /api/public/shipping-methods — phuong thuc giao hang cau hinh trong DB.
router.get('/shipping-methods', publicOrderLimiter, async (req, res) => {
  try {
    const items = await pricing.listShippingMethods();
    res.set('Cache-Control', 'public, max-age=60');
    return ok(res, { items });
  } catch (e) { return fail(res, e); }
});

// POST /api/public/coupons/validate — kiem tra ma giam gia (khong tao don).
router.post('/coupons/validate', publicOrderLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const q = await pricing.quoteCart(null, {
      lines: Array.isArray(body.items) ? body.items : [],
      promoCode: body.promo_code || body.code || null,
      shippingMethod: body.shipping_method || null,
      deliveryType: String(body.delivery_type || 'delivery') === 'pickup' ? 'pickup' : 'delivery',
    });
    return ok(res, { code: q.promo.code, applied: q.promo.applied, reason: q.promo.reason, discount: q.discount, total: q.total });
  } catch (e) { return fail(res, e); }
});

// POST /api/public/orders — checkout
router.post('/orders', publicOrderLimiter, async (req, res) => {
  try {
    const body = req.body || {};    const name = sanitize(reqStr(body, 'name', { max: 120 }));
    const phone = normalizePhoneVN(body.phone || '');
    const email = String(body.email || '').trim().toLowerCase();
    if (!isPhoneVN(phone) && !isEmail(email)) throw new AppError('VALIDATION', 'B\u1ea1n c\u1ea7n nh\u1eadp s\u1ed1 \u0111i\u1ec7n tho\u1ea1i Vi\u1ec7t Nam (0xxxxxxxxx) ho\u1eb7c email h\u1ee3p l\u1ec7', 400);
    if (phone && !isPhoneVN(phone)) throw new AppError('VALIDATION', 'S\u1ed1 \u0111i\u1ec7n tho\u1ea1i ch\u01b0a \u0111\u00fang. V\u00ed d\u1ee5: 0901234567', 400);
    if (email && !isEmail(email)) throw new AppError('VALIDATION', 'Email ch\u01b0a \u0111\u00fang', 400);
    const address = sanitize(body.address || '', 300);
    const note = sanitize(body.note || '', 500);
    const payMethod = reqStr(body, 'pay_method', { max: 20 });
    if (!['cash', 'bank', 'ewallet'].includes(payMethod)) throw new AppError('VALIDATION', 'Vui l\u00f2ng ch\u1ecdn ph\u01b0\u01a1ng th\u1ee9c thanh to\u00e1n', 400);
    // [U6] Giao h\u00e0ng vs nh\u1eadn t\u1ea1i qu\u00e1n; m\u1eb7c \u0111\u1ecbnh theo payload c\u0169 (kh\u00f4ng g\u1eedi => delivery n\u1ebfu c\u00f3 \u0111\u1ecba ch\u1ec9).
    const rawDelivery = String(body.delivery_type || (address ? 'delivery' : 'pickup')).trim().toLowerCase();
    const deliveryType = ['delivery', 'pickup'].includes(rawDelivery) ? rawDelivery : null;
    if (!deliveryType) throw new AppError('VALIDATION', 'Vui l\u00f2ng ch\u1ecdn giao h\u00e0ng ho\u1eb7c nh\u1eadn t\u1ea1i qu\u00e1n', 400);
    // [U6] Tuong thich nguoc: payload cu khong gui delivery_type (address ngan nhu 'HCM') van dat duoc;
    // client moi gui delivery_type='delivery' => bat buoc dia chi day du >=10 ky tu.
    if (body.delivery_type !== undefined && deliveryType === 'delivery' && address.length < 10) throw new AppError('VALIDATION', 'Vui l\u00f2ng nh\u1eadp \u0111\u1ecba ch\u1ec9 giao h\u00e0ng \u0111\u1ea7y \u0111\u1ee7 (s\u1ed1 nh\u00e0, \u0111\u01b0\u1eddng, qu\u1eadn/huy\u1ec7n)', 400);
    if (body.delivery_type !== undefined && deliveryType === 'delivery' && !address) throw new AppError('VALIDATION', 'Vui l\u00f2ng nh\u1eadp \u0111\u1ecba ch\u1ec9 giao h\u00e0ng \u0111\u1ea7y \u0111\u1ee7 (s\u1ed1 nh\u00e0, \u0111\u01b0\u1eddng, qu\u1eadn/huy\u1ec7n)', 400);
    const items = body.items;
    if (!Array.isArray(items) || !items.length || items.length > 20) throw new AppError('VALIDATION', 'Vui l\u00f2ng ch\u1ecdn t\u1eeb 1 \u0111\u1ebfn 20 m\u00f3n', 400);
    const promoCode = body.promo_code ? pricing.upperCode(body.promo_code) : null;
    const shippingMethod = body.shipping_method ? String(body.shipping_method).trim().slice(0, 32) : null;
    // Khach da dang nhap (tuy chon): don duoc gan vao tai khoan de hien lich su.
    // Token sai/het han => coi nhu khach vang lai (khong chan viec dat hang),
    // nhung KHONG bao gio tin du lieu tai khoan tu body. optionalCustomer kiem
    // tra ca aud/iss/auth_version/trang thai tai khoan trong DB.
    const custOpt = await require('./customer-iam').optionalCustomer(req);
    const customerAccountId = custOpt ? custOpt.id : null;
    const idemKey = String(req.headers['idempotency-key'] || body.idempotency_key || '').slice(0, 64) || null;
    // [L17] Key phai gan voi PAYLOAD: cung key nhung doi mon/doi so tien khong
    // duoc tra ve don cu. Hash duoc luu cung don va so sanh khi dedupe.
    // Payload hash gom ca ma giam gia + phuong thuc giao + tai khoan: 2 don
    // khac nhau ve quyen loi KHONG duoc coi la trung.
    const idemHash = idemKey ? crypto.createHash('sha256')
      .update(JSON.stringify({ name, phone, email, address, note, payMethod, deliveryType, items, promoCode, shippingMethod, customerAccountId }))
      .digest('hex') : null;

    const owner = { customerAccountId, phone: normalizePhoneVN(phone), email: String(email || '').trim().toLowerCase() };
    const out = await tx(async (c) => {
      if (idemKey) {
        const dup = await c.get('SELECT * FROM orders WHERE idempotency_key=?', [idemKey]);
        if (dup) return dedupeOrderResponse(c, dup, idemHash, owner);
      }
      const cust = await findOrCreateCustomer(c, { name, phone, email, address });
      // Resolve giá + explode combo
      // P1-10: KHONG kiem tra ton thu cong o day — nguon kiem tra ton DUY NHAT
      // la supplyService.moveStock (co lock + kiem tra ton) chay trong cung tx.
      // Kiem tra thu cong co the LECH voi moveStock (race) => oversell.
      let amount = 0;
      const lines = []; // {sku, qty, price, cost}
      for (const it of items) {
        const sku = String(it.sku || '').slice(0, 32);
        const qty = Number(it.qty);
        if (!sku || !Number.isInteger(qty) || qty <= 0 || qty > 100) throw new AppError('VALIDATION', 'S\u1ed1 l\u01b0\u1ee3ng m\u1ed7i m\u00f3n ph\u1ea3i t\u1eeb 1 \u0111\u1ebfn 100', 400);
        const p = await c.get('SELECT * FROM products WHERE sku=? AND COALESCE(is_published, TRUE) IS TRUE', [sku]);
        if (!p) throw new AppError('NOT_FOUND', 'M\u00f3n b\u1ea1n ch\u1ecdn \u0111\u00e3 ng\u1eebng b\u00e1n. Vui l\u00f2ng ch\u1ecdn m\u00f3n kh\u00e1c.', 404);
        const pr = await resolvePrice(sku, p.price, 'web', c);
        amount += Number(pr.price) * qty;
        lines.push({ sku, qty, price: Number(pr.price), cost: Number(p.cost), rule_id: pr.rule_id });
      }
      if (amount <= 0) throw new AppError('VALIDATION', 'T\u1ed5ng ti\u1ec1n \u0111\u01a1n h\u00e0ng c\u1ea7n l\u1edbn h\u01a1n 0', 400);
      const subtotal = amount;
      // Giam gia + phi ship: TINH LAI O SERVER trong chinh transaction nay.
      // Ma khach gui chi la GOI Y; ket qua lay tu PostgreSQL.
      // KHOA dong khuyen mai truoc khi dem luot dung: neu khong, 2 khach dat
      // cung luc voi luot cuoi cung deu thay "con luot" (usage_limit /
      // per_customer_limit bi vuot), va UPDATE used_count se vi pham CHECK.
      // FOR UPDATE chi tren dung 1 dong => chi tuan tu hoa cac don cung ma.
      if (promoCode) await c.get('SELECT id FROM promotions WHERE upper(code)=? FOR UPDATE', [pricing.upperCode(promoCode)]);
      const promo = promoCode
        ? await pricing.evaluatePromotion(c, { code: promoCode, lines, subtotal, accountId: customerAccountId, customerId: cust.id })
        : { ok: false, code: null, discount: 0, promo: null, reason: null };
      // Khach da nhap ma => ma sai phai bao loi ro rang, khong im lang bo qua
      // (khach se tuong da duoc giam).
      if (promoCode && !promo.ok) throw new AppError('VALIDATION', promo.reason || 'Ma giam gia khong hop le', 400, { fields: ['promo_code'] });
      const discount = Math.max(0, Number(promo.discount || 0));
      const ship = await pricing.resolveShipping(c, { method: shippingMethod, subtotal, deliveryType });
      const shipFee = Number(ship.fee || 0);
      amount = Math.max(0, subtotal - discount) + shipFee;
      // PHASE 4 (A1): don >= nguong phai duyet truoc khi tru kho.
      // [L2] Nguong doc tu approval-matrix.json (gov.needsApproval), khong hardcode.
      // Nguong xet tren TONG PHAI TRA (sau giam gia, da gom ship).
      const gov = require('../modules/governance/approvals');
      const needsApproval = gov.needsApproval(amount, 'order');
      const fulfillment = needsApproval ? 'pending_approval' : 'approved';
      const payment = 'unpaid';
      const salesService = require('../modules/sales/service');
      const status = salesService.deriveLegacyStatus(fulfillment, payment);
      const { todayVN, toSqlDateTime } = require('../common/db');
      // PHASE 6 (A11): ma KHONG dua vao dong ho (truoc day lap sau ~27,8 gio va
      // doan duoc theo thoi diem). lookup_code TACH RIENG khoi ma don.
      const { newBusinessCode, newLookupCode } = require('../common/codes');
      const code = newBusinessCode('DHW', 8);
      const lookupCode = newLookupCode();
      // PHASE 1C (C1): don web dung insertIdempotent — 20 request cung Idempotency-Key => 1 ban ghi.
      const insO = await c.insertIdempotent('orders',
        { code, customer_id: cust.id, employee_id: null, amount, status, fulfillment_status: fulfillment, payment_status: payment, pay_method: payMethod, delivery_type: deliveryType, order_date: todayVN(), created_by: null, idempotency_key: idemKey, idempotency_hash: idemHash, source: 'storefront', lookup_code: lookupCode,
          // Tach gia tri de doi soat (amount van la tong phai tra).
          subtotal_amount: subtotal, discount_amount: discount, ship_fee: shipFee,
          promo_code: promo.ok ? promo.code : null, promo_id: promo.ok ? promo.promo.id : null,
          shipping_method: ship.code || null,
          customer_account_id: customerAccountId, customer_note: note || null },
        'idempotency_key');
      if (insO.deduped) {
        const dup = insO.row || await c.get('SELECT * FROM orders WHERE idempotency_key=?', [idemKey]);
        return dedupeOrderResponse(c, dup, idemHash, owner);
      }
      const orderId = Number(insO.id);
      // Luot dung khuyen mai: ghi trong CUNG transaction voi don. UNIQUE(promotion_id, order_id)
      // chan ghi trung khi khach bam dat lai; used_count chi tang khi ghi duoc dong moi.
      if (promo.ok && promo.promo) {
        const rr = await c.run(
          `INSERT INTO promotion_redemptions(promotion_id,order_id,customer_id,account_id,code,discount_amount)
           VALUES(?,?,?,?,?,?) ON CONFLICT (promotion_id, order_id) DO NOTHING`,
          [promo.promo.id, orderId, cust.id, customerAccountId, promo.code, discount]
        );
        if (Number(rr?.changes || 0) === 1) {
          await c.run('UPDATE promotions SET used_count = used_count + 1 WHERE id=?', [promo.promo.id]);
        }
      }
      // [L1] Gan scope cho don + tung dong hang (cung transaction voi du lieu).
      const orderDept = await resolveResourceDept(c, 'orders', { ownerEmployeeId: null });
      await setBusinessScope(c, 'orders', orderId, orderDept);
      for (const ln of lines) {
        const ri = await c.run('INSERT INTO order_items(order_id,product_sku,qty,price,cost) VALUES(?,?,?,?,?)', [orderId, ln.sku, ln.qty, ln.price, ln.cost]);
        await setBusinessScope(c, 'order_items', insertedId(ri, 'order_items'), orderDept);
      }
      // PHASE 4 (A1): CHUA duyet => khong tru kho, khong tao van don, khong tao cong no.
      if (needsApproval) {
        const gov = require('../modules/governance/approvals');
        await gov.requestApproval(c, {
          ref_type: 'order', ref_id: orderId, requester: null,
          requester_username: 'storefront', note: `Don web ${code} cho duyet`,
        });
      } else {
        // Da duyet (khong can duyet) => release: tru kho + van don + cong no.
        // DUNG CHUNG releaseOrder voi ERP => combo chi explode o 1 noi.
        await salesService.releaseOrder(c, orderId, 'storefront', null);
      }
      // Ticket CSKH liên kết đơn (helpdesk sở hữu tickets)
      const hd = require('../modules/helpdesk/service');
      const tck = await hd.createTicket(c, { customer_id: cust.id, category: 'easy', subject: `Don web ${code}`, content: `KH ${name} ${phone} dat ${lines.map(l => l.sku + 'x' + l.qty).join(', ')} — ${note}`.slice(0, 500), priority: 'normal', actor: 'storefront' });
      // PHASE 1 (Gate 1): lien ket ticket-don loi => rollback thay vi nuot loi.
      await c.run('UPDATE tickets SET order_id=? WHERE id=?', [orderId, tck.id]);
      const { writeAudit } = require('../common/audit');
      await writeAudit(c, 'storefront', 'create', 'orders', orderId, null, { code, amount, subtotal, discount, ship_fee: shipFee, promo_code: promo.ok ? promo.code : null, shipping_method: ship.code || null, status, pay_method: payMethod, delivery_type: deliveryType, source: 'storefront' });
      // Lookup token phụ (30 ngày) — Phase 0.6: dinh dang timestamp thong nhat.
      const rawTok = lookupToken();
      const tokHash = crypto.createHash('sha256').update(rawTok).digest('hex');
      await c.run('INSERT INTO order_lookup_tokens(order_id,token_hash,expires_at) VALUES(?,?,?)', [orderId, tokHash, toSqlDateTime(new Date(Date.now() + 30 * 86400000))]);
      // OUTBOX (cung transaction): AI phai biet don vua tao ngay khi commit.
      // needsApproval => them order_approval_pending de playbook mo task cho nguoi duyet.
      const orderRow = await c.get('SELECT * FROM orders WHERE id=?', [orderId]);
      const orderEvents = require('../common/order-events');
      await orderEvents.emitOrderEvents(c, { ...orderRow, source: 'storefront' },
        needsApproval ? [orderEvents.EVENTS.CREATED, orderEvents.EVENTS.APPROVAL_PENDING] : [orderEvents.EVENTS.CREATED],
        { dept_code: orderDept, source: 'storefront' });
      // Ticket CSKH lien ket don cung phat su kien (kem order_id) de AI cham soc dung ngu canh.
      await orderEvents.emitOrderEvent(c, { ...orderRow, source: 'storefront' }, orderEvents.EVENTS.TICKET_CREATED,
        { ticket_id: tck.id, ticket_code: tck.code }, { dept_code: orderDept, source: 'storefront', suffix: String(tck.id) });
      return {
        id: orderId, code, amount, status, fulfillment_status: fulfillment, payment_status: payment,
        subtotal, discount, ship_fee: shipFee, promo_code: promo.ok ? promo.code : null,
        shipping: { code: ship.code, name: ship.name, fee: shipFee },
        awaiting_approval: needsApproval, pay_method: payMethod, delivery_type: deliveryType,
        vietqr: (payMethod === 'bank' && !needsApproval) ? vietQrFor(code, amount) : null,
        lookup_token: rawTok, ticket: tck.code, customer_id: cust.id,
      };
    });
    // REALTIME: event da commit => xu ly ngay (khong cho cron 5 phut).
    // setImmediate + withLeader + catch => khong lam cham/hong response dat don.
    require('../common/scheduler').kickAiRealtime('storefront_order');
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// POST /api/public/service-requests — đặt lịch/báo giá chi tiết (teabreak)
router.post('/service-requests', publicOrderLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    const serviceCode = reqStr(body, 'service_id', { max: 32 });
    const name = sanitize(reqStr(body, 'name', { max: 120 }));
    const phone = normalizePhoneVN(body.phone || '');
    if (!isPhoneVN(phone)) throw new AppError('VALIDATION', 'S\u1ed1 \u0111i\u1ec7n tho\u1ea1i ch\u01b0a \u0111\u00fang. V\u00ed d\u1ee5: 0901234567', 400);
    const email = body.email ? String(body.email).trim() : null;
    if (email && !isEmail(email)) throw new AppError('VALIDATION', 'Email khong hop le', 400);
    const slotTime = body.slot_time ? String(body.slot_time).slice(0, 32) : null;
    if (slotTime) {
      const t = new Date(slotTime.replace(' ', 'T'));
      if (isNaN(t.getTime()) || t.getTime() <= Date.now()) throw new AppError('VALIDATION', 'slot_time phai tuong lai', 400);
    }
    const partySize = body.party_size != null ? Number(body.party_size) : null;
    if (partySize != null && (!Number.isInteger(partySize) || partySize <= 0 || partySize > 1000)) throw new AppError('VALIDATION', 'party_size 1-1000', 400);
    const location = sanitize(body.location || '', 300);
    const taxCode = body.tax_code ? String(body.tax_code).trim() : null;
    if (taxCode && !/^\d{10}(-\d{3})?$/.test(taxCode)) throw new AppError('VALIDATION', 'MST 10 hoac 13 so', 400);
    const note = sanitize(body.note || '', 500);
    const out = await tx(async (c) => {
      // PG-DB-07: `services.id` la BIGINT. Bind 'DV-TEABREAK' (ma dich vu,
      // TEXT) vao cot `id` -> PG nem "invalid input syntax for type bigint".
      // => tra cuu an toan theo id (so) HOAC code (chuoi).
      const svc = await findByIdOrCode(c, 'services', serviceCode, {
        cols: 'id, code, name, type, price, unit, description, is_published',
      });
      if (!svc) throw new AppError('NOT_FOUND', 'Khong tim thay dich vu', 404);
      // Giu nguyen semantics cua cau lenh goc: COALESCE(is_published, TRUE) IS TRUE
      // (dich vu chua publish -> 404, nhu truoc).
      if (svc.is_published === false || svc.is_published === 0) {
        throw new AppError('NOT_FOUND', 'Khong tim thay dich vu', 404);
      }
      let cust = await c.get('SELECT * FROM customers WHERE phone=?', [phone]);
      if (!cust) {
        // PHASE 6 (A11): ma khach khong dua vao dong ho (truoc day lap sau ~16,7 phut).
  const code = require('../common/codes').newBusinessCode('KHW', 6);
        const r = await c.run('INSERT INTO customers(code,name,phone,email,type,contact_hash) VALUES(?,?,?,?,?,?)', [code, name, phone, email, 'retail', contactHash(phone, email)]);
        const id = insertedId(r, 'customers');
        // [L1] Gan scope cho KH moi (cung transaction).
        const cd = await resolveResourceDept(c, 'customers', {});
        await setBusinessScope(c, 'customers', id, cd);
        cust = await c.get('SELECT * FROM customers WHERE id=?', [id]);
      } else {
        // [L1] KH cu thieu scope (du lieu cu) => bo sung, khong ghi de.
        const had = await c.get('SELECT 1 AS x FROM resource_dept WHERE table_name=? AND record_id=?', ['customers', cust.id]);
        if (!had) {
          const cd = await resolveResourceDept(c, 'customers', { ownerEmployeeId: cust.owner_employee_id });
          await setBusinessScope(c, 'customers', cust.id, cd, cust.owner_employee_id);
        }
      }
      // PHASE 6 (A11): ma yeu cau dich vu khong dua vao dong ho.
      const reqCode = require('../common/codes').newBusinessCode('SRV', 8);
      const r = await c.run(
        'INSERT INTO service_requests(code,service_id,customer_id,name,phone,email,slot_time,party_size,location,tax_code,note,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        [reqCode, svc.id, cust.id, name, phone, email, slotTime, partySize, location || null, taxCode, note || null, 'new']
      );
      const id = insertedId(r, 'service_requests');
      // [L1] Gan scope cho yeu cau dich vu (cung transaction).
      const srDept = await resolveResourceDept(c, 'service_requests', { customerId: cust.id });
      await setBusinessScope(c, 'service_requests', id, srDept);
      const hd = require('../modules/helpdesk/service');
      const tck = await hd.createTicket(c, { customer_id: cust.id, category: 'policy_inquiry', subject: `Dat lich ${svc.code} ${reqCode}`, content: `${name} ${phone} slot ${slotTime || 'lien he'} x${partySize || '?'} @${location || '?'} MST:${taxCode || '-'} — ${note}`.slice(0, 500), priority: 'normal', actor: 'storefront' });
      const { writeAudit } = require('../common/audit');
      await writeAudit(c, 'storefront', 'create', 'service_requests', id, null, { code: reqCode, service: svc.code });
      return { id, code: reqCode, service: svc.code, ticket: tck.code };
    });
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;



