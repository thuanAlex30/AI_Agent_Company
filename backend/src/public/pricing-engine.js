// public/pricing-engine.js — QUYET DINH GIA TRI DON HANG O SERVER.
//
// Nguyen tac: khach hang chi gui SKU + so luong + ma giam gia + phuong thuc giao.
// Gia don, giam gia, phi ship, tong tien deu do file nay tinh tu du lieu PostgreSQL.
// Khong co con so nao tu client duoc dung lam ket qua nghiep vu.
//
// Cong thuc: subtotal = SUM(gia server x so luong)
//            discount = theo promotion (percent/amount, tran max_discount)
//            ship_fee = theo shipping_methods (mien phi khi >= free_over)
//            total    = subtotal - discount + ship_fee   ==> orders.amount
'use strict';

const { AppError } = require('../common/errors');

function dbOf(conn) {
  return conn && typeof conn.get === 'function' ? conn : require('../common/db');
}

function upperCode(v) {
  return String(v || '').trim().toUpperCase().slice(0, 40);
}

/**
 * Phuong thuc giao hang tu DB (khong hardcode o frontend).
 * @returns {Promise<Array>} danh sach dang bat
 */
async function listShippingMethods(conn = null) {
  const db = dbOf(conn);
  return db.all(
    'SELECT code, name, fee, free_over, carrier, eta_text, sort_order FROM shipping_methods WHERE is_active IS TRUE ORDER BY sort_order, code'
  );
}

/**
 * Tinh phi giao hang theo phuong thuc da chon.
 * Phuong thuc khong ton tai/khong bat => loi ro rang (khong doan gia).
 */
async function resolveShipping(conn, { method = null, subtotal = 0, deliveryType = 'delivery' } = {}) {
  const db = dbOf(conn);
  // Nhan tai cua hang: LUON 0 phi, ke ca khi client gui kem shipping_method
  // 'standard'/'express' (chon nhan tai cua hang thi khong co van chuyen).
  if (deliveryType === 'pickup') {
    const pickup = await db.get("SELECT * FROM shipping_methods WHERE code='pickup' AND is_active IS TRUE");
    return {
      code: pickup ? pickup.code : 'pickup',
      name: pickup ? pickup.name : 'Nhan tai cua hang',
      fee: 0, free_over: null, eta_text: pickup ? pickup.eta_text : null, free_applied: false,
    };
  }
  // Khach chua chon phuong thuc: KHONG tu cong phi (tuong thich nguoc voi client
  // cu va khong duoc tu quyet dinh them tien khach chua dong y). UI moi luon
  // gui shipping_method nen luong moi van co phi that.
  if (!method) return { code: null, name: 'Chua chon phuong thuc giao', fee: 0, free_over: null, eta_text: null, free_applied: false };
  const wantCode = String(method).trim();
  const m = await db.get('SELECT * FROM shipping_methods WHERE code=? AND is_active IS TRUE', [wantCode]);
  if (!m) throw new AppError('VALIDATION', 'Phuong thuc giao hang khong hop le', 400, { fields: ['shipping_method'] });
  const sub = Math.max(0, Number(subtotal) || 0);
  const freeOver = m.free_over == null ? null : Number(m.free_over);
  const fee = freeOver != null && sub >= freeOver ? 0 : Number(m.fee || 0);
  return {
    code: m.code, name: m.name, fee, free_over: freeOver,
    eta_text: m.eta_text || null, carrier: m.carrier || null,
    free_applied: fee === 0 && Number(m.fee || 0) > 0,
  };
}

/** Khuyen mai con hieu luc (theo ngay kinh doanh VN). */
function isPromoActive(p, today) {
  if (p.is_active === false || p.is_active === 0) return false;
  if (!p.discount_type || p.discount_value == null) return false; // banner thong tin, khong tinh tien
  const d = String(today || '');
  if (p.start_date && String(p.start_date).slice(0, 10) > d) return false;
  if (p.end_date && String(p.end_date).slice(0, 10) < d) return false;
  return true;
}

/**
 * Kiem tra pham vi san pham cua khuyen mai.
 * applies_to='all' => moi san pham; 'product' => promotion_products; 'category' => category cua san pham.
 * @returns phan subtotal duoc ap dung
 */
async function eligibleSubtotal(conn, promo, lines) {
  if (!lines || !lines.length) return 0;
  const db = dbOf(conn);
  if (String(promo.applies_to || 'all') === 'all') {
    return lines.reduce((s, l) => s + Number(l.price) * Number(l.qty), 0);
  }
  const skus = lines.map((l) => l.sku);
  const ph = skus.map(() => '?').join(',');
  let allow = new Set();
  if (String(promo.applies_to) === 'product') {
    const rows = await db.all(
      `SELECT product_sku FROM promotion_products WHERE promotion_id=? AND product_sku IN (${ph})`,
      [promo.id, ...skus]
    );
    allow = new Set(rows.map((r) => r.product_sku));
  } else {
    // category: khuyen mai ap dung cho MOI san pham thuoc danh muc cua san pham trong gio
    const rows = await db.all(`SELECT sku, category FROM products WHERE sku IN (${ph})`, skus);
    const wanted = await db.all(
      `SELECT DISTINCT p.category FROM promotion_products pp
         JOIN products p ON p.sku = pp.product_sku
        WHERE pp.promotion_id=?`,
      [promo.id]
    );
    const cats = new Set(wanted.map((r) => r.category));
    for (const r of rows) if (cats.has(r.category)) allow.add(r.sku);
  }
  return lines.filter((l) => allow.has(l.sku)).reduce((s, l) => s + Number(l.price) * Number(l.qty), 0);
}

/**
 * Tinh giam gia cho 1 ma khuyen mai. KHONG nem loi khi ma sai — tra `ok:false`
 * + ly do than thien de trang khuyen mai/goi y van hien thi duoc, con checkout
 * thi chu dong nem 400 theo `ok`.
 *
 * @param conn
 * @param opts { code, lines:[{sku,price,qty}], subtotal, accountId, customerId }
 * @returns { ok, promo, discount, reason, code }
 */
async function evaluatePromotion(conn, { code, lines = [], subtotal = 0, accountId = null, customerId = null } = {}) {
  const db = dbOf(conn);
  const c = upperCode(code);
  if (!c) return { ok: false, code: null, discount: 0, reason: 'Chua nhap ma giam gia', promo: null };
  const promo = await db.get('SELECT * FROM promotions WHERE upper(code)=?', [c]);
  const { businessDayVN } = require('../common/db');
  if (!promo || !isPromoActive(promo, businessDayVN())) {
    return { ok: false, code: c, discount: 0, reason: 'Ma giam gia khong ton tai hoac da het han', promo: null };
  }
  const sub = Math.max(0, Number(subtotal) || 0);
  const minOrder = Number(promo.min_order_amount || 0);
  if (minOrder > 0 && sub < minOrder) {
    return { ok: false, code: c, discount: 0, promo, reason: `Don toi thieu ${minOrder} d de dung ma nay` };
  }
  if (promo.usage_limit != null && Number(promo.used_count || 0) >= Number(promo.usage_limit)) {
    return { ok: false, code: c, discount: 0, promo, reason: 'Ma giam gia da het luot su dung' };
  }
  // Gioi han theo tung khach: dem luot dung THAT trong promotion_redemptions.
  if (promo.per_customer_limit != null && (accountId != null || customerId != null)) {
    const used = await db.get(
      `SELECT COUNT(*) AS n FROM promotion_redemptions
        WHERE promotion_id=? AND ((? IS NOT NULL AND account_id=?) OR (? IS NOT NULL AND customer_id=?))`,
      [promo.id, accountId, accountId, customerId, customerId]
    );
    if (Number(used?.n || 0) >= Number(promo.per_customer_limit)) {
      return { ok: false, code: c, discount: 0, promo, reason: 'Ban da dung het luot cua ma nay' };
    }
  }
  const base = await eligibleSubtotal(conn, promo, lines);
  if (base <= 0) {
    return { ok: false, code: c, discount: 0, promo, reason: 'Ma nay khong ap dung cho san pham trong gio' };
  }
  let discount = 0;
  if (String(promo.discount_type) === 'percent') {
    discount = Math.floor((base * Number(promo.discount_value)) / 100);
  } else {
    discount = Number(promo.discount_value);
  }
  if (promo.max_discount != null) discount = Math.min(discount, Number(promo.max_discount));
  // Khong bao gio giam qua gia tri hang duoc ap dung / don hang.
  discount = Math.max(0, Math.min(discount, base, sub));
  return { ok: discount > 0, code: c, promo, discount, reason: discount > 0 ? null : 'Ma khong giam duoc dong nao' };
}

/** Danh sach khuyen mai CO THE tinh tien dang chay (hien thi cho khach). */
async function listActivePromotions(conn = null, limit = 20) {
  const db = dbOf(conn);
  const { businessDayVN } = require('../common/db');
  const today = businessDayVN();
  const rows = await db.all(
    `SELECT code, title, description, start_date, end_date, discount_type, discount_value,
            min_order_amount, max_discount, usage_limit, used_count
       FROM promotions
      WHERE COALESCE(is_active, TRUE) IS TRUE
        AND discount_type IS NOT NULL AND discount_value IS NOT NULL
        AND (start_date IS NULL OR start_date <= ?)
        AND (end_date IS NULL OR end_date >= ?)
      ORDER BY id DESC LIMIT ${Math.max(1, Math.min(50, Number(limit) || 20))}`,
    [today, today]
  );
  return rows;
}

/**
 * Bao gia (quote) cho gio hang: nguon su that DUY NHAT cho gia hien thi o
 * trang gio/checkout. Khong tao don, khong tru kho.
 */
async function quoteCart(conn, { lines = [], promoCode = null, shippingMethod = null, deliveryType = 'delivery', accountId = null, customerId = null } = {}) {
  const db = dbOf(conn);
  const { resolvePrice } = require('./price');
  if (!Array.isArray(lines) || !lines.length) throw new AppError('VALIDATION', 'Gio hang trong', 400);
  if (lines.length > 20) throw new AppError('VALIDATION', 'Gio hang qua nhieu san pham (toi da 20)', 400);
  const out = [];
  let subtotal = 0;
  for (const it of lines) {
    const sku = String((it && it.sku) || '').slice(0, 32);
    const qty = Number(it && it.qty);
    if (!sku || !Number.isInteger(qty) || qty <= 0 || qty > 100) {
      throw new AppError('VALIDATION', 'So luong moi san pham phai tu 1 den 100', 400);
    }
    const p = await db.get('SELECT * FROM products WHERE sku=? AND COALESCE(is_published, TRUE) IS TRUE', [sku]);
    if (!p) throw new AppError('NOT_FOUND', 'San pham da ngung ban', 404);
    const pr = await resolvePrice(sku, p.price, 'web', conn);
    const lineTotal = Number(pr.price) * qty;
    subtotal += lineTotal;
    out.push({
      sku, name: p.name, slug: p.slug || sku, qty, unit_price: Number(pr.price),
      line_total: lineTotal, is_combo: !!p.is_combo, category: p.category || null,
    });
  }
  // DONG GIA quy uoc: {sku, price, qty}. `out` hien thi cho khach dung
  // `unit_price`/`line_total`, nen phai chuan hoa truoc khi dua vao bo tinh
  // khuyen mai (neu khong `price` = undefined => giam gia = 0 am tham).
  const promoLines = out.map((l) => ({ sku: l.sku, qty: l.qty, price: l.unit_price }));
  const promo = promoCode
    ? await evaluatePromotion(conn, { code: promoCode, lines: promoLines, subtotal, accountId, customerId })
    : { ok: false, code: null, discount: 0, reason: null, promo: null };
  const discount = Math.max(0, Number(promo.discount || 0));
  const ship = await resolveShipping(conn, { method: shippingMethod, subtotal, deliveryType });
  const total = Math.max(0, subtotal - discount) + Number(ship.fee || 0);
  return {
    items: out,
    subtotal,
    discount,
    promo: {
      code: promo.code, applied: !!promo.ok, reason: promo.reason || null,
      title: promo.promo ? promo.promo.title : null,
    },
    shipping: ship,
    total,
  };
}

module.exports = {
  listShippingMethods, resolveShipping, evaluatePromotion,
  listActivePromotions, quoteCart, isPromoActive, eligibleSubtotal, upperCode,
};
