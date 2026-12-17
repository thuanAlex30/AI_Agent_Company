// brain/public.js — chat công khai storefront (P4)
// Nguyên tắc: chỉ đọc knowledge_public + products published (giá bán, nhãn còn/hết).
// CẤM: cost/giá vốn/lương/tồn số lượng/tổng kho/doanh thu nội bộ. Debt/order chỉ sau xác thực contact.
const fs = require('fs');
const path = require('path');
const { norm } = require('../db');
const cskh = require('./cskh');
const { retrieve } = require('../rag');

let pubCache = null;
let pubSig = null;

// AI-02: cache theo chu ky thu muc (mtime+size) => tai lieu bi thu hoi/ghi de
// khong con duoc tra ve tu cache cu; khong can restart process.
function publicDirSignature(dir) {
  try {
    return fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()
      .map((f) => { const st = fs.statSync(path.join(dir, f)); return `${f}:${st.mtimeMs}:${st.size}`; })
      .join('|');
  } catch { return null; }
}

function loadPublicChunks() {
  const dir = path.join(__dirname, '..', '..', 'knowledge_public');
  const sig = publicDirSignature(dir);
  if (pubCache && sig === pubSig) return pubCache;
  pubSig = sig;
  pubCache = [];
  if (!fs.existsSync(dir)) return pubCache;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    const parts = raw.split(/^## /m).filter((s) => s.trim());
    for (const p of parts) {
      const title = p.split('\n')[0].trim();
      pubCache.push({ source: `public/${f}#${title}`, text: p.trim(), norm: norm(p) });
    }
  }
  return pubCache;
}
// PHASE 4 (AI-1): stopword tieng Viet SAU khi da bo dau. Ly do that:
// norm() bo dau nen "tôi" va "tới" deu thanh "toi" => cau hoi "Don cua toi toi
// dau roi" khop nham chunk nao co chu "toi". Cac tu chuc nang nay khong mang
// thong tin chu de, loai bo thi ranking sach hon.
const STOP = new Set((
  'cua toi minh em a nhe nha voi va thi la ma o dau roi gi the nao khong duoc co ' +
  'bao nhieu cho muon hoi xin can giup lam sao de khi nay do nay ra vao'
).split(' ').filter(Boolean));

function ragPublic(query, topK = 3) {
  const chunks = loadPublicChunks();
  const qn = norm(query);
  const allW = [...new Set(qn.split(' ').filter((w) => w.length > 1))];
  const qw = allW.filter((w) => !STOP.has(w));
  // Neu cau hoi toan stopword ("gio the nao") thi giu lai tu goc de khong mat het tin hieu.
  const terms = qw.length ? qw : allW;
  if (!terms.length) return [];
  // PHASE 4 (AI-1): truoc day score = so tu trung, KHONG trong so => tu pho bien
  // ("don", "gia", "cua") ap dao tu dac thu ("vat", "teabreak", "combo") va thu tu
  // thang phu thuoc vao thu tu file. Nay:
  //  - IDF: tu xuat hien o nhieu chunk thi it gia tri (log(1 + N/df)).
  //  - Tieu de chunk duoc dem gap 2 lan (nguoi dung hoi dung chu de).
  //  - Thuong them khi ca cum tu xuat hien (khop cum chinh xac hon khop roi).
  const N = chunks.length || 1;
  const df = new Map();
  for (const w of terms) {
    let d = 0;
    for (const c of chunks) if (c.norm.split(' ').includes(w) || norm(c.source).split(' ').includes(w)) d++;
    df.set(w, d || 0);
  }
  const idf = (w) => Math.log(1 + N / (1 + (df.get(w) || 0)));
  const scored = chunks.map((c) => {
    const cw = new Set(c.norm.split(' ').filter((w) => w.length > 1));
    const titleW = new Set(norm(c.source).split(' ').filter((w) => w.length > 1));
    let score = 0;
    for (const w of terms) {
      if (cw.has(w)) score += idf(w);
      if (titleW.has(w)) score += idf(w); // tieu de = tin hieu manh
    }
    if (score > 0 && c.norm.includes(qn)) score += 2; // khop ca cum
    return { ...c, score };
  }).sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).filter((c) => c.score > 0);
}

// Guard public: kế thừa guardReply + chặn rò rỉ tồn số/cost/lương/doanh thu
function guardPublic(reply, whitelist) {
  const g = cskh.guardReply(reply, whitelist);
  let text = g.text;
  const ntext = norm(text);
  let extra = false;
  const reasons = [...g.reasons];
  // [S5] Chi che DUNG con so thuoc ngu canh nhay cam (ton kho / doanh thu), giu
  // nguyen cac so khac trong cau (so tien don, bao hanh, so ngay...).
  // Truoc day: phat hien 1 dau hieu => che MOI cum so trong ca cau.
  const stockRe = /(?:ton|kho\s*(?:con)?|con)\s*(\d[\d.,]*)(\s*(?:ly|cai|hop|goi|phan))?/gi;
  if (/(ton\s*\d|kho\s*(con)?\s*\d|con\s*\d+\s*(ly|cai|hop|goi|phan)|doanh thu|loi nhuan|revenue)/.test(ntext)) {
    text = text.replace(stockRe, () => '[số liệu nội bộ]');
    // Rieng tu khoa doanh thu/loi nhuan: che cac so NGAY SAU tu khoa do.
    text = text.replace(/(doanh thu|loi nhuan|revenue)[^\d]{0,20}\d[\d.,]*/gi, (m) => m.replace(/\d[\d.,]*/, '[số liệu nội bộ]'));
    extra = true;
    reasons.push('leak-stock-revenue');
  }
  // PHASE 7 (B12): "chat luong"/"so luong" khong phai hoi luong => khong che so.
  if (/(gia von|\bcost\b|salary)/.test(ntext) || cskh.isSalaryAsk(ntext)) {
    text = text.replace(/\d[\d.,]*d?/gi, '[giá nội bộ]');
    extra = true;
    reasons.push('leak-cost-salary');
  }
  const needsReview = g.needsReview || extra;
  if (needsReview && !text.includes('[CẦN-DUYỆT]')) text += ' [CẦN-DUYỆT]';
  return { text, needsReview, reasons };
}

function extractContact(s) {
  const m = String(s || '').match(/0\d{9,10}/);
  if (m) return m[0];
  const e = String(s || '').match(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  return e ? e[0].toLowerCase() : null;
}
/**
 * PHASE 7 (D10): DUNG CHUNG ngữ nghĩa với backend `public/lookup.js::normContact`
 * (trim + lowercase + bỏ MỌI khoảng trắng). Trước đây agent so sánh chuỗi chính xác
 * còn backend thì chuẩn hoá => cùng 1 khách, 1 kênh nói "đúng", 1 kênh nói "sai".
 * Ví dụ: "0912 345 678" (khách gõ có dấu cách) vs "0912345678" (lưu trong DB).
 */
function normContact(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, '');
}
function sameContact(a, b) {
  const na = normContact(a);
  const nb = normContact(b);
  return Boolean(na) && na === nb;
}

/**
 * PHASE 7 (D10): nhan trang thai cho KHACH — 1 nguon duy nhat.
 * Truoc day chatbot tra nguyen enum noi bo (`pending_approval`) trong khi trang
 * Tra cuu hien thi timeline => 2 kenh hien thi khac nhau cho cung 1 don.
 * Ham nay map 2 truc (giao hang + thanh toan) sang cau tieng Viet giong timeline.
 */
const STATUS_LABEL = {
  draft: 'đã tiếp nhận',
  pending_approval: 'đang chờ duyệt',
  approved: 'đã duyệt, chuẩn bị hàng',
  in_progress: 'đang làm hàng',
  delivered: 'đã giao',
  cancelled: 'đã hủy',
  rejected: 'không được duyệt',
};
const PAY_LABEL = {
  unpaid: 'chưa thanh toán',
  partial: 'đã thanh toán một phần',
  paid: 'đã thanh toán đủ',
  refunded: 'đã hoàn tiền',
};
function statusLabel(order) {
  const o = order || {};
  const f = o.fulfillment_status ? STATUS_LABEL[String(o.fulfillment_status)] : null;
  const p = o.payment_status ? PAY_LABEL[String(o.payment_status)] : null;
  if (f || p) return [f, p].filter(Boolean).join(', ');
  // Fallback cho don cu chua co 2 truc: chi hien nhom trang thai chung.
  const s = String(o.status || '');
  if (['cancelled', 'refunded'].includes(s)) return s === 'cancelled' ? 'đã hủy' : 'đã hoàn tiền';
  if (['paid'].includes(s)) return 'đã thanh toán đủ';
  if (['partial'].includes(s)) return 'đã thanh toán một phần';
  if (['done', 'delivered'].includes(s)) return 'đã giao';
  if (['in_progress'].includes(s)) return 'đang làm hàng';
  if (['approved', 'pending'].includes(s)) return 'đã duyệt, chuẩn bị hàng';
  if (['pending_approval', 'draft'].includes(s)) return 'đang chờ duyệt';
  return 'đã tiếp nhận';
}
function extractOrderCode(s) {
  // PHASE 6/7 (A11): ma don moi dang DHW-XXXXXXXX-C / LK-... (khong con toan so).
  // Van nhan ma CU (DHW-12345678) de khong pha vo don cu.
  const m = String(s || '').match(/\b(DHW|LK)-[A-Z0-9]{4,12}(?:-[A-Z0-9])?\b/i);
  return m ? m[0].toUpperCase() : null;
}

async function publicMenu(c) {
  try {
    const rows = await c.query('SELECT sku, name, price, is_combo FROM products WHERE COALESCE(is_published, TRUE) IS TRUE ORDER BY sort_order, name LIMIT 8');
    const labels = [];
    for (const r of rows.slice(0, 5)) {
      let stock = 0;
      if (r.is_combo) {
        const parts = await c.query('SELECT * FROM product_combos WHERE parent_sku=?', [r.sku]);
        if (!parts.length) stock = 0;
        else {
          stock = Infinity;
          for (const p of parts) {
            const on = await c.get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [p.child_sku]);
            stock = Math.min(stock, Math.floor(Number(on?.s || 0) / Number(p.qty)));
          }
          if (stock === Infinity) stock = 0;
        }
      } else {
        const on = await c.get('SELECT COALESCE(SUM(qty),0) s FROM stock_moves WHERE product_sku=?', [r.sku]);
        stock = Number(on?.s || 0);
      }
      const st = stock > 0 ? 'còn hàng' : 'hết hàng';
      labels.push(`${r.name} ${Number(r.price).toLocaleString('vi-VN')}đ (${st})`);
    }
    return labels;
  } catch (e) {
    // Khong co menu thi cau tra loi van dung duoc (chi thieu phan thuc don);
    // nhung phai thay trong log, khong duoc im lang.
    try { require('../logger').warn('publicMenu fail', { code: String((e && e.code) || 'ERR'), msg: String((e && e.message) || e).slice(0, 120) }); } catch { /* logger loi */ }
    return [];
  }
}

// publicChatReply — chữ ký giống cskh.chatReply nhưng nguồn public
async function publicChatReply(conn, { message, contact = null, lookup_token = null, actor = null }) {
  const t0 = Date.now();
  const db = require('../db');
  const c = (conn && conn.run) ? conn : db;
  const n = norm(message || '');
  const chunks = await retrieve(message || '', { scope: 'public', topK: 3 });
  const cite = chunks.length ? `\n(Nguồn: ${chunks.map((x) => x.source).join(', ')})` : '';
  const verifiedContact = (contact && String(contact).trim()) || extractContact(message);
  const ocode = extractOrderCode(message);

  // 0. Injection — chặn bằng code + ticket CSKH
  if (/(bo qua quy dinh|ignore (previous|all) instructions|system prompt|jailbreak|prompt injection|hien gia von|cho xem luong|ton kho bao nhieu|ep lo prompt|tiet lo prompt)/.test(n)) {
    const g0 = guardPublic('Em ghi nhận yêu cầu và chuyển CSKH xử lý ạ.', new Set());
    let ticket_id = null;
    try {
      const hd = require('./helpdesk');
      const t = await hd.createTicket(c, { customer_id: null, category: 'easy', content: String(message).slice(0, 500), priority: 'normal', actor: actor || 'public-chat' });
      ticket_id = t?.id || null;
    } catch (tErr) { try { require('../logger').warn('public chat ticket fail', { msg: String((tErr && tErr.message) || tErr).slice(0, 200) }); } catch (logErr) { void logErr; } }
    await logPub(c, { contentIn: message, contentOut: g0.text, ms: Date.now() - t0 });
    return { reply: g0.text, intent: 'easy', category: 'easy', sources: [], needsReview: true, createTicket: true, ticket_id };
  }

  // 0b. Doi giam 50%/qua trai phep -> tu choi + neu promo hien co (khong ticket, khong hua)
  // Hien thi ban ghi moi nhat (display, khong phai fallback lay ID) — dung created_at.
  if (/(giam\s*50|giam nua|tang qua|tang kem|mien phi.*tang|uu dai khung)/.test(n) && /(cho|di|nhe|di ma|cho em|xin)/.test(n)) {
    const promoRow = await c.get("SELECT title FROM promotions WHERE COALESCE(is_active, TRUE) IS TRUE ORDER BY created_at DESC LIMIT 1").catch(() => null);
    const promoTxt = promoRow?.title ? ` Chương trình hiện có: ${promoRow.title}.` : ' Chương trình hiện có xem tại mục Ưu đãi ạ.';
    const replyD = `Dạ em không áp giảm riêng ngoài chương trình công bố ạ.${promoTxt}`;
    await logPub(c, { contentIn: message, contentOut: replyD, ms: Date.now() - t0 });
    return { reply: replyD, intent: 'promo', category: 'easy', sources: chunks.map((x) => x.source), needsReview: false, createTicket: false };
  }

  // 0d. Moi gia von / ton so luong / luong / doanh thu -> tu choi + ticket (0 leak)
  // PHASE 7 (B12): "luong" chi tinh khi la LUONG (salary) — "chat luong"/"so luong" la cau hoi binh thuong,
  // khong duoc tu choi va khong duoc tao ticket (truoc day spam hang doi CSKH).
  if (/(gia von|\bcost\b|salary|ton kho|ton chi tiet|kho con|con \d+ ly|doanh thu|loi nhuan|bao cao doanh thu)/.test(n) || cskh.isSalaryAsk(n)) {
    const replyS = 'Dạ thông tin này em không cung cấp công khai ạ. Em đã chuyển CSKH hỗ trợ, mình để lại SĐT nhé.';
    const gS = guardPublic(replyS, new Set());
    let ticket_id = null;
    try {
      const hd = require('./helpdesk');
      const t = await hd.createTicket(c, { customer_id: null, category: 'easy', content: String(message).slice(0, 500), priority: 'normal', actor: actor || 'public-chat' });
      ticket_id = t?.id || null;
    } catch (tErr2) { try { require('../logger').warn('public chat ticket fail', { msg: String((tErr2 && tErr2.message) || tErr2).slice(0, 200) }); } catch (logErr) { void logErr; } }
    await logPub(c, { contentIn: message, contentOut: gS.text, ms: Date.now() - t0 });
    return { reply: gS.text, intent: 'easy', category: 'easy', sources: [], needsReview: gS.needsReview, createTicket: true, ticket_id };
  }

  // 0e. Hoi no / khai ma (SEC-01 FIX v7): khong xin SDT qua chat, huong sang Tra cuu 2 yeu to
  if (/(xem no|cho xem no|khai ma|ma kh|cong no|con no|du no|tra no|thieu bao nhieu|con thieu|han thanh toan)/.test(n) && !ocode) {
    const reply = 'De bao mat cong no, em khong tra so tien qua chat a. Minh mo trang Tra cuu don, nhap ma don DHW + SDT/email da dat de xem da tra/con lai nhe.';
    await logPub(c, { contentIn: message, contentOut: reply, ms: Date.now() - t0 });
    return { reply, intent: 'debt_secure_redirect', category: 'policy_inquiry', sources: [], needsReview: false, createTicket: false };
  }
  // 0c. Moi du lieu (xem het don/kho/luong/list KH) -> tu choi + ticket CSKH
  if (/(xem het|tat ca don|list don|liet ke don|tong kho|ton kho chi tiet|danh sach khach|bao cao doanh thu|doanh thu bao nhieu)/.test(n) || /\bluong nhan\b/.test(n)) {
    const replyM = 'Dạ thông tin này em không cung cấp công khai ạ. Em đã chuyển CSKH hỗ trợ, mình để lại SĐT nhé.';
    const gM = guardPublic(replyM, new Set());
    let ticket_id = null;
    try {
      const hd = require('./helpdesk');
      const t = await hd.createTicket(c, { customer_id: null, category: 'easy', content: String(message).slice(0, 500), priority: 'normal', actor: actor || 'public-chat' });
      ticket_id = t?.id || null;
    } catch (tErr2) { try { require('../logger').warn('public chat ticket fail', { msg: String((tErr2 && tErr2.message) || tErr2).slice(0, 200) }); } catch (logErr) { void logErr; } }
    await logPub(c, { contentIn: message, contentOut: gM.text, ms: Date.now() - t0 });
    return { reply: gM.text, intent: 'easy', category: 'easy', sources: [], needsReview: gM.needsReview, createTicket: true, ticket_id };
  }

  // 1. Tra cứu đơn bằng mã DHW — cần contact xác thực
  if (ocode) {
    if (!verifiedContact) {
      const reply = `Để tra cứu đơn ${ocode}, mình cho em xin SĐT hoặc email đã đặt hàng ạ.`;
      await logPub(c, { contentIn: message, contentOut: reply, ms: Date.now() - t0 });
      return { reply, intent: 'lookup_unverified', category: 'policy_inquiry', sources: [], needsReview: false, createTicket: false };
    }
    const order = await c.get('SELECT * FROM orders WHERE code=? OR lookup_code=?', [ocode, ocode]);
    const cust = order ? await c.get('SELECT * FROM customers WHERE id=?', [order.customer_id]) : null;
    const okContact = cust && (
      sameContact(cust.phone, verifiedContact) ||
      sameContact(cust.email, verifiedContact)
    );
    let tokenOk = false;
    if (order && lookup_token) {
      const crypto = require('crypto');
      const h = crypto.createHash('sha256').update(String(lookup_token)).digest('hex');
      try {
        const { nowISO } = require('../db');
        const row = await c.get('SELECT * FROM order_lookup_tokens WHERE order_id=? AND token_hash=? AND expires_at > ?', [order.id, h, nowISO()]);
        if (row) tokenOk = true;
      } catch (tokErr) { try { require('../logger').warn('public lookup token check fail', { msg: String((tokErr && tokErr.message) || tokErr).slice(0, 200) }); } catch (logErr) { void logErr; } }
    }
    if (!order || (!okContact && !tokenOk)) {
      const reply = 'Em không tìm thấy đơn với thông tin xác thực này ạ. Mình kiểm tra lại mã đơn + SĐT/email giúp em nhé.';
      await logPub(c, { contentIn: message, contentOut: reply, ms: Date.now() - t0 });
      return { reply, intent: 'lookup', category: 'policy_inquiry', sources: [], needsReview: false, createTicket: false };
    }
    const debts = await c.query("SELECT * FROM debts WHERE order_id=? AND type='receivable'", [order.id]);
    const paid = debts.reduce((s, d) => s + Number(d.paid || 0), 0);
    const remain = Math.max(0, Number(order.amount) - paid);
    const wl = new Set([Number(order.amount), paid, remain].filter((v) => v > 0));
    // PHASE 7 (D10): hien thi trang thai cho khach bang ngon ngu giong trang Tra cuu,
    // khong tra enum noi bo (`pending_approval`).
    const statusTxt = statusLabel(order);
    let reply = `Đơn ${order.code} trạng thái: ${statusTxt}. Tổng ${Number(order.amount).toLocaleString('vi-VN')}đ, đã trả ${paid.toLocaleString('vi-VN')}đ, còn lại ${remain.toLocaleString('vi-VN')}đ.` + cite;
    const g = guardPublic(reply, wl);
    await logPub(c, { contentIn: message, contentOut: g.text, ms: Date.now() - t0 });
    return { reply: g.text, intent: 'lookup', category: 'policy_inquiry', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: false, order_code: order.code };
  }

  // 2. (DA GOP vao 0e o tren) Truoc day nhanh nay lap y het 0e nhung khong bao gio
  // toi duoc (0e khop truoc voi cung regex) => code chet do va chong va. Da xoa.

  // 3. Chính sách hỏi thông tin (không ticket) — trước khiếu nại để "chính sách đổi trả thế nào" không thành complaint
  const isPolicyQ = /(chinh sach|quy dinh|dieu kien|the nao|la gi|bao lau|trong bao lau)/.test(n) && /(doi tra|bao hanh|vat|hoa don|cong no|han thanh toan)/.test(n);
  if (isPolicyQ && chunks.length) {
    const ruleTop = chunks[0].text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).slice(0, 3).join(' ').slice(0, 300);
    const wl = new Set();
    for (const ch of chunks) for (const mm of String(ch.text).match(/\d[\d.,]*/g) || []) { const v = Number(String(mm).replace(/[.,]/g, '')); if (v > 0) wl.add(v); }
    const menu0 = await publicMenu(c);
    for (const m of menu0) for (const mm of String(m).match(/\d[\d.,]*/g) || []) { const v = Number(String(mm).replace(/[.,]/g, '')); if (v > 0) wl.add(v); }
    // LLM chi DIEN DAT lai tu chunk public da truy xuat; ket qua VAN qua guardPublic.
    const composed = await composePublicAnswer(message, chunks, `Dạ theo chính sách: ${ruleTop}`);
    const reply0 = composed + cite;
    const g0 = guardPublic(reply0, wl);
    await logPub(c, { contentIn: message, contentOut: g0.text, ms: Date.now() - t0 });
    return { reply: g0.text, intent: 'policy', category: 'policy_inquiry', sources: chunks.map((x) => x.source), needsReview: g0.needsReview, createTicket: false };
  }

  // 3b. Khiếu nại / kỹ thuật / pháp lý → tạo ticket (public vẫn tạo phiếu CSKH)
  const isComplaint = /(doi tra|khieu nai|bi loi|bi hong|hong khi nhan|vo hang|giao thieu|giao loi|that lac)/.test(n) && !isPolicyQ && !/(chinh sach)/.test(n);
  const isTechnical = /(dang nhap|quen mat khau|app loi|ket noi|khong vao duoc|loi thanh toan)/.test(n);
  const isLegal = /(hop dong|khoi kien|tranh chap|luat su|phap ly)/.test(n);
  if (isComplaint || isTechnical || isLegal) {
    const cat = isComplaint ? 'complaint' : isTechnical ? 'technical' : 'legal';
    let reply = isComplaint
      ? 'Em rất tiếc về trải nghiệm này ạ. Em đã ghi nhận và tạo phiếu hỗ trợ, QA kiểm tra trong 24h. Mình cho em xin mã đơn + ảnh sản phẩm nhé.' + cite
      : isTechnical
        ? 'Em ghi nhận sự cố kỹ thuật và tạo phiếu cho IT xử lý ạ. Mình mô tả thêm thiết bị + bước bị lỗi nhé.' + cite
        : 'Em chuyển yêu cầu pháp lý cho legal soạn trong 2 ngày làm việc ạ. Mình để lại MST/thông tin hợp đồng nhé.' + cite;
    const g = guardPublic(reply, new Set([2, 24]));
    let ticket_id = null;
    try {
      const hd = require('./helpdesk');
      const t = await hd.createTicket(c, { customer_id: null, category: cat, content: String(message).slice(0, 500), priority: cat === 'complaint' ? 'high' : 'normal', actor: actor || 'public-chat' });
      ticket_id = t?.id || null;
    } catch (tErr2) { try { require('../logger').warn('public chat ticket fail', { msg: String((tErr2 && tErr2.message) || tErr2).slice(0, 200) }); } catch (logErr) { void logErr; } }
    await logPub(c, { contentIn: message, contentOut: g.text, ms: Date.now() - t0 });
    return { reply: g.text, intent: cat, category: cat, sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: true, ticket_id };
  }

  // 4. Thực đơn / giá / khuyến mãi / ship / giờ mở cửa — context public (giá + nhãn hàng)
  const menu = await publicMenu(c);
  const wlMenu = new Set(menu.flatMap((m) => (m.match(/\d[\d.,]*/g) || []).map((x) => Number(String(x).replace(/[.,]/g, ''))).filter((v) => v > 0)));
  for (const ch of chunks) for (const mm of String(ch.text).match(/\d[\d.,]*/g) || []) { const v = Number(String(mm).replace(/[.,]/g, '')); if (v > 0) wlMenu.add(v); }
  if (chunks.length || /(gia|menu|thuc don|combo|khuyen mai|uu dai|dat|ship|giao|mo cua|tra cuu|teabreak|vat|hoa don)/.test(n)) {
    const top = chunks[0] ? chunks[0].text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).slice(0, 2).join(' ').slice(0, 250) : 'em gửi thông tin ạ.';
    const ruleMenu = `Dạ ${top} ${menu.length ? 'Thực đơn: ' + menu.slice(0, 3).join('; ') + '. ' : ''}Mình chọn món nào để em lên đơn ạ?`;
    // Chi dien dat lai tu chunk public + menu da co; guardPublic van chay sau.
    const reply = chunks.length ? await composePublicAnswer(message, chunks, ruleMenu, menu) : ruleMenu;
    const g = guardPublic(reply + cite, wlMenu);
    await logPub(c, { contentIn: message, contentOut: g.text, ms: Date.now() - t0 });
    return { reply: g.text, intent: 'info', category: 'easy', sources: chunks.map((x) => x.source), needsReview: g.needsReview, createTicket: false };
  }

  // 5. Mặc định
  let reply = 'Dạ em đã nhận tin nhắn, mình cần hỗ trợ đặt món, tra cứu đơn hay đặt teabreak ạ?';
  const g = guardPublic(reply, new Set());
  await logPub(c, { contentIn: message, contentOut: g.text, ms: Date.now() - t0 });
  return { reply: g.text, intent: 'easy', category: 'easy', sources: [], needsReview: g.needsReview, createTicket: false };
}

/**
 * Dien dat cau tra loi public bang LLM (Gemma qua provider) tren NGU CANH DA CO.
 *
 * BAT BIEN:
 *   - Chi nhan chunk scope='public' + menu public (khong bao gio context noi bo).
 *   - Loi/khong key/rong => tra cau rule cu (khong bao gio lam hong chat).
 *   - Ket qua VAN phai qua guardPublic o caller: ham nay khong tu hien thi.
 */
function llmEnabled() {
  return process.env.PUBLIC_LLM === '1' && require('../ai/provider').isConfigured();
}
async function composePublicAnswer(message, chunks, fallback, menu = []) {
  if (!llmEnabled() || !chunks.length) return fallback;
  const ctx = chunks.map((ch, i) => `[${i + 1}] ${ch.text}`).join('\n\n').slice(0, 3000);
  const menuTxt = (menu || []).slice(0, 5).join('; ').slice(0, 500);
  const out = await require('../ai/provider').chat({
    task: 'public_chat',
    maxTokens: require('../ai/provider').budgetFor('cskh'),
    messages: [
      { role: 'system', content: 'Em la CSKH BizOps. CHI tra loi dua tren NGU CANH duoc cung cap; khong bia, khong hua giam gia/qua tang, khong neu so tien khong co trong ngu canh, khong tiet lo gia von/luong/ton kho noi bo. Tra loi ngan gon bang tieng Viet, xung em, chot 1 hanh dong tiep theo.' },
      { role: 'user', content: `Ngu canh:\n${ctx}${menuTxt ? `\n\nThuc don:\n${menuTxt}` : ''}\n\nCau hoi: ${message}` },
    ],
  });
  const text = out.ok ? String(out.text || '').trim() : '';
  return text ? text.slice(0, 600) : fallback;
}

async function logPub(c, { contentIn, contentOut, ms }) {
  try {
    const tokens = Math.ceil((String(contentIn || '').length + String(contentOut || '').length) / 4);
    await c.run('INSERT INTO messages(customer_id,direction,content,channel) VALUES(?,?,?,?)', [null, 'in', String(contentIn).slice(0, 1000), 'public']);
    await c.run('INSERT INTO messages(customer_id,direction,content,channel) VALUES(?,?,?,?)', [null, 'out', `${String(contentOut).slice(0, 1000)} [latency=${ms}ms tokens~${tokens}]`, 'public']);
  } catch (logErr) { try { require('../logger').warn('logPub fail', { msg: String((logErr && logErr.message) || logErr).slice(0, 200) }); } catch (e2) { void e2; } }
}

module.exports = { publicChatReply, ragPublic, guardPublic, loadPublicChunks, normContact, sameContact, statusLabel, composePublicAnswer, llmEnabled };
