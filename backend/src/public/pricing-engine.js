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
  if (conn && !conn.all && conn.query) return { get: conn.get.bind(conn), all: conn.query.bind(conn) };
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
  if (!method) return { code: null, name: 'Chưa chọn phương thức giao', fee: null, free_over: null, eta_text: null, free_applied: false };
  const wantCode = String(method).trim();
  const m = await db.get('SELECT * FROM shipping_methods WHERE code=? AND is_active IS TRUE', [wantCode]);
  if (!m || wantCode.toLowerCase() === 'pickup') throw new AppError('SHIPPING_UNAVAILABLE', 'Phương thức giao này đã ngừng áp dụng. Vui lòng chọn lại.', 409, { fields: ['shipping_method'] });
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
  if (!['percent','amount'].includes(p.discount_type) || p.discount_value == null) return false; // banner thong tin, khong tinh tien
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
  } else if (promo.applies_to === 'category') {
    // category: khuyen mai ap dung cho MOI san pham thuoc danh muc cua san pham trong gio
    const rows = await db.all(`SELECT sku, category FROM products WHERE sku IN (${ph})`, skus);
    const wanted = await db.all(
      `SELECT DISTINCT p.category FROM promotion_products pp
         JOIN products p ON p.sku = pp.product_sku
        WHERE pp.promotion_id=?`,
      [promo.id]
    );
    const cats = new Set(wanted.map((r) => r.category).filter(Boolean));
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
  // PostgreSQL DATE is a calendar day. Avoid pg converting midnight to a UTC instant.
  const promo = await db.get('SELECT p.*, p.start_date::text AS start_date, p.end_date::text AS end_date FROM promotions p WHERE upper(code)=? ORDER BY id LIMIT 1', [c]);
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
  if (promo.per_customer_limit != null) {
    const account = accountId && await db.get('SELECT id FROM customer_accounts WHERE id=? AND (email_verified OR phone_verified)', [accountId]);
    if (!account) return { ok:false, code:c, discount:0, promo, reason:'Hãy đăng nhập và xác minh email hoặc số điện thoại để dùng mã này.' };
    const used = await db.get(
      `SELECT COUNT(*) AS n FROM promotion_redemptions
        WHERE promotion_id=? AND account_id=?`,
      [promo.id, accountId]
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
    if (!Number.isSafeInteger(base) || !Number.isSafeInteger(Number(promo.discount_value)))
      throw new AppError('INVALID_PRICE','Giá trị ưu đãi không hợp lệ.',409);
    discount = Number((BigInt(base) * BigInt(promo.discount_value)) / 100n);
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
    `SELECT code, title, description, start_date::text AS start_date, end_date::text AS end_date, discount_type, discount_value,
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
async function availability(conn, products, basket = false) {
  const db = dbOf(conn);
  const result = new Map();
  if (!products.length) return result;
  const parts = await db.all('SELECT parent_sku,child_sku,qty FROM product_combos WHERE parent_sku=ANY(?::text[])', [products.filter(p=>p.is_combo).map(p=>p.sku)]);
  const needs = new Map();
  const recipes = new Map();
  for (const p of products) {
    const recipe = new Map();
    for (const part of parts.filter(r=>r.parent_sku===p.sku)) {
      recipe.set(part.child_sku, (recipe.get(part.child_sku)||0) + Number(part.qty));
    }
    if (!recipe.size && p.is_combo) {
      if (basket) throw new AppError('OUT_OF_STOCK','Combo chưa có thành phần.',409);
      result.set(p.sku,0);
      continue;
    }
    if (!recipe.size) recipe.set(p.sku, 1);
    recipes.set(p.sku, recipe);
    for (const [sku,n] of recipe) needs.set(sku, (needs.get(sku)||0) + n * (basket ? p.qty : 1));
  }
  const sums = await db.all('SELECT product_sku, SUM(qty) AS qty FROM stock_moves WHERE product_sku=ANY(?::text[]) GROUP BY product_sku', [[...needs.keys()]]);
  const stock = new Map(sums.map(r=>[r.product_sku,Number(r.qty)]));
  for (const [sku,recipe] of recipes) {
    let units = Infinity;
    for (const [child,n] of recipe) {
      const count = stock.get(child) || 0;
      if (basket && (!(n>0) || count < needs.get(child))) throw new AppError('OUT_OF_STOCK','Không đủ hàng cho giỏ đã chọn.',409);
      units = Math.min(units, n>0 ? Math.floor(count/n) : 0);
    }
    result.set(sku, units);
  }
  return result;
}

async function quoteCart(conn, { lines = [], promoCode = null, shippingMethod = null, deliveryType = 'delivery', accountId = null, customerId = null } = {}) {
  const db = dbOf(conn);
  const { resolvePrices } = require('./price');
  if (!Array.isArray(lines) || !lines.length) throw new AppError('VALIDATION', 'Gio hang trong', 400);
  if (lines.length > 20) throw new AppError('VALIDATION', 'Gio hang qua nhieu san pham (toi da 20)', 400);
  const skus = lines.map(i=>i?.sku);
  if (lines.some(line => line?.modifiers != null && (!Array.isArray(line.modifiers) || line.modifiers.length))) {
    throw new AppError('VALIDATION','Sản phẩm chưa hỗ trợ tùy chọn bổ sung.',400);
  }
  if (new Set(skus).size !== skus.length || skus.some(s=>typeof s !== 'string' || !s.trim() || s.length>32 || s!==s.trim()))
    throw new AppError('VALIDATION','Mã sản phẩm trùng hoặc không hợp lệ.',400);
  const products = await db.all('SELECT sku,name,slug,price,cost,is_combo,category FROM products WHERE sku=ANY(?::text[]) AND COALESCE(is_published, TRUE) IS TRUE', [skus]);
  const prices = await resolvePrices(products, 'web', conn);
  const out = [];
  let subtotal = 0;
  for (const it of lines) {
    const sku = it.sku;
    const qty = it?.qty;
    if (!sku || !Number.isInteger(qty) || qty <= 0 || qty > 100) {
      throw new AppError('VALIDATION', 'So luong moi san pham phai tu 1 den 100', 400);
    }
    const p = products.find(row=>row.sku===sku);
    if (!p) throw new AppError('NOT_FOUND', 'San pham da ngung ban', 404);
    const pr = prices.get(sku);
    const lineTotal = pr.price * qty;
    if (!Number.isSafeInteger(pr.price) || pr.price < 0 || !Number.isSafeInteger(subtotal + lineTotal))
      throw new AppError('INVALID_PRICE','Giá không hợp lệ.',409);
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
  const available = await availability(conn, out, true);
  if (conn && promoCode) await db.get('SELECT id FROM promotions WHERE upper(code)=? ORDER BY id FOR UPDATE',[upperCode(promoCode)]);
  const promo = promoCode
    ? await evaluatePromotion(conn, { code: promoCode, lines: promoLines, subtotal, accountId, customerId })
    : { ok: false, code: null, discount: 0, reason: null, promo: null };
  const discount = Math.max(0, Number(promo.discount || 0));
  const ship = await resolveShipping(conn, { method: shippingMethod, subtotal, deliveryType });
  const total = Math.max(0, subtotal - discount) + Number(ship.fee || 0);
  if (![discount,ship.fee ?? 0,total].every(n=>Number.isSafeInteger(n)&&n>=0))
    throw new AppError('INVALID_PRICE','Giá không hợp lệ.',409);
  // An estimate without a shipping choice can still acquire a delivery fee.
  if (ship.code && total === 0)
    throw new AppError('ZERO_TOTAL', 'Chưa hỗ trợ đơn có tổng thanh toán 0 đồng. Hãy thay đổi giỏ hàng hoặc gỡ mã ưu đãi.', 409);
  const complete = Boolean(ship.code && (!promoCode || promo.ok));
  const quote_id = require('crypto').createHash('sha256').update(JSON.stringify([
    accountId, out.map(l=>[l.sku,l.qty,l.unit_price,available.get(l.sku)]), promo.code, promo.promo?.id, discount, deliveryType, ship.code, ship.fee, total
  ])).digest('hex');
  return {
    complete, quote_id,
    ...(conn ? { orderLines:promoLines.map(l=>({...l,cost:products.find(p=>p.sku===l.sku).cost})), redemption:promo } : {}),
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
  availability, listShippingMethods, resolveShipping, evaluatePromotion,
  listActivePromotions, quoteCart, isPromoActive, eligibleSubtotal, upperCode,
};
