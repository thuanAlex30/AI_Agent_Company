// public/price.js — gia theo kenh + khung gio (quyet dinh P0: gia doi theo gio/kenh)
// Quy tac: loc theo channel (all hoac channel hien tai) + khung gio HH:MM, lay priority cao nhat.
// Khong tin gia client — moi checkout phai goi resolvePrice o server.
const { all } = require('../common/db');

function toMinutes(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
function nowMinutesVN(date = new Date()) {
  const { nowMinutesVN: m } = require('../common/time');
  return m(date);
}

async function priceRows(sku, conn = null) {
  const c = conn && typeof conn.all === 'function' ? conn : (conn && typeof conn.query === 'function' ? conn : null);
  // PHASE 1C (C2): nhan conn cua tx — khong goi module-level `all` trong tx (tranh lay connection khac tren PG).
  if (c) {
    if (typeof c.all === 'function') return c.all('SELECT * FROM product_prices WHERE sku=? ORDER BY priority DESC, id DESC', [sku]);
    return c.query('SELECT * FROM product_prices WHERE sku=? ORDER BY priority DESC, id DESC', [sku]);
  }
  return all('SELECT * FROM product_prices WHERE sku=? ORDER BY priority DESC, id DESC', [sku]);
}

function pickPrice(basePrice, rows, channel = 'web', nowMin = null) {
  const nm = nowMin == null ? nowMinutesVN() : nowMin;
  for (const r of rows || []) {
    if (r.channel !== 'all' && r.channel !== channel) continue;
    const s = r.start_time ? toMinutes(r.start_time) : null;
    const e = r.end_time ? toMinutes(r.end_time) : null;
    if (s != null && e != null) {
      // khung gio qua dem (vd 22:00-02:00)
      const inside = s <= e ? (nm >= s && nm <= e) : (nm >= s || nm <= e);
      if (!inside) continue;
    } else if ((s != null && nm < s) || (e != null && nm > e)) continue;
    return { price: Number(r.price), rule_id: r.id, channel: r.channel };
  }
  return { price: Number(basePrice), rule_id: null, channel: 'base' };
}

async function resolvePrice(sku, basePrice, channel = 'web', conn = null) {
  const rows = await priceRows(sku, conn);
  return pickPrice(basePrice, rows, channel);
}

async function resolvePrices(products, channel = 'web', conn = null) {
  if (!products.length) return new Map();
  const sql = 'SELECT * FROM product_prices WHERE sku = ANY(?::text[]) ORDER BY priority DESC, id DESC';
  const params = [products.map(p => p.sku)];
  const rules = conn ? await conn.query(sql, params) : await all(sql, params);
  const groups = new Map();
  for (const r of rules) {
    if (!groups.has(r.sku)) groups.set(r.sku, []);
    groups.get(r.sku).push(r);
  }
  const now = nowMinutesVN();
  return new Map(products.map(p => [p.sku, pickPrice(p.price, groups.get(p.sku), channel, now)]));
}

module.exports = { resolvePrices, resolvePrice, pickPrice, toMinutes, nowMinutesVN };
