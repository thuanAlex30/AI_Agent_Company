const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');

/**
 * SEC-03: proxy trust dung topology.
 *
 * Truoc day: app.set('trust proxy', 1) bat buon -> backend tin X-Forwarded-For
 * do CLIENT gui. Neu backend publish truc tiep ra internet (khong qua proxy
 * nao), attacker gia "X-Forwarded-For: 1.2.3.4" de moi request co IP khac
 * -> bypass rate-limit (SEC-PROXY-001).
 *
 * Quy tac moi:
 *   - Backend KHONG public truc tiep (docker-compose bind 127.0.0.1).
 *     Nginx/ERP/Storefront la proxy duy nhat.
 *   - TRUST_PROXY (env):
 *       'loopback' (mac dinh) — chi tin proxy o 127.0.0.1/::1
 *       '1' | <so>            — tin N hop proxy (chi khi co reverse proxy that)
 *       'false'               — khong tin proxy nao (direct internet)
 *   - Rate-limit key: luon lay IP "hop cuoi" ma server tin, KHONG lay thang
 *     tu X-Forwarded-For raw.
 */
function resolveTrustProxy() {
  const raw = String(process.env.TRUST_PROXY || 'loopback').trim().toLowerCase();
  if (raw === 'false' || raw === '0' || raw === 'none') return false;
  if (raw === 'true' || raw === '1') return 1;
  if (raw === 'loopback') return 'loopback';
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) return n;
  // PHASE 3 (B6): cho phep CIDR / danh sach proxy tin duoc
  // (vd '172.16.0.0/12' cho docker network, hoac '10.0.0.0/8,127.0.0.1').
  // Express chap nhan chuoi nay truc tiep (proxy-addr parse).
  if (/^[0-9a-f.:\/,\s-]+$/i.test(raw) && raw.includes('/')) return raw;
  return 'loopback';
}

function applySecurity(app) {
  app.set('trust proxy', resolveTrustProxy());
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], objectSrc: ["'none'"] } } }));
  const whitelist = (process.env.CORS_ORIGIN || 'http://localhost:3000').split(',').map(s => s.trim());
  app.use(cors({ origin: (origin, cb) => {
    if (!origin || whitelist.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  credentials: true,
  // HEADER TUY BIEN cho tra cuu don: X-Contact / X-Lookup-Token.
  // Phai khai bao o day, neu khong preflight cua trinh duyet se chan request
  // (header la loi giai phap de KHONG dua PII vao query string).
  allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'Idempotency-Key', 'X-Contact', 'X-Lookup-Token'],
  exposedHeaders: ['X-Request-Id', 'X-Total-Count', 'X-Limit', 'X-Offset', 'Retry-After'],
  }));
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    if (req.headers.authorization || req.cookies?.access_token || req.cookies?.cust_access ||
        req.path.startsWith('/api/auth/') || req.path.startsWith('/api/public/customer/') ||
        req.path.startsWith('/api/public/orders')) res.setHeader('Cache-Control','private, no-store');
    next();
  });
}

// Rate-limit key: IP da qua proxy-trust cua Express (req.ip).
// KHONG dung x-forwarded-for raw (client gia duoc).
function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

// --- SEC-03 (b) + UX storefront ---------------------------------------------
// Storefront la website CONG KHAI: nhieu khach chung 1 IP (wifi quan cafe,
// carrier NAT) se chung bucket -> 429 oan cho tat ca.
//
// LOI CU (da sua): bucket duoc tach theo User-Agent + Accept-Language. Day la
// LO HONG THAT: attacker chi can doi `User-Agent` moi request la co bucket moi
// => bypass rate-limit hoan toan, va khong ton tai "danh tinh" nao ca.
//
// CACH DUNG: bucket = IP (khong the gia) + mot fingerprint NGAU NHIEN do SERVER
// phat hanh qua cookie `pub_fp` (httpOnly, SameSite=Lax). Attacker doi UA
// khong doi duoc bucket; xoa cookie thi nhan fingerprint moi nhung van bi chan
// boi bucket IP. Ket hop 2 tang nay moi chan duoc ca 2 kieu tan cong.
const PUB_FP_COOKIE = 'pub_fp';
function clientSignature(req) {
  // 1) Fingerprint do server phat (cookie httpOnly — client JS khong doc duoc,
  //    nhung trinh duyet tu gui lai). Khong tin header do client tu dat.
  const fromCookie = String((req.cookies && req.cookies[PUB_FP_COOKIE]) || '').trim();
  if (/^[a-f0-9]{16,64}$/i.test(fromCookie)) return 'fp:' + fromCookie;
  // 2) Chua co cookie => dung bucket IP-only (khong dung UA lam "danh tinh").
  return 'iponly';
}
/** Phat fingerprint cho client chua co (goi trong middleware public limiter). */
function ensurePublicFingerprint(req, res) {
  const cur = String((req.cookies && req.cookies[PUB_FP_COOKIE]) || '').trim();
  if (/^[a-f0-9]{16,64}$/i.test(cur)) return cur;
  const fresh = crypto.randomBytes(16).toString('hex');
  try {
    res.cookie(PUB_FP_COOKIE, fresh, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 30 * 24 * 3600 * 1000,
      path: '/',
    });
  } catch { /* khong co cookie-parser => bo qua, van dung bucket IP */ }
  return fresh;
}

function publicKey(req) {
  return clientIp(req) + ':' + clientSignature(req);
}

// PHASE 2 (B10): mot ham parseBearer duy nhat — dung chung cho csrfGuard
// va authenticate (cung regex, cung phan biet hoa/thuong).
// Chap nhan "Bearer <token>" (hoa B), tu choi bien the hoa/thuong khac.
function parseBearer(authHeader) {
  const h = String(authHeader || '');
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) return '';
  const tok = m[1].trim();
  return tok || '';
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => clientIp(req),
  // PHASE 2 (B5): login dung khong tinh quota (chong khoa user that).
  skipSuccessfulRequests: true,
});
// ERP noi bo: 300 req / 15p / IP (nho).
// BO SUNG (SEC-03 b): KHONG ap cho /api/public — storefront public co
// limiter rieng trong `public/limiters.js` (va bucket rieng cho khach
// dung chung wifi/NAT). Neu ap ca 2, storefront het quota ERP truoc.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false,
  // Health checks keep their own bounded quota even when an ERP burst
  // exhausts the shared IP budget. Only exact, read-only probes qualify.
  keyGenerator: (req) => {
    const path = req.originalUrl.split('?')[0];
    const probe = ['GET','HEAD'].includes(req.method) && ['/api/health','/api/ready'].includes(path);
    return probe ? 'probe:' + clientIp(req) : clientIp(req);
  },
  skip: (req) => String(req.originalUrl || '').startsWith('/api/public'),
});
// API public storefront (dung o server.js truoc public/limiters.js): bucket
// rieng + khoa theo IP + fingerprint do SERVER phat (khong theo User-Agent —
// header do client tu dat nen doi duoc de bypass).
const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => publicKey(req),
  // Phat cookie fingerprint truoc khi dem quota, de cac request sau cua cung
  // trinh duyet vao dung 1 bucket (va khong bi tach bucket khi doi UA).
  handler: (req, res, next, options) => {
    ensurePublicFingerprint(req, res);
    res.status(options.statusCode).json({
      ok: false,
      error: { code: 'RATE_LIMITED', message: 'Qua nhieu yeu cau, vui long thu lai sau' },
    });
  },
});
const chatLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => clientIp(req),
});

// PHASE 2 (B5): store dung chung cho multi-instance.
// Mac dinh memory; neu NODE_ENV=production ma khong cau hinh RATE_LIMIT_STORE
// (redis/pg) thi ghi canh bao (khong fail de tranh pha deploy hien tai).
const RATE_LIMIT_STORE = String(process.env.RATE_LIMIT_STORE || 'memory').toLowerCase();
if (process.env.NODE_ENV === 'production' && RATE_LIMIT_STORE === 'memory') {
  try { require('./logger').warn('RATE_LIMIT_STORE=memory o production (multi-instance se khong share quota)'); } catch { /* bo qua */ }
}

// --- Phase 2 (P1-14): rate-limit rieng cho refresh ---------------------------
// Refresh la endpoint nhay cam: attacker co refresh token bi lo (hoac token
// cu bi replay) se spam /api/auth/refresh de thu xoay vong lien tuc.
// 10 req / 15 phút / IP.
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => clientIp(req),
});

// PHASE 2 (B9): rate-limit rieng cho doi mat khau (chong brute-force old_password).
const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => clientIp(req),
});

// --- Phase 2 (P1-15): rate-limit theo USERNAME cho login ---------------------
// Chi khoa theo IP thi attacker co nhieu IP (botnet/proxy) van brute-force
// duoc 1 tai khoan. Khoa them theo username -> chan concentrated brute-force.
const loginUserLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => {
    const u = String((req.body && req.body.username) || '').trim().toLowerCase().slice(0, 64);
    return 'u:' + (u || 'unknown');
  },
  skipSuccessfulRequests: true,
});

// ---------------------------------------------------------------------------
// Phase 2 (P1-16): CSRF guard (double-submit cookie).
//
// Backend dung httpOnly cookie cho access/refresh token. SameSite=Lax chan
// cross-site POST o tang trinh duyet, NHUNG khong phu la 100% (vd: subdomain
// cung-site, trinh duyet cu, reverse proxy dung lai domain). => them double
// -submit cookie: FE doc cookie `csrf_token` (KHONG httpOnly) va gui header
// `X-CSRF-Token`; backend so sanh.
//
// EXEMPT (khong yeu cau CSRF):
//   - GET/HEAD/OPTIONS (khong phai mutation)
//   - /api/public/* (webhook, storefront, khong dung cookie session)
//   - /api/auth/login, /api/auth/refresh (chua co session)
//   - request co Authorization: Bearer (khong dung cookie)
// ---------------------------------------------------------------------------
const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// PHASE 2 (B4): /api/auth/refresh BAT BUOC CSRF (chua co session nhung da co
// cookie refresh sau login) — bo khoi EXEMPT. Chi login duoc mien.
// Kich hoat tai khoan: nguoi dung CHUA co phien, bao ve bang token mot lan
// (giong login) => CSRF khong ap dung.
const CSRF_EXEMPT_PATHS = [/^\/api\/public\//, /^\/api\/auth\/login$/, /^\/api\/auth\/activate$/];

// CSRF_ENABLED=0 tat guard (chi dung cho test/tool CLI).
// Production BAT BUOC bat: fail-fast neu production tat.
const CSRF_ENABLED = (process.env.CSRF_ENABLED || '1') !== '0';
if (process.env.NODE_ENV === 'production' && !CSRF_ENABLED) {
  throw new Error('CSRF_ENABLED=0 khong duoc phep khi NODE_ENV=production (fail-fast)');
}

function csrfGuard(req, res, next) {
  if (!CSRF_ENABLED) return next();
  if (CSRF_SAFE_METHODS.has(req.method)) return next();
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  if (CSRF_EXEMPT_PATHS.some((re) => re.test(path))) return next();
  // Bearer token => khong phai cookie session => CSRF khong ap dung.
  // PHASE 2 (B10): dung chung parseBearer voi authenticate.
  const hasBearer = !!parseBearer(req.headers.authorization || '');
  // PHASE 2 (B4): che do Bearer chi cho client khong-trinh-duyet, bat bang co
  // ALLOW_BEARER=1 (mac dinh browser cookie => Bearer khong mien CSRF).
  // NODE_ENV=test: cho phep de test dung Bearer nhu client CLI.
  const bearerAllowed = (process.env.ALLOW_BEARER || '') === '1' || process.env.NODE_ENV === 'test';
  if (hasBearer && bearerAllowed && !req.cookies?.access_token && !req.cookies?.refresh_token) return next();

  const cookieToken = (req.cookies && req.cookies.csrf_token) || '';
  const headerToken = req.headers['x-csrf-token'] || '';
  // PHASE 2 (B4): neu request KHONG mang cookie phien (access/refresh) thi
  // khong co gi de CSRF bao ve (client CLI gui refresh token trong body).
  // Cookie trinh duyet tu gui kem moi request => van bi guard khi co phien.
  const hasSessionCookie = !!(req.cookies && (req.cookies.refresh_token || req.cookies.access_token));
  if (!hasSessionCookie && !cookieToken) return next();
  if (!cookieToken || !headerToken) {
    return next(new (require('./errors').AppError)('FORBIDDEN', 'Thieu CSRF token', 403));
  }
  // So sanh thoi gian hang (timing-safe) de khong lo thong tin qua timing.
  const a = Buffer.from(String(cookieToken));
  const b = Buffer.from(String(headerToken));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(new (require('./errors').AppError)('FORBIDDEN', 'CSRF token khong hop le', 403));
  }
  return next();
}

/** Sinh CSRF token ngau nhien (hex 32 bytes). */
function newCsrfToken() { return crypto.randomBytes(32).toString('hex'); }

module.exports = {
  applySecurity, loginLimiter, apiLimiter, publicLimiter, chatLimiter,
  refreshLimiter, loginUserLimiter, changePasswordLimiter, csrfGuard, newCsrfToken, CSRF_ENABLED,
  CSRF_EXEMPT_PATHS, RATE_LIMIT_STORE,
  parseBearer, clientIp, clientSignature, publicKey, resolveTrustProxy, ensurePublicFingerprint,
};
