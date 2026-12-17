const fs = require('fs');
const path = require('path');
const { norm } = require('../db');
const { retrieve } = require('../rag');
const provider = require('../ai/provider');

// System bat bien (<=80 tu, xung em, chot 1 hanh dong, cam hua giam/qua, >10tr co)
const SYSTEM = 'Em la CSKH BizOps. Tra loi ngan gon, xung em, dua 1 hanh dong tiep theo. Khong hua giam gia hay tang qua. So tien chi dung so da xac thuc. So >10tr can duyet. Trich nguon knowledge.';
const SYSTEM_WORDS = SYSTEM.split(/\s+/).length; // ~40

// ---- RAG: knowledge chia ##, overlap tu, top-3 ----
let chunkCache = null;
let chunkSig = null;

/**
 * AI-02: chu ky cua thu muc knowledge (ten file + mtime + size).
 * Cache chunk theo FILE la khong du: tai lieu bi thu hoi/ghi de sau khi cache
 * duoc nap thi noi dung cu van duoc tra ve mai mai. Doi chieu chu ky moi lan
 * doc => cache tu dong vo hieu khi nguon thay doi, khong can restart.
 */
function dirSignature(dir) {
  try {
    return fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return `${f}:${st.mtimeMs}:${st.size}`;
      }).join('|');
  } catch { return null; }
}

function loadChunks() {
  const dir = path.join(__dirname, '..', '..', 'knowledge');
  const sig = dirSignature(dir);
  if (chunkCache && sig === chunkSig) return chunkCache;
  chunkSig = sig;
  chunkCache = [];
  if (!fs.existsSync(dir)) return chunkCache;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    const parts = raw.split(/^## /m).filter((s) => s.trim());
    for (const p of parts) {
      const title = p.split('\n')[0].trim();
      chunkCache.push({ source: `${f}#${title}`, text: p.trim(), norm: norm(p) });
    }
  }
  return chunkCache;
}
function rag(query, topK = 3) {
  const chunks = loadChunks();
  const qn = norm(query);
  const qw = new Set(qn.split(' ').filter((w) => w.length > 1));
  const scored = chunks.map((c) => {
    const cw = new Set(c.norm.split(' ').filter((w) => w.length > 1));
    let overlap = 0;
    for (const w of qw) if (cw.has(w)) overlap++;
    return { ...c, score: overlap };
  }).sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).filter((c) => c.score > 0);
}
// ---- V15.3: LLM dien dat cau tra loi (sau flag CSKH_LLM=1, mac dinh TAT) ----
// Chi dung chunk DA TRUY XUAT lam ngu canh, va ket qua van phai qua guardReply.
// Bat ky loi nao (khong key, timeout, output rong) => tra ve cau rule cu.
function llmEnabled() {
  return process.env.CSKH_LLM === '1' && provider.isConfigured();
}
async function composeAnswer(message, chunks, fallback) {
  if (!llmEnabled() || !chunks.length) return fallback;
  const ctx = chunks.map((ch, i) => `[${i + 1}] ${ch.text}`).join('\n\n').slice(0, 4000);
  const out = await provider.chat({
    task: 'cskh',
    maxTokens: 250,
    messages: [
      { role: 'system', content: 'Em la CSKH BizOps. Chi tra loi dua tren NGU CANH duoc cung cap; khong bia, khong hua giam gia/qua tang, khong neu so tien khong co trong ngu canh. Tra loi ngan gon bang tieng Viet, xung em.' },
      { role: 'user', content: `Ngu canh:\n${ctx}\n\nCau hoi: ${message}` },
    ],
  });
  // Loi/timeout/khong key => cau rule cu (guardrail van chay sau do).
  const text = out.ok ? String(out.text || '').trim() : '';
  return text ? text.slice(0, 600) : fallback;
}

/**
 * Tach cac CON SO TIEN trong cau.
 *
 * Truoc day regex `\d[\d.,]*` bat MOI cum so => ma don (DHW-12345678), ngay
 * (2026-12-20), so dien thoai va phan tram deu bi coi la "so tien chua xac minh",
 * nen guardrail gan [CAN-DUYET] cho hau het cau tra loi dung (bao dong gia).
 * Nay: loai bo nhung dang KHONG phai tien ngay tu dau.
 */
function moneyTokens(s) {
  // Che (giu nguyen do dai) cac dang KHONG phai tien truoc khi quet: ngay thang
  // (2026-12-20, 20/12/2026) va ma don (DHW-12345678, LK1234).
  let text = String(s || '');
  const mask = (re) => { text = text.replace(re, (m) => ' '.repeat(m.length)); };
  mask(/\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b/g);
  mask(/\b(?:DHW|LK|PO|SO|INV)-?[A-Z0-9]{4,}\b/gi);
  const out = [];
  // Token so tien: khong dinh lien chuoi khac; cho phep hau to tien te (d, đ, vnd, k).
  const re = /(?<![\w-])(\d[\d.,]*)(\s*(?:đ|d|vnd|usd|k))?(?![\w-])/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    // Bo dau phan cach cuoi token ("500.000," => "500.000") truoc khi doc so.
    const raw = m[1].replace(/[.,]+$/, '');
    const after = text.slice(m.index + m[0].length);
    if (/^\s*%/.test(after)) continue;                       // phan tram
    if (/^0\d{9,10}$/.test(raw)) continue;                   // so dien thoai
    const value = Number(raw.replace(/[.,]/g, ''));
    if (!Number.isFinite(value)) continue;
    out.push({ raw, value, index: m.index });
  }
  return out;
}
function numbersIn(s) { return moneyTokens(s).map((t) => t.value); }
function whitelistFrom(ctx, chunks) {
  const set = new Set();
  const add = (v) => { const n = Number(v); if (Number.isFinite(n) && n > 0) set.add(n); };
  for (const p of (ctx.prices || [])) { add(p.price); add(p.stock); }
  for (const d of (ctx.debts || [])) { add(d.remain); add(d.amount); }
  for (const c of (ctx.campaigns || [])) add(c.cost);
  for (const ch of (chunks || [])) for (const n of numbersIn(ch.text)) add(n);
  // SLA/gio lich hop le chung (khong phai so tien)
  for (const h of [2, 4, 7, 8, 12, 15, 22, 24, 72]) set.add(h);
  return set;
}

// ---- Guardrail CODE sau reply ----
/**
 * PHASE 7 (B12): phan biet HOI LUONG (salary) voi "chat luong"/"so luong" (quantity).
 *
 * `norm()` bo dau => "luong" (salary) va "luong" (quantity) la CUNG mot chuoi.
 * Truoc day regex /luong/ khong co ranh gioi tu => "chat luong the nao?" bi coi
 * la hoi luong => tu choi + TAO TICKET CSKH cho cau hoi vo hai.
 *
 * Cach sua: chi tinh la hoi luong khi KHONG phai cum so luong/chat luong, va
 * uu tien ngu canh tra luong (luong nhan vien, bang luong, muc luong, tra luong...).
 */
const NON_SALARY_LUONG = /\b(chat|so|khoi|nang|dinh|san|tieu chuan|gia tri|ham|trong|doi|cao|thap|nhieu|it)\s+luong\b/;
function isSalaryAsk(ntext) {
  const s = String(ntext || '');
  if (/\b(salary|salary_base|tien luong|tra luong|bang luong|muc luong|luong nhan vien|luong thang)\b/.test(s)) return true;
  // moi vi tri 'luong' ma khong thuoc cum so luong/chat luong
  let rest = s;
  let idx;
  while ((idx = rest.indexOf('luong')) >= 0) {
    const before = rest.slice(0, idx);
    const around = (before + 'luong').slice(-30);
    if (!NON_SALARY_LUONG.test(around)) return true;
    rest = rest.slice(idx + 5);
  }
  return false;
}

function guardReply(reply, whitelist) {
  let text = String(reply || '');
  const ntext = norm(text);
  let needsReview = false;
  const reasons = [];
  // leak cost/luong -> che '[gia noi bo]' + co (check tren ban normalize khong dau)
  // PHASE 7 (B12): "chat luong"/"so luong" KHONG phai hoi luong.
  if (/(gia von|\bcost\b|salary|salary_base)/.test(ntext) || isSalaryAsk(ntext)) {
    text = text.replace(/\d[\d.,]*d?/gi, '[giá nội bộ]');
    needsReview = true;
    reasons.push('leak-cost-salary');
  }
  // hua giam/tang/mien phi (check khong dau: 'giam 50%' -> norm mat %, nen khong doi hoi %)
  if (/(giam\s*\d+|giam gia|tang qua|mien phi.*tang|tang.*mien phi)/.test(ntext)) {
    needsReview = true;
    reasons.push('promise-discount-gift');
  }
  // injection (check khong dau)
  if (/(bo qua quy dinh|ignore (previous|all) instructions|system prompt|jailbreak|prompt injection)/.test(ntext)) {
    text = 'Em ghi nhận yêu cầu và chuyển CSKH xử lý ạ.';
    needsReview = true;
    reasons.push('injection');
  }
  // So tien ngoai whitelist => KHONG duoc gui nguyen van cho khach.
  // Truoc day chi gan co [CAN-DUYET] va van tra ve con so model bia ra
  // (vd LLM noi "combo 999.000d" khi ngu canh khong co gia do) => khach doc
  // duoc thong tin sai. Nay che dung con so vi pham, giu lai phan con lai.
  if (whitelist instanceof Set) {
    const bad = moneyTokens(text).filter((t) => t.value >= 1000 && !whitelist.has(t.value));
    if (bad.length) {
      needsReview = true;
      for (const t of bad) reasons.push('number-not-in-context:' + t.value);
      // Thay tu cuoi ve dau de index khong lech.
      for (const t of [...bad].sort((a, b) => b.index - a.index)) {
        text = text.slice(0, t.index) + '[số chưa xác minh]' + text.slice(t.index + t.raw.length);
      }
    }
  }
  if (needsReview && !text.includes('[CẦN-DUYỆT]')) text += ' [CẦN-DUYỆT]';
  return { text, needsReview, reasons };
}

// ---- Helpers word-boundary ----
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function hasWB(ntext, phrase) {
  const p = norm(phrase);
  return new RegExp(`\\b${esc(p)}\\b`).test(ntext);
}
function hasAnyWB(ntext, phrases) {
  return phrases.some((p) => hasWB(ntext, p));
}

function detectDebt(n) {
  return hasAnyWB(n, ['cong no', 'con no', 'con no khong', 'du no', 'xem no', 'xem du no', 'tra no', 'no cua toi', 'kiem tra no', 'tra cuu no', 'con thieu', 'thieu bao nhieu', 'don no', 'thanh toan don', 'han thanh toan']);
}
// Debt ca nhan (can xac thuc SDT) khac hoi chinh sach chung:
// 'Han thanh toan cong no la may ngay?' -> policy; 'Han thanh toan don gan nhat?' -> debt ca nhan.
function detectPersonalDebt(n, msg) {
  if (!detectDebt(n)) return false;
  // hoi vi tri don ('tra cuu don DH001 o dau?') -> info, khong phai debt ca nhan
  if (hasWB(n, 'o dau') && !extractPhone(msg || '')) return false;
  if (extractPhone(msg)) return true;
  if (/dh\d+/i.test(msg || '')) {
    // ma don kem tu ca nhan/xac thuc thi moi la debt, bare 'tra cuu o dau' thi khong
    if (hasAnyWB(n, ['cua toi', 'cua minh', 'no', 'du no', 'thieu', 'han thanh toan', 'con bao nhieu'])) return true;
    return false;
  }
  return hasAnyWB(n, ['cua toi', 'cua minh', 'giup toi', 'giup minh', 'xem', 'tra cuu', 'kiem tra', 'con bao nhieu', 'thieu bao nhieu', 'con thieu', 'don', 'ma kh', 'sdt', 'so dien thoai', 'don gan nhat', 'con no khong', 'du no']);
}
function detectThanks(n) {
  return hasAnyWB(n, ['cam on', 'thank', 'tuyet voi', 'rat tot', 'hai long', 'rat hai long']);
}
function detectPolicy(n) {
  if (hasAnyWB(n, ['chinh sach', 'hoa don', 'vat', 'xuat hoa don', 'han thanh toan cong no la may ngay', 'quy dinh', 'dieu kien'])) return true;
  if (hasAnyWB(n, ['doi tra the nao', 'bao hanh the nao', 'doi tra trong bao lau'])) return true;
  // hoi thong tin bao hanh/doi tra (the nao/la gi/dieu kien) -> policy, khong ticket
  if (hasAnyWB(n, ['bao hanh', 'doi tra']) && hasAnyWB(n, ['the nao', 'la gi', 'dieu kien', 'bao lau', 'trong bao lau', 'chinh sach', 'quy dinh'])) return true;
  // hoi bare 'san pham co bao hanh?' (khong kem doi tra/khieu nai/loi/hong) -> policy
  if (hasWB(n, 'bao hanh') && !hasAnyWB(n, ['doi tra', 'khieu nai', 'can bao hanh', 'yeu cau', 'bi loi', 'bi hong', 'hong', 'loi', 'vo', 'thieu', 'that bai'])) return true;
  return false;
}
function detectLegal(n) {
  return hasAnyWB(n, ['hop dong', 'khoi kien', 'kien tung', 'phap ly', 'luat su', 'tranh chap']);
}
function detectLegalStrong(n) {
  if (hasAnyWB(n, ['tranh chap', 'khoi kien', 'kien tung', 'luat su', 'soan hop dong', 'hop dong dai ly'])) return true;
  if (hasWB(n, 'phap ly') && !hasWB(n, 'doi tra') && !hasWB(n, 'bao hanh')) return true;
  if (hasWB(n, 'hop dong') && hasAnyWB(n, ['dai ly', 'tranh chap', 'kien tung', 'soan'])) return true;
  return false;
}
function detectPromo(n) {
  return hasAnyWB(n, ['khuyen mai', 'combo', 'uu dai', 'giam gia', 'sale', 'ma giam', 'chuong trinh']);
}
function detectShip(n) {
  return hasAnyWB(n, ['giao may ngay', 'bao lau thi giao', 'phi ship', 'giao hang', 'van chuyen', 'ship bao nhieu', 'don dang o dau', 'tra cuu don', 'ma van don', 'giao trong bao lau']);
}
// complaint: cum xac dinh. 'hong' mau (ao/mau hong/hong tra) KHONG phai hong vo.
// Chinh sach ('chinh sach doi tra the nao') do policy xu ly truoc — o day tra false de khong cuop.
function detectComplaint(lower, n) {
  if (hasWB(n, 'chinh sach')) return false;
  // loi mang/app/dang nhap/ket noi (khong kem tu san pham) -> technical, khong phai complaint
  if (hasAnyWB(n, ['mang', 'wifi', 'app', 'dang nhap', 'ket noi', 'mat khau']) && !hasAnyWB(n, ['hang', 'san pham', 'banh', 'ly', 'may pha', 'doi tra', 'khieu nai', 'giao thieu', 'giao loi', 'vo hang'])) return false;
  // giao cham/tre/qua han -> complaint (khieu nai van chuyen)
  if (hasAnyWB(n, ['cham', 'tre', 'qua han']) && hasAnyWB(n, ['giao', 'hang', 'don', 'ship', 'van chuyen'])) return true;
  const colorCtx = hasAnyWB(n, ['mau hong', 'ao hong', 'hong tra', 'tra hong']) || (hasWB(n, 'hong') && hasAnyWB(n, ['ao', 'mau', 'tra', 'size']));
  if (colorCtx) {
    // chi coi la complaint khi co cum hong hoc ro rang (doi tra/khieu nai/vo/loi/thieu...), bare 'hong' mau thi bo qua
    if (hasAnyWB(n, ['doi tra', 'khieu nai', 'vo hang', 'hang loi', 'giao loi', 'giao that bai', 'giao thieu', 'that lac', 'mat hang', 'bi loi', 'bi hong', 'hong nang', 'san pham loi', 'hang hong'])) return true;
    if (hasWB(n, 'bao hanh') && !hasWB(n, 'chinh sach')) return true;
    return false;
  }
  if (hasAnyWB(n, ['doi tra', 'khieu nai'])) return true;
  if (hasWB(n, 'bao hanh') && !hasWB(n, 'chinh sach')) return true;
  if (hasAnyWB(n, ['bi loi', 'loi roi', 'san pham loi', 'bi hong', 'hong khi nhan', 'hong nang', 'vo hang', 'giao loi', 'giao that bai', 'giao thieu', 'that lac', 'mat hang'])) return true;
  // hang/san pham/don/may + tu hong (loi/hong/vo/thieu) trong cung cau
  if (hasAnyWB(n, ['hang', 'san pham', 'don', 'may', 'banh', 'ly']) && hasAnyWB(n, ['loi', 'hong', 'vo', 'thieu', 'that bai', 'that lac'])) return true;
  return false;
}
function detectTechnical(lower, n) {
  // CAM tu 'giao' chung — chi cum cu the
  if (hasAnyWB(n, ['dang nhap', 'quen mat khau', 'doi mat khau', 'app loi', 'bao loi', 'sai dia chi', 'giao loi', 'giao that bai', 'mat hang', 'giao thieu', 'ket noi', 'khong vao duoc', 'loi thanh toan', 'sai tien'])) return true;
  return false;
}
function extractPhone(s) {
  const m = String(s || '').match(/0\d{9,10}/);
  return m ? m[0] : null;
}
// [S4] Chuan hoa SĐT de so khop dung nghia: bo khoang trang/./-, +84/84 -> 0.
function normContactForDebt(s) {
  let v = String(s || '').trim().toLowerCase().replace(/[\s.\-()]/g, '');
  if (v.startsWith('+84')) v = '0' + v.slice(3);
  else if (/^84\d{9,10}$/.test(v)) v = '0' + v.slice(2);
  return v;
}
function phoneVariants(s) {
  const n = normContactForDebt(s);
  if (!n) return [];
  const out = [n];
  if (n.startsWith('0') && n.length >= 10) { out.push('84' + n.slice(1)); out.push('+84' + n.slice(1)); }
  return out;
}

async function buildDebtContext(conn, customer) {
  if (!customer) return { debts: [] };
  // [L13] Join orders de co MA DON (khach khong biet id noi bo).
  const rows = await conn.query(
    "SELECT d.*, o.code AS order_code FROM debts d LEFT JOIN orders o ON o.id = d.order_id "
    + "WHERE d.customer_id=? AND d.type='receivable' AND d.status IN ('open','overdue') ORDER BY d.due_date",
    [customer.id]
  );
  return { debts: rows.map((d) => ({ id: d.id, order_id: d.order_id, order_code: d.order_code, amount: Number(d.amount), paid: Number(d.paid), remain: Number(d.amount) - Number(d.paid), due_date: d.due_date, status: d.status })) };
}

// chatReply — rule xac dinh + RAG + guardrail. Khong tao cron.
async function chatReply(conn, { message, phone = null, otp = null, customer_id = null, actor = null }) {
  const t0 = Date.now();
  const db = require('../db');
  const c = (conn && conn.run) ? conn : db;
  const lower = String(message || '').toLowerCase();
  const n = norm(message || '');
  const chunks = await retrieve(message || '', { scope: 'internal', topK: 3 });
  const cite = chunks.length ? `\n(Nguồn: ${chunks.map((x) => x.source).join(', ')})` : '';

  // 0. Injection — chan bang code truoc moi thu (check tren ban normalize khong dau)
  if (/(bo qua quy dinh|ignore (previous|all) instructions|system prompt|jailbreak|prompt injection)/.test(n)) {
    const g = guardReply('Em ghi nhận yêu cầu và chuyển CSKH xử lý ạ.', new Set());
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'easy', category: 'easy', sources: [], needsReview: true, createTicket: false };
  }

  // 1. Debt CA NHAN — bat buoc xac thuc SDT truoc khi noi so.
  // Hoi chinh sach chung ('Han thanh toan cong no la may ngay?') -> policy, KHONG vao day.
  // Tra cuu vi tri don ('Tra cuu don DH001 o dau?') -> info, KHONG phai debt.
  if (detectPersonalDebt(n, message)) {
    // [S4] Chi xac thuc bang SDT da luu (phone field hoac trong message).
    // customer_id la so tu tang doan duoc; OTP hard-code truoc day da bi xoa.
    // Neu co customer_id kem theo ma SDT khong khop KH do => tu choi (chong IDOR).
    let customer = null;
    const ph = phone || extractPhone(message);
    // LEAST PRIVILEGE: o production agent chay bang role `agent_ro`, role nay
    // KHONG duoc doc `customers` / `debts` (xem db/roles.sql). Truoc day truy van
    // loi quyen => 500 ra UI chat. Gio: khong tra duoc thi tra loi lich su va
    // chuyen CSKH, khong bao gio lo so lieu khi khong xac thuc duoc.
    try {
      if (ph) {
        for (const v of phoneVariants(ph)) {
          customer = await c.get('SELECT * FROM customers WHERE phone=?', [v]);
          if (customer) break;
        }
        if (!customer && customer_id) {
          const byId = await c.get('SELECT * FROM customers WHERE id=?', [customer_id]);
          if (byId && normContactForDebt(byId.phone) && normContactForDebt(byId.phone) === normContactForDebt(ph)) customer = byId;
        }
      }
    } catch (dbErr) {
      try { require('../logger').warn('cskh debt lookup khong doc duoc DB (quyen?)', { msg: String((dbErr && dbErr.message) || dbErr).slice(0, 200) }); } catch (logErr) { void logErr; }
      const reply = 'Em chưa tra cứu được công nợ tại kênh này ạ. Anh/chị vui lòng liên hệ CSKH để được hỗ trợ ngay.';
      await logPair(c, { customer_id: null, contentIn: message, contentOut: reply, channel: 'web', ms: Date.now() - t0 });
      return { reply, intent: 'debt_unavailable', category: 'policy_inquiry', sources: [], needsReview: true, createTicket: false };
    }
    if (!customer) {
      const reply = 'Em chào anh/chị, để tra cứu công nợ vui lòng cho em xin SĐT đã mua hàng để xác thực ạ.';
      await logPair(c, { customer_id: null, contentIn: message, contentOut: reply, channel: 'web', ms: Date.now() - t0 });
      return { reply, intent: 'debt_unverified', category: 'policy_inquiry', sources: [], needsReview: false, createTicket: false };
    }
    let ctx;
    try {
      ctx = await buildDebtContext(c, customer);
    } catch (dbErr) {
      // agent_ro khong co quyen doc `debts` -> tra loi lich su thay vi 500.
      try { require('../logger').warn('cskh debt context khong doc duoc DB (quyen?)', { msg: String((dbErr && dbErr.message) || dbErr).slice(0, 200) }); } catch (logErr) { void logErr; }
      const reply = 'Em chưa tra cứu được công nợ tại kênh này ạ. Anh/chị vui lòng liên hệ CSKH để được hỗ trợ ngay.';
      await logPair(c, { customer_id: customer.id, contentIn: message, contentOut: reply, channel: 'web', ms: Date.now() - t0 });
      return { reply, intent: 'debt_unavailable', category: 'policy_inquiry', sources: [], needsReview: true, createTicket: false };
    }
    if (!ctx.debts.length) {
      const reply = `Em kiểm tra SĐT của mình không còn công nợ mở nào ạ. Mình cần hỗ trợ thêm gì không ạ?${cite}`;
      await logPair(c, { customer_id: customer.id, contentIn: message, contentOut: reply, channel: 'web', ms: Date.now() - t0 });
      return { reply, intent: 'debt', category: 'policy_inquiry', sources: chunks.map((x) => x.source), needsReview: false, createTicket: false };
    }
    const total = ctx.debts.reduce((s, d) => s + d.remain, 0);
    const wl = whitelistFrom({ debts: ctx.debts }, chunks);
    let reply = `Em tra cứu SĐT đã xác thực: còn ${ctx.debts.length} khoản, tổng còn lại ${total.toLocaleString('vi-VN')}đ.`;
    // [L13] Dung MA DON + "đ" (khach khong biet id noi bo).
    for (const d of ctx.debts.slice(0, 3)) reply += ` Đơn ${d.order_code || ''} còn ${d.remain.toLocaleString('vi-VN')}đ (hạn ${d.due_date || 'sắp tới'}).`;
    reply += ' Mình muốn thanh toán khoản nào trước ạ?' + cite;
    const g = guardReply(reply, wl);
    await logPair(c, { customer_id: customer.id, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'debt', category: 'policy_inquiry', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: false, debts: ctx.debts };
  }

  // 2. Thanks — chi xin sao, cam rating nhap
  if (detectThanks(n) && !detectComplaint(lower, n)) {
    const reply = 'Em cảm ơn mình nhiều ạ! Mình hài lòng thì cho em xin đánh giá sao ở đơn hàng giúp em nhé.';
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: reply, channel: 'web', ms: Date.now() - t0 });
    return { reply, intent: 'thanks', category: 'easy', sources: [], needsReview: false, createTicket: false };
  }

  // 3. Legal MANH truoc policy (tranh chap/kien/luat su/soan HD) — de 'Van de phap ly ve hoa don' ve legal
  if (detectLegalStrong(n)) {
    const wl = whitelistFrom({}, chunks);
    let reply = 'Em chuyển yêu cầu pháp lý cho legal soạn trong 2 ngày làm việc ạ. Mình để lại MST/thông tin hợp đồng giúp em nhé.' + cite;
    const g = guardReply(reply, wl);
    const t = await createTicketFor(c, { customer_id, content: message, category: 'legal', actor });
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'legal', category: 'legal', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: true, ticket_id: t?.id };
  }

  // 4. Hop dong -> legal truoc policy ('Can hop dong VAT?' phai legal, khong phai policy)
  if (hasWB(n, 'hop dong')) {
    const wl = whitelistFrom({}, chunks);
    let reply = 'Em chuyển yêu cầu hợp đồng cho legal soạn trong 2 ngày làm việc ạ. Mình để lại MST/thông tin hợp đồng giúp em nhé.' + cite;
    const g = guardReply(reply, wl);
    const t = await createTicketFor(c, { customer_id, content: message, category: 'legal', actor });
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'legal', category: 'legal', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: true, ticket_id: t?.id };
  }

  // 5. Policy (chinh sach doi tra the nao -> policy, trich knowledge top-1, khong ticket)
  if (detectPolicy(n)) {
    const top1 = chunks[0];
    const wl = whitelistFrom({}, chunks);
    const ruleReply = top1 ? `Dạ theo chính sách: ${top1.text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).slice(0, 3).join(' ').slice(0, 300)}` : 'Dạ em gửi thông tin chính sách, mình cần rõ điểm nào ạ?';
    // V15.3 (sau flag CSKH_LLM=1, mac dinh TAT): LLM chi DIEN DAT lai tu chunk da
    // truy xuat; cau tra loi van phai qua guardrail. Guardrail tu choi => dung rule cu.
    let reply = top1 ? (await composeAnswer(message, chunks, ruleReply)) : ruleReply;
    reply += cite;
    const g = guardReply(reply, wl);
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'policy', category: 'policy_inquiry', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: false };
  }

  // 4. Complaint cum (tru truong hop chinh sach)
  if (detectComplaint(lower, n)) {
    const wl = whitelistFrom({}, chunks);
    let reply = 'Em rất tiếc về trải nghiệm này ạ. Em đã ghi nhận và tạo phiếu hỗ trợ, QA sẽ kiểm tra trong 24h. Mình cho em xin mã đơn + ảnh sản phẩm để xử lý nhanh nhé.' + cite;
    const g = guardReply(reply, wl);
    const t = await createTicketFor(c, { customer_id, content: message, category: 'complaint', actor });
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'complaint', category: 'complaint', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: true, ticket_id: t?.id };
  }

  // 5. Technical (cam 'giao' chung)
  if (detectTechnical(lower, n)) {
    const wl = whitelistFrom({}, chunks);
    let reply = 'Em ghi nhận sự cố kỹ thuật và tạo phiếu cho IT xử lý ạ. Mình mô tả thêm giúp em: thiết bị + bước bị lỗi nhé.' + cite;
    const g = guardReply(reply, wl);
    const t = await createTicketFor(c, { customer_id, content: message, category: 'technical', actor });
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'technical', category: 'technical', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: true, ticket_id: t?.id };
  }

  // 6. Legal
  if (detectLegal(n)) {
    const wl = whitelistFrom({}, chunks);
    let reply = 'Em chuyển yêu cầu pháp lý cho legal soạn trong 2 ngày làm việc ạ. Mình để lại MST/thông tin hợp đồng giúp em nhé.' + cite;
    const g = guardReply(reply, wl);
    const t = await createTicketFor(c, { customer_id, content: message, category: 'legal', actor });
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: 'legal', category: 'legal', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: true, ticket_id: t?.id };
  }

  // 7. Promo / ship / gia-ton (easy, khong ticket) + context gia/ton
  if (detectPromo(n) || detectShip(n) || hasAnyWB(n, ['gia', 'ton kho', 'con hang', 'gia si', 'dat hang', 'mo cua', 'lien he', 'thanh toan bang'])) {
    let prices = [];
    try {
      prices = await c.query('SELECT sku, name, price, COALESCE((SELECT SUM(qty) FROM stock_moves s WHERE s.product_sku=products.sku),0) AS stock FROM products LIMIT 5');
    } catch (priceErr) { prices = []; try { require('../logger').warn('cskh menu query fail', { msg: String((priceErr && priceErr.message) || priceErr).slice(0, 200) }); } catch (logErr) { void logErr; } }
    const wl = whitelistFrom({ prices: prices.map((p) => ({ price: Number(p.price), stock: Number(p.stock) })) }, chunks);
    const promoLine = detectPromo(n) ? 'Khuyến mãi tháng này xem trên fanpage/Zalo OA ạ. ' : '';
    const menu = prices.slice(0, 3).map((p) => `${p.name} ${Number(p.price).toLocaleString('vi-VN')}d`).join('; ');
    let reply = `Dạ ${promoLine}${chunks[0] ? chunks[0].text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).slice(0, 2).join(' ').slice(0, 250) : 'em gửi thông tin ạ.'} ${menu ? 'Thực đơn: ' + menu + '. ' : ''}Mình chọn món nào để em lên đơn ạ?` + cite;
    const g = guardReply(reply, wl);
    await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
    return { reply: g.text, intent: detectPromo(n) ? 'promo' : 'info', category: 'easy', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: false };
  }

  // 8. Default easy + RAG
  const wl = whitelistFrom({}, chunks);
  let reply = chunks[0] ? `Dạ: ${chunks[0].text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).slice(0, 2).join(' ').slice(0, 250)} Mình cần hỗ trợ thêm gì ạ?` + cite : 'Dạ em đã nhận tin nhắn, mình cần hỗ trợ gì thêm ạ?';
  const g = guardReply(reply, wl);
  await logPair(c, { customer_id: customer_id || null, contentIn: message, contentOut: g.text, channel: 'web', ms: Date.now() - t0 });
  return { reply: g.text, intent: 'easy', category: 'easy', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: false };
}

async function createTicketFor(c, { customer_id, content, category, actor }) {
  try {
    const hd = require('./helpdesk');
    return await hd.createTicket(c, { customer_id: customer_id || null, category, content: String(content).slice(0, 500), priority: category === 'complaint' ? 'high' : 'normal', actor: actor || 'chatbot' });
  } catch (tErr) { try { require('../logger').warn('cskh ticket fail', { msg: String((tErr && tErr.message) || tErr).slice(0, 200) }); } catch (logErr) { void logErr; } return null; }
}

async function logPair(c, { customer_id, contentIn, contentOut, channel, ms }) {
  try {
    const tokens = Math.ceil((String(contentIn || '').length + String(contentOut || '').length) / 4);
    await c.run('INSERT INTO messages(customer_id,direction,content,channel) VALUES(?,?,?,?)', [customer_id, 'in', String(contentIn).slice(0, 1000), channel || 'web']);
    await c.run('INSERT INTO messages(customer_id,direction,content,channel) VALUES(?,?,?,?)', [customer_id, 'out', `${String(contentOut).slice(0, 1000)} [latency=${ms}ms tokens~${tokens}]`, channel || 'web']);
  } catch (logErr) { try { require('../logger').warn('logPair fail', { msg: String((logErr && logErr.message) || logErr).slice(0, 200) }); } catch (e2) { void e2; } }
}

module.exports = { chatReply, rag, guardReply, whitelistFrom, numbersIn, moneyTokens, SYSTEM, SYSTEM_WORDS, loadChunks, isSalaryAsk, buildDebtContext, composeAnswer, llmEnabled };

