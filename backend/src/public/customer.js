// public/customer.js — API TAI KHOAN KHACH HANG (B2C) tren storefront.
//
// Namespace RIENG `/api/public/customer/*`:
//   - Khong dung chung middleware voi ERP noi bo (`authenticate` cua nhan vien).
//   - Token khach hang duoc ky bang secret RIENG (xem customer-iam.js) nen
//     khong the dung de goi API noi bo, va token nhan vien khong the dung o day.
//   - Cookie `cust_*` tach khoi cookie phien nhan vien (`access_token`/`refresh_token`).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { ok, fail, AppError } = require('../common/errors');
const { publicKey, clientIp } = require('../common/security');
const iam = require('./customer-iam');

const router = express.Router();
router.use(express.json({ limit: '100kb' }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => clientIp(req) + ':' + publicKey(req),
});
const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => clientIp(req) + ':' + publicKey(req),
});
const meLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => publicKey(req),
});

// --- Cookie -----------------------------------------------------------------
// httpOnly cho access/refresh; csrf_token thi JS phai doc duoc (double submit).
function secureFlag() {
  const v = process.env.COOKIE_SECURE;
  if (v === undefined || v === '') return process.env.NODE_ENV === 'production';
  return !(v === '0' || String(v).toLowerCase() === 'false');
}
function baseCookie(maxAge) {
  const ss = String(process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
  return {
    httpOnly: true, secure: secureFlag(), path: '/', maxAge,
    sameSite: ss === 'strict' ? 'strict' : ss === 'none' ? 'none' : 'lax',
  };
}
const ACCESS_MS = 30 * 60 * 1000;
const REFRESH_MS = iam.REFRESH_DAYS * 86400000;
const CSRF_MS = REFRESH_MS;

function issueSession(res, { access, refresh }) {
  res.cookie('cust_access', access, baseCookie(ACCESS_MS));
  res.cookie('cust_refresh', refresh, baseCookie(REFRESH_MS));
  const csrf = require('crypto').randomBytes(32).toString('hex');
  res.cookie('cust_csrf', csrf, { ...baseCookie(CSRF_MS), httpOnly: false });
  return csrf;
}
function clearSession(res) {
  const o = baseCookie(0);
  res.clearCookie('cust_access', o);
  res.clearCookie('cust_refresh', o);
  res.clearCookie('cust_csrf', { ...o, httpOnly: false });
}
function wantsBodyToken() {
  return (process.env.ALLOW_BEARER || '') === '1' || process.env.NODE_ENV === 'test';
}
function sessionBody(s, csrf) {
  // Mac dinh (trinh duyet): CHI tra account + csrf, token nam trong cookie httpOnly.
  if (wantsBodyToken()) return { ...s, csrf_token: csrf };
  return { account: s.account, csrf_token: csrf };
}

// --- Dang ky / dang nhap -----------------------------------------------------
router.post('/register', authLimiter, iam.customerCsrf, async (req, res) => {
  try {
    const out = await iam.register(req.body || {}, req);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/login', authLimiter, iam.customerCsrf, async (req, res) => {
  try {
    const body = req.body || {};
    const s = await iam.login({ email: body.email, password: body.password }, req);
    const csrf = issueSession(res, s);
    return ok(res, sessionBody(s, csrf));
  } catch (e) { return fail(res, e); }
});

router.post('/refresh', authLimiter, iam.customerCsrf, async (req, res) => {
  try {
    const t = (req.body && req.body.refresh) || (req.cookies && req.cookies.cust_refresh);
    const s = await iam.refresh(t, req);
    const csrf = issueSession(res, s);
    return ok(res, sessionBody(s, csrf));
  } catch (e) { return fail(res, e); }
});

router.post('/logout', iam.customerCsrf, async (req, res) => {
  try {
    const t = (req.body && req.body.refresh) || (req.cookies && req.cookies.cust_refresh);
    const out = await iam.logout(t);
    clearSession(res);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/logout-all', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try {
    const out = await iam.logoutAll(req.customer.id);
    clearSession(res);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// --- Mat khau ---------------------------------------------------------------
router.post('/forgot-password', resetLimiter, iam.customerCsrf, async (req, res) => {
  try {
    const out = await iam.requestPasswordReset((req.body || {}).email, req);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/reset-password', resetLimiter, iam.customerCsrf, async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.token) throw new AppError('VALIDATION', 'Thieu token dat lai mat khau', 400);
    const out = await iam.resetPassword(b.token, b.password);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

router.post('/change-password', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try {
    const b = req.body || {};
    const out = await iam.changePassword(req.customer.id, b.old_password, b.new_password);
    clearSession(res); // doi mat khau => moi phien bi thu hoi, phai dang nhap lai
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// --- Ho so ------------------------------------------------------------------
router.get('/me', meLimiter, iam.authenticateCustomer, async (req, res) => {
  try {
    const { get } = require('../common/db');
    const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [req.customer.id]);
    return ok(res, { account: iam.publicAccount(acc) });
  } catch (e) { return fail(res, e); }
});

router.patch('/me', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try {
    return ok(res, { account: await iam.updateProfile(req.customer.id, req.body || {}) });
  } catch (e) { return fail(res, e); }
});

// --- Dia chi ----------------------------------------------------------------
router.get('/addresses', meLimiter, iam.authenticateCustomer, async (req, res) => {
  try { return ok(res, { items: await iam.listAddresses(req.customer.id) }); }
  catch (e) { return fail(res, e); }
});
router.post('/addresses', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try { return ok(res, await iam.createAddress(req.customer.id, req.body || {})); }
  catch (e) { return fail(res, e); }
});
router.patch('/addresses/:id', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try { return ok(res, await iam.updateAddress(req.customer.id, req.params.id, req.body || {})); }
  catch (e) { return fail(res, e); }
});
router.delete('/addresses/:id', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try { return ok(res, await iam.deleteAddress(req.customer.id, req.params.id)); }
  catch (e) { return fail(res, e); }
});

// --- Don hang ---------------------------------------------------------------
router.get('/orders', meLimiter, iam.authenticateCustomer, async (req, res) => {
  try {
    const q = req.query || {};
    return ok(res, await iam.listOrders(req.customer.id, { limit: q.limit, offset: q.offset }));
  } catch (e) { return fail(res, e); }
});
router.get('/orders/:code', meLimiter, iam.authenticateCustomer, async (req, res) => {
  try { return ok(res, await iam.getOrder(req.customer.id, req.params.code)); }
  catch (e) { return fail(res, e); }
});
// Lien ket don guest da mua (can bang chung quyen so huu: lookup_token hoac lien he khop).
router.post('/orders/link', meLimiter, iam.authenticateCustomer, iam.customerCsrf, async (req, res) => {
  try {
    const b = req.body || {};
    return ok(res, await iam.linkOrder(req.customer.id, { code: b.code, lookup_token: b.lookup_token, contact: b.contact }));
  } catch (e) { return fail(res, e); }
});

module.exports = router;
module.exports.clearSession = clearSession;
