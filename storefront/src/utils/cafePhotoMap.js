import { cleanImageUrl } from './media.js';

function norm(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const GROUP_RULES = [
  { group: 'combo', re: /combo|set|goi|packet|sang|trua|team|tiet kiem/ },
  { group: 'banhMi', re: /banh mi|sandwich|banh man|thit|cha|trung op/ },
  { group: 'pastry', re: /banh|croissant|cake|tart|cookie|muffin|donut|pain|kem|mieng/ },
  { group: 'fruitDrink', re: /trai cay|fruit|sinh to|smoothie|lemonade|cam|chanh|dao|xoai|dau|tac|thom|cola|soda/ },
  { group: 'tea', re: /tra|tea|matcha|sen|vai|oolong|thao moc/ },
  { group: 'icedCoffee', re: /da|cold|ice|frappe|cold brew/ },
  { group: 'hotCoffee', re: /ca phe|coffee|espresso|latte|cappuccino|americano|mocha|caramel|nong/ },
];

export function cafeGroup(p) {
  if (!p) return 'hotCoffee';
  if (p.is_combo) return 'combo';
  const cat = norm(p.category);
  if (cat === 'combo') return 'combo';
  if (cat === 'banh') return /mi|sandwich|man/.test(norm(p.name)) ? 'banhMi' : 'pastry';
  if (cat === 'tra') return 'tea';
  if (cat === 'cafe') return /da|cold|ice|frappe/.test(norm(p.name)) ? 'icedCoffee' : 'hotCoffee';
  const text = norm(`${p.name || ''} ${p.sku || ''} ${p.description || ''}`);
  for (const r of GROUP_RULES) if (r.re.test(text)) return r.group;
  return 'hotCoffee';
}

function collect(e, out) {
  if (!e) return;
  if (typeof e === 'string') {
    const s = e.trim();
    if (s.startsWith('[') || s.startsWith('{')) {
      try { collect(JSON.parse(s), out); } catch { /* JSON hỏng -> bỏ qua */ }
      return;
    }
    const u = cleanImageUrl(s);
    if (u) out.push(u);
    return;
  }
  if (Array.isArray(e)) { e.forEach((x) => collect(x, out)); return; }
  if (typeof e === 'object') {
    const u = cleanImageUrl(e.url || e.src || e.path || e.image || e.href || '');
    if (u) out.push(u);
  }
}

function dbImageUrls(p) {
  if (!p) return [];
  const raw = p.images !== undefined && p.images !== null ? p.images : p.images_json;
  const found = [];
  collect(raw, found);
  const seen = new Set();
  const out = [];
  for (const u of found) {
    if (seen.has(u)) continue;
    // /img/*: seed legacy trỏ tới file không tồn tại/không được phục vụ.
    if (/^\/img\//.test(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

export function productImageSource(p, url) {
  return p && url && dbImageUrls(p).includes(url) ? 'db' : '';
}

export function resolveProductImages(p, max = 4) {
  return max > 0 ? dbImageUrls(p).slice(0, max) : [];
}
