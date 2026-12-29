const fs = require('fs');
const path = require('path');
// Phase 0.5: ten file log theo ngay VN (khong lech 1 ngay 00:00-07:00).
// PHASE 1A: dung Time truc tiep — khong require('./db') o top-level de tranh
// circular dependency (db -> errors -> logger -> db) lam todayVN undefined.
const Time = require('./time');
function todayVN() { return Time.businessDayVN(new Date(), 0); }

const LOG_DIR = path.join(__dirname, '..', '..', 'logs');

function ensureDir() {
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (dirErr) { void dirErr; /* best-effort: thu muc log khong bat buoc */ }
}

/**
 * Phase 6 (OPS-04): moi dong log co `request_id` de truy vet 1 request
 * xuyen suott (frontend -> nginx -> backend -> agent).
 * `req.requestId` duoc gan boi `applySecurity` (src/common/security.js).
 * Log goi trong request nen dung `AsyncLocalStorage` de khong phai truyen
 * requestId moi noi.
 */
const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();

/** Bat context request (goi trong middleware). */
function withRequest(req, fn) {
  return als.run(req && req.requestId ? req.requestId : null, fn);
}

/** request_id hien tai (null neu ngoai request context). */
function currentRequestId() {
  const v = als.getStore();
  return v || null;
}

/**
 * REDACT PII — lop bao ve TU DONG o tang log.
 *
 * Vi sao can: quy tac "khong log PII" chi duoc giu bang ky luat con nguoi.
 * Chi can mot dong `logger.warn('lookup fail', { contact })` la so dien thoai
 * khach nam vinh vien trong file log (va trong log aggregator/SIEM), khong the
 * xoa duoc. Ham nay bao dam du nguoi viet co truyen PII thi cung bi che.
 *
 * Che giu NGU CANH debug: van biet co truong do, chi khong doc duoc gia tri.
 */
const PII_KEYS = /^(contact|phone|phone_number|email|address|full_name|name_customer|password|new_password|old_password|token|access_token|refresh_token|lookup_token|x_lookup_token|authorization|cookie|secret|api_key|otp)$/i;
// Gia tri trong noi dung (vd message loi co SDT) — che chuoi giong SĐT/email.
//
// Rang buoc de KHONG che nham ma nghiep vu (rat pho bien trong log:
// "TCK-0001234567", "POA7-1797074075292"):
//   1. Phan SĐT PHAI ket thuc bang chu so (`(?:[\s.-]?\d){9,10}`) — neu cho phep
//      ky tu phan cach o cuoi thi se an mat khoang trang cua cau van.
//   2. Ranh gioi tu TRUOC (`(?<![\w])`) — "DH0123456789" la ma don, khong phai SĐT.
//   3. Dau so PHAI hop le o VN: di dong 03/05/07/08/09, co dinh 02.
//      "0001234567" khong phai SĐT => khong che => log ma code van doc duoc.
const VN_MOBILE = '(?:0[35789]|\\+? ?84[35789])';
const VN_LANDLINE = '(?:02[0-9]|\\+? ?84 ?2[0-9])';
const PHONE_RE = new RegExp(`(?<![\\w])(?:${VN_MOBILE}(?:[\\s.-]?\\d){8}|${VN_LANDLINE}(?:[\\s.-]?\\d){8,9})`, 'g');
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

function maskValue(v) {
  if (v == null) return v;
  const s = String(v);
  if (s.length <= 4) return '***';
  // Giu dau + cuoi de doi chieu duoc khi can (vd 090***4567).
  return s.slice(0, 3) + '***' + s.slice(-2);
}

const PRIVATE_KEY = /^(?:.*proof|bank_ref|bank_account|payment_info|payment_details|card_number|cvv|prompt|fingerprint|password_hash|.*password|.*token|.*secret|otp(?:_hash)?|authorization|cookie|set_cookie|api_key|x_api_key|cust_access|cust_refresh|cust_csrf)$/i;
function redactText(text) {
  return text.slice(0,8192).replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi,'Bearer ***')
    .replace(/\b(postgres(?:ql)?:\/\/)[^/\s@]+@/gi,'$1***@')
    .replace(/\b(cookie|set-cookie|authorization)\s*:\s*[^\r\n]*/gi,'$1: ***')
    .replace(/(\b(?:[\w-]{0,64}(?:token|secret|password|proof)|api[_-]?key|bank_ref|otp|signature)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi,'$1***')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,'***')
    .replace(PHONE_RE,'***PHONE***').replace(EMAIL_RE,'***EMAIL***');
}
function redactMeta(meta, depth = 0) {
  if (depth > 6) return '[truncated]';
  if (typeof meta === 'bigint') return String(meta);
  if (meta instanceof Error) return { name:meta.name, code:redactText(String(meta.code || 'UNKNOWN')) };
  if (typeof meta === 'string') return redactText(meta);
  if (Array.isArray(meta)) return meta.slice(0,64).map(item => redactMeta(item, depth+1));
  if (!meta || typeof meta !== 'object') return meta;
  const out = {};
  for (const [k, v] of Object.entries(meta).slice(0,64)) {
    if (/^(?:headers|arguments|tool_args|provider_response|payload|__proto__|constructor|prototype)$/i.test(k)) { out[k] = '***'; continue; }
    if (PRIVATE_KEY.test(k.replace(/-/g,'_'))) { out[k] = '***'; continue; }
    if (PII_KEYS.test(k)) { out[k] = maskValue(v); continue; }
    if (typeof v === 'string') {
      // Che PII long trong chuoi (thong bao loi, query, ...).
      out[k] = redactText(v);
      continue;
    }
    out[k] = redactMeta(v, depth+1);
  }
  return out;
}

function line(level, msg, meta) {
  const ts = new Date().toISOString();
  const rid = (meta && meta.request_id) || currentRequestId();
  // Phase 6: request_id LUON present (null neu ngoai context) => de doc theo
  // 1 request ma khong can tien xu ly log.
  const ridPart = `[rid=${rid || '-'}]`;
  const safeMeta = redactMeta(meta);
  const m = (safeMeta && safeMeta.request_id !== undefined)
    ? Object.assign({}, safeMeta, { request_id: rid || null })
    : Object.assign({ request_id: rid || null }, safeMeta || {});
  // Message cung phai duoc che (co the chua SDT/email tu template string).
  const safeMsg = redactText(String(msg));
  return `[${ts}] [${level}] ${ridPart} ${safeMsg}` + (Object.keys(m).length ? ' ' + JSON.stringify(m) : '');
}
function append(lineStr) {
  ensureDir();
  const f = path.join(LOG_DIR, `app-${todayVN()}.log`);
  try { fs.appendFileSync(f, lineStr + '\n'); } catch (appendErr) { void appendErr; /* best-effort: ghi file log that bai khong duoc lam hong request */ }
}
function info(msg, meta) { const l = line('INFO', msg, meta); console.log(l); append(l); }
function warn(msg, meta) { const l = line('WARN', msg, meta); console.warn(l); append(l); }
function error(msg, meta) { const l = line('ERROR', msg, meta); console.error(l); append(l); }

const lag = require('node:perf_hooks').monitorEventLoopDelay({ resolution:50 });
lag.enable();
const bounds = [10,50,100,250,500,1000,2500,5000,15000];
const http = { requests:0, in_flight:0, aborted:0, duration_ms:0,
  responses:{ '2xx':0, '3xx':0, '4xx':0, '5xx':0, throttled:0 },
  latency_ms:Object.fromEntries([...bounds,'overflow'].map(key => [key,0])),
  checkout_failures:{ validation:0, authorization:0, conflict:0, throttled:0, infrastructure:0 } };
function httpMetrics() {
  const { rss, heapUsed } = process.memoryUsage();
  return { ...structuredClone(http), rss_bytes:rss, heap_used_bytes:heapUsed,
    event_loop_p99_ms:lag.count ? lag.percentile(99)/1e6 : null };
}
function measureRequest(req, res, next) {
  const start = performance.now();
  http.in_flight++;
  const closed = () => { http.aborted++; http.in_flight--; };
  res.once('close', closed);
  const checkout = req.method === 'POST' && req.path === '/api/public/orders';
  res.once('finish', () => {
    res.off('close', closed);
    http.in_flight--;
    http.requests++;
    const elapsed = Math.round(performance.now()-start);
    http.duration_ms += elapsed;
    http.latency_ms[bounds.find(max => elapsed <= max) ?? 'overflow']++;
    const code = res.statusCode;
    if (code >= 200 && code < 600) http.responses[Math.floor(code/100) + 'xx']++;
    if (code === 429) http.responses.throttled++;
    if (checkout && code >= 400) {
      const category = code >= 500 ? 'infrastructure' : code === 429 ? 'throttled'
        : code === 409 ? 'conflict' : [401,403].includes(code) ? 'authorization' : 'validation';
      http.checkout_failures[category]++;
    }
  });
  next();
}

module.exports = { measureRequest, httpMetrics, info, warn, error, withRequest, currentRequestId, als, redactMeta };
