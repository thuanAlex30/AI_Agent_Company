// public/limiters.js — limiter rieng cho API public storefront.
//
// SEC-03 (b): Storefront la website CONG KHAI. Moi khach truy cap tu cung IP
// (coffee shop wifi, mobile carrier NAT, van phong) se CHUNG 1 bucket -> het
// quota nham 429 cho tat ca khach. Vi vay:
//   1. KHONG dung chung bucket voi ERP noi bo (server.js bo qua apiLimiter
//      cho /api/public).
//   2. Key = IP + fingerprint do SERVER phat qua cookie httpOnly `pub_fp`.
//      KHONG dung User-Agent/Accept-Language: do la header client tu dat, doi
//      moi request la co bucket moi => bypass hoan toan (lo hong da sua).
//   3. Ngan sach rong hon API noi bo (trai nghiem cong khai, nhieu luot moi).
const rateLimit = require('express-rate-limit');
const { publicKey, ensurePublicFingerprint } = require('../common/security');

/**
 * Bo sung fingerprint truoc khi dem quota + tra 429 dung dinh dang API.
 * Hook `handler` cua express-rate-limit chi chay KHI vuot quota, nen dung
 * middleware rieng de phat cookie cho ca request binh thuong.
 */
function ensureFp(req, res, next) {
  ensurePublicFingerprint(req, res);
  next();
}

function makeKey(req) { return publicKey(req); }

const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false,
  keyGenerator: makeKey,
});
// Each route gets a separate store. Repricing cannot exhaust the write or recovery budget.
const checkoutLimit = max => rateLimit({
  windowMs: 15 * 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
  keyGenerator: makeKey,
});
const publicOrderLimiter = checkoutLimit(30);
const quoteLimiter = checkoutLimit(240);
const shippingLimiter = checkoutLimit(120);
const couponLimiter = checkoutLimit(60);
const reconcileLimiter = checkoutLimit(60);
const serviceRequestLimiter = checkoutLimit(30);
// Chat public: 10/5p.
const publicChatLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  keyGenerator: makeKey,
});
// Tra cuu don: 60/15p (giam tu 60 giu nguyen; day la cua do ma don).
const publicLookupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
  keyGenerator: makeKey,
});
// PAY-01 FIX v7: webhook co limiter RIENG, rong (Ngan Hang/aggregator gui don)
// — khong dung chung publicOrderLimiter.
const webhookLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false,
  keyGenerator: makeKey,
});

module.exports = {
  ensureFp, publicLimiter, publicOrderLimiter, publicChatLimiter, publicLookupLimiter, webhookLimiter,
  quoteLimiter, shippingLimiter, couponLimiter, reconcileLimiter, serviceRequestLimiter,
};
