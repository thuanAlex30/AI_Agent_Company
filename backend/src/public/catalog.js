const express = require('express');
const { ok, fail, AppError } = require('../common/errors');
const { all, get, norm, findByIdOrCode } = require('../common/db');
const { publicLimiter } = require('./limiters');
const { resolvePrice, resolvePrices } = require('./price');

const router = express.Router();
// SEC-03/PAY-01 FIX v7: limiter GAN THEO ROUTE (khong router.use) — tranh dem lan route khac cung mount /api/public
const __lim = publicLimiter;

function pubProduct(row, stock, priceInfo) {
  return {
    sku: row.sku, slug: row.slug || row.sku, name: row.name,
    price: priceInfo.price, price_rule: priceInfo.rule_id,
    unit: row.unit, badge: row.badge || null,
    category: row.category || 'cafe', is_combo: !!row.is_combo,
    description: row.description || null,
    images: (() => { try { return JSON.parse(row.images_json || '[]'); } catch { return []; } })(),
    max_quantity: Math.max(0,Math.min(100,Math.floor(stock))),
    stock: stock > 0 ? 'in_stock' : 'out_of_stock',
    sort_order: row.sort_order || 0,
  };
}

const { availability } = require('./pricing-engine');

// Share only identical pending public reads, after rate limiting.
// Pricing at checkout still runs independently inside its transaction.
const pendingLists = new Map();

// GET /api/public/products?page&limit&search&category&sort
router.get('/products', __lim, async (req, res) => {
  try {
    const key = req.originalUrl;
    let pending = pendingLists.get(key);
    if (!pending) {
      pending = listProducts(req.query);
      if (pendingLists.size < 64) {
        pending = pending.finally(() => pendingLists.delete(key));
        pendingLists.set(key, pending);
      }
    }
    const data = await pending;
    res.set('Cache-Control', 'public, max-age=10');
    return ok(res, data);
  } catch (e) { return fail(res, e); }
});

async function listProducts(queryParams) {
  const requested = Number(queryParams.page);
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(queryParams.limit)) || 20));
  const category = String(queryParams.category || '').trim();
  const sort = String(queryParams.sort || 'sort').trim();
  const search = norm(String(queryParams.search || '').slice(0,150));
  const channel = 'web';
  const band = /^(\d{1,10})-(\d{0,10})$/.exec(String(queryParams.price || ''));
  const priceSort = sort === 'price_asc' || sort === 'price_desc';
  const params = [];
  let where = 'COALESCE(is_published, TRUE) IS TRUE';
  if (queryParams.sku != null) {
    const skus = [].concat(queryParams.sku);
    if (skus.length > 20 || skus.some(v=>typeof v !== 'string' || v.length>32 || !v.trim()))
      throw new AppError('VALIDATION','Danh sách mã sản phẩm không hợp lệ.',400);
    where += ' AND sku=ANY(?::text[])';
    params.push(skus);
  }
  if (category) {
    where += " AND (COALESCE(NULLIF(category,''),'cafe')=? OR (?='combo' AND is_combo))";
    params.push(category,category);
  }
  for (const word of search.split(' ').filter(Boolean)) {
    where += " AND regexp_replace(translate(normalize(lower(concat_ws(' ',name,sku,slug,description)),NFD),'đ','d'),'[\u0300-\u036f]','','g') LIKE ?";
    params.push('%'+word+'%');
  }
  let prices;
  const offset = Math.min(Number.MAX_SAFE_INTEGER,(page-1)*limit);
  const byPrice = band || priceSort;
  const order = sort === 'new' ? 'sort_order DESC,name DESC,sku DESC' : 'sort_order,name,sku';
  const fields = byPrice ? '*' : '*, COUNT(*) OVER () AS matched_count';
  const query = 'SELECT '+fields+' FROM products WHERE '+where+' ORDER BY '+order;
  let rows = byPrice ? await all(query,params) : await all(query+' LIMIT ? OFFSET ?',[...params,limit,offset]);
  if (byPrice) {
    prices = await resolvePrices(rows, channel);
    const price = row => Number(prices.get(row.sku).price);
    if (band) rows = rows.filter(row => price(row) >= Number(band[1]) && (!band[2] || price(row) < Number(band[2])));
    if (priceSort) rows.sort((a,b) => (price(a) - price(b)) * (sort === 'price_asc' ? 1 : -1));
  }
  let total = rows.length;
  if (!byPrice && rows.length) total = Number(rows[0].matched_count);
  else if (!byPrice && offset) total = Number((await get('SELECT COUNT(*) AS n FROM products WHERE '+where,params)).n);
  const visible = byPrice ? rows.slice(offset,offset+limit) : rows;
  const [resolved, stock] = await Promise.all([prices || resolvePrices(visible, channel), availability(null, visible)]);
  const items = visible.map(r => pubProduct(r, stock.get(r.sku), resolved.get(r.sku)));
  return { items, meta: { page, limit, total } };
}

router.get('/products/:slug', __lim, async (req, res) => {
  try {
    const slug = String(req.params.slug || '').slice(0, 64);
    const channel = 'web';
    const row = await get(
      'SELECT * FROM products WHERE (slug=? OR sku=?) AND COALESCE(is_published, TRUE) IS TRUE',
      [slug, slug]
    );
    if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay san pham', 404);
    const st = (await availability(null, [row])).get(row.sku);
    const pr = await resolvePrice(row.sku, row.price, channel);
    const out = pubProduct(row, st, pr);
    if (row.is_combo) {
      const parts = await all(
        'SELECT pc.*, p.name FROM product_combos pc LEFT JOIN products p ON p.sku=pc.child_sku AND COALESCE(p.is_published, TRUE) IS TRUE WHERE pc.parent_sku=?',
        [row.sku]
      );
      out.combo_items = parts;
    }
    res.set('Cache-Control', 'public, max-age=10');
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.get('/services', __lim, async (req, res) => {
  try {
    const rows = await all('SELECT id, code, name, type, price, unit, description, sort_order FROM services WHERE COALESCE(is_published, TRUE) IS TRUE ORDER BY sort_order, id');
    res.set('Cache-Control', 'public, max-age=10');
    return ok(res, { items: rows });
  } catch (e) { return fail(res, e); }
});

router.get('/services/:id', __lim, async (req, res) => {
  try {
    const id = req.params.id;
    // PG-DB-07: `services.id` la BIGINT. Bind chuoi (ma 'DV-TEABREAK') vao
    // cot `id` -> PG nem "invalid input syntax for type bigint" => 500.
    // => tra cuu an toan theo id (so) HOAC code (chuoi).
    const row = await findByIdOrCode(require('../common/db'), 'services', id, {
      cols: 'id, code, name, type, price, unit, description, is_published',
    });
    if (!row) throw new AppError('NOT_FOUND', 'Khong tim thay dich vu', 404);
    if (row.is_published === false || row.is_published === 0) {
      throw new AppError('NOT_FOUND', 'Khong tim thay dich vu', 404);
    }
    res.set('Cache-Control', 'public, max-age=10');
    return ok(res, row);
  } catch (e) { return fail(res, e); }
});

router.get('/banners', __lim, async (req, res) => {
  try {
    const rows = await all('SELECT slug, title, image_url, link, sort_order FROM banners WHERE COALESCE(is_active, TRUE) IS TRUE ORDER BY sort_order, id');
    res.set('Cache-Control', 'public, max-age=10');
    return ok(res, { items: rows });
  } catch (e) { return fail(res, e); }
});

router.get('/promotions', __lim, async (req, res) => {
  try {
    const { businessDayVN } = require('../common/db');
    const today = businessDayVN();
    const rows = await all('SELECT code, title, description, start_date, end_date FROM promotions WHERE COALESCE(is_active, TRUE) IS TRUE AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?) ORDER BY id DESC', [today, today]);
    res.set('Cache-Control', 'public, max-age=10');
    return ok(res, { items: rows });
  } catch (e) { return fail(res, e); }
});

module.exports = router;
