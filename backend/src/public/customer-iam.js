// public/customer-iam.js — IAM RIENG CUA KHACH HANG (B2C), TACH HOAN TOAN khoi IAM nhan vien.
//
// Khac biet cot loi so voi `common/auth.js`:
//   - Bang rieng: customer_accounts / customer_sessions / customer_addresses /
//     customer_password_resets. Khong dung `users` / `refresh_tokens`.
//   - KHONG co role noi bo. Khach hang khong bao gio mang role owner/ceo/cfo/
//     manager/accountant/warehouse/sales... Token mang `aud='customer'`.
//   - KHOA KY KHAC: secret khach hang duoc suy ra bang HMAC tu JWT_SECRET voi
//     mien rieng => access token cua khach KHONG THE verify duoc boi
//     `common/auth.verifyAccess` (va nguoc lai). Day la cach chan that su viec
//     dung token khach goi API noi bo ERP, khong chi dua vao `role`.
//   - Phien refresh chi luu HASH, xoay vong atomic, phat hien reuse.
'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { get, run, all, tx, insertedId, nowISO, toSqlDateTime, todayVN } = require('../common/db');
const { AppError } = require('../common/errors');
const Time = require('../common/time');

const AUDIENCE = 'customer';
const ACCESS_TTL = process.env.CUSTOMER_ACCESS_TTL || '30m';
const REFRESH_DAYS = Number(process.env.CUSTOMER_REFRESH_DAYS || 7);
const MAX_SESSIONS = Number(process.env.CUSTOMER_MAX_SESSIONS || 5);
const LOCK_THRESHOLD = Number(process.env.CUSTOMER_LOCK_THRESHOLD || 6);
const LOCK_MINUTES = Number(process.env.CUSTOMER_LOCK_MINUTES || 15);
const RESET_TTL_MINUTES = Number(process.env.CUSTOMER_RESET_TTL_MINUTES || 30);

function secret() {
  const cfg = require('../config');
  const base = (cfg && cfg.JWT_SECRET) || (process.env.NODE_ENV === 'test' ? 'test-secret-32-ky-tu-cho-ci-du-dai' : '');
  if (!base) throw new Error('[config] JWT_SECRET thieu (fail-fast)');
  // Mien rieng: HMAC voi nhan co dinh => khong bao gio trung secret cua nhan vien.
  return process.env.CUSTOMER_JWT_SECRET
    || crypto.createHmac('sha256', base).update('bizops:customer-iam:v1').digest('hex');
}
function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest('hex'); }

function isEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim()); }
function normalizePhoneVN(s) {
  let v = String(s || '').trim().replace(/[\s.\-()]/g, '');
  if (v.startsWith('+84')) v = '0' + v.slice(3);
  else if (/^84\d{9,10}$/.test(v)) v = '0' + v.slice(2);
  return v;
}
function isPhoneVN(s) { return /^0\d{9,10}$/.test(normalizePhoneVN(s)); }

/** Policy mat khau khach hang (>=8, co chu va so) — giong nhan vien nhung thong bao rieng. */
function checkPasswordPolicy(pw) {
  const s = String(pw || '');
  if (s.length < 8) throw new AppError('VALIDATION', 'Mat khau phai co it nhat 8 ky tu', 400, { fields: ['password'] });
  if (s.length > 128) throw new AppError('VALIDATION', 'Mat khau qua dai (toi da 128 ky tu)', 400, { fields: ['password'] });
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) {
    throw new AppError('VALIDATION', 'Mat khau phai co ca chu va so', 400, { fields: ['password'] });
  }
  return s;
}

function signAccess(acc) {
  return jwt.sign(
    {
      sub: acc.id, typ: 'customer', email: acc.email,
      // KHONG co `role` noi bo. Neu co, chi la nhan B2C khong co quyen gi trong ERP.
      jti: crypto.randomUUID(), av: Number(acc.auth_version || 1),
    },
    secret(),
    { expiresIn: ACCESS_TTL, algorithm: 'HS256', audience: AUDIENCE, issuer: 'bizops-storefront' }
  );
}

function verifyAccess(token) {
  return jwt.verify(String(token || ''), secret(), {
    algorithms: ['HS256'], audience: AUDIENCE, issuer: 'bizops-storefront',
  });
}

function publicAccount(a) {
  if (!a) return null;
  return {
    id: Number(a.id), email: a.email, name: a.name, phone: a.phone || null,
    email_verified: a.email_verified === true, phone_verified: a.phone_verified === true,
    marketing_opt_in: a.marketing_opt_in === true, status: a.status,
    created_at: a.created_at || null,
  };
}

/**
 * Dang ky tai khoan khach.
 * - Khong tiet lo email da ton tai: neu email da co, tra loi GIONG HET (khong tao).
 * - Khong tu dong dang nhap khi status != active.
 */
async function register({ email, password, name, phone = null, marketing_opt_in = false }, req = null) {
  const em = String(email || '').trim().toLowerCase();
  if (!isEmail(em)) throw new AppError('VALIDATION', 'Email chua dung', 400, { fields: ['email'] });
  const nm = String(name || '').trim().slice(0, 120);
  if (!nm) throw new AppError('VALIDATION', 'Vui long nhap ho ten', 400, { fields: ['name'] });
  const ph = phone ? normalizePhoneVN(phone) : null;
  if (ph && !isPhoneVN(ph)) throw new AppError('VALIDATION', 'So dien thoai chua dung. Vi du: 0901234567', 400, { fields: ['phone'] });
  checkPasswordPolicy(password);

  const exists = await get('SELECT id FROM customer_accounts WHERE lower(email)=?', [em]);
  if (exists) {
    // Thoi gian xu ly tuong duong (bcrypt) de khong phan biet duoc qua timing.
    await bcrypt.hash(String(password), 10);
    return { created: false, message: 'Neu email hop le, huong dan kich hoat da duoc gui.' };
  }
  const hash = await bcrypt.hash(String(password), 10);
  const SAME_AS_EXISTS = { created: false, message: 'Neu email hop le, huong dan kich hoat da duoc gui.' };
  let out;
  try {
    out = await tx(async (c) => {
      // Lien ket / tao ban ghi khach (customers) de don hang dung chung du lieu KH.
      let cust = ph ? await c.get('SELECT * FROM customers WHERE phone=?', [ph]) : null;
      if (!cust) cust = await c.get('SELECT * FROM customers WHERE lower(email)=?', [em]);
      if (!cust) {
        const code = require('../common/codes').newBusinessCode('KHW', 6);
        const r = await c.run(
          'INSERT INTO customers(code,name,phone,email,type) VALUES(?,?,?,?,?)',
          [code, nm, ph || null, em, 'retail']
        );
        const cid = insertedId(r, 'customers');
        const { setBusinessScope, resolveResourceDept } = require('../common/scope');
        const dept = await resolveResourceDept(c, 'customers', {});
        await setBusinessScope(c, 'customers', cid, dept);
        cust = await c.get('SELECT * FROM customers WHERE id=?', [cid]);
      }
      const ra = await c.run(
        `INSERT INTO customer_accounts(customer_id,email,phone,name,password_hash,status,marketing_opt_in)
         VALUES(?,?,?,?,?, 'active', ?)`,
        [cust.id, em, ph || null, nm, hash, marketing_opt_in === true]
      );
      return { id: insertedId(ra, 'customer_accounts'), customer_id: cust.id };
    });
  } catch (e) {
    // Dang ky DONG THOI cung email: unique index uq_customer_accounts_email
    // nem 23505. Tra loi GIONG HET truong hop email da ton tai (khong 500,
    // khong tiet lo). KHONG tao tai khoan trung va KHONG lien ket sai customer.
    if (!require('../common/db').isUniqueViolation(e)) throw e;
    await bcrypt.hash(String(password), 10); // can bang thoi gian
    return SAME_AS_EXISTS;
  }
  void req;
  return { created: true, id: out.id, message: 'Dang ky thanh cong' };
}

async function lockCheck(acc) {
  const lu = acc && acc.locked_until ? new Date(acc.locked_until) : null;
  if (lu && !isNaN(lu.getTime()) && lu > new Date()) {
    throw new AppError('AUTH', 'Tai khoan tam khoa, vui long thu lai sau', 401);
  }
  const st = String((acc && acc.status) || 'active');
  if (st !== 'active') {
    throw new AppError('AUTH', st === 'disabled' ? 'Tai khoan da bi vo hieu hoa' : 'Tai khoan khong o trang thai hoat dong', 401);
  }
}

async function createSession(acc, req) {
  const refresh = crypto.randomBytes(32).toString('hex');
  const ua = req ? String(req.headers['user-agent'] || '').slice(0, 200) : null;
  const ip = req ? String(req.ip || '').slice(0, 64) : null;
  const r = await run(
    `INSERT INTO customer_sessions(account_id,token_hash,expires_at,user_agent,ip,device_label,last_used_at)
     VALUES(?,?,?,?,?,?,?)`,
    [acc.id, hashToken(refresh), toSqlDateTime(new Date(Date.now() + REFRESH_DAYS * 86400000)), ua, ip,
      ua ? require('../common/auth').deviceLabel(ua) : null, nowISO()]
  );
  void r;
  // Gioi han so phien dong thoi: thu hoi phien CU NHAT.
  const rows = await all(
    'SELECT id FROM customer_sessions WHERE account_id=? AND revoked IS NOT TRUE ORDER BY created_at ASC, id ASC',
    [acc.id]
  );
  if (rows.length > MAX_SESSIONS) {
    const excess = rows.slice(0, rows.length - MAX_SESSIONS).map((x) => x.id);
    const ph = excess.map(() => '?').join(',');
    await run(`UPDATE customer_sessions SET revoked=TRUE, revoked_reason='session_limit' WHERE id IN (${ph})`, excess);
  }
  return { access: signAccess(acc), refresh };
}

async function login({ email, password }, req = null) {
  const em = String(email || '').trim().toLowerCase();
  const DUMMY = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8aQ8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8';
  const acc = em ? await get('SELECT * FROM customer_accounts WHERE lower(email)=?', [em]) : null;
  let okPwd = false;
  try { okPwd = await bcrypt.compare(String(password || ''), acc ? acc.password_hash : DUMMY); } catch { okPwd = false; }
  if (!acc || !okPwd) {
    if (acc) {
      const failed = Number(acc.failed_attempts || 0) + 1;
      if (failed >= LOCK_THRESHOLD) {
        await run('UPDATE customer_accounts SET failed_attempts=?, locked_until=? WHERE id=?',
          [0, toSqlDateTime(new Date(Date.now() + LOCK_MINUTES * 60000)), acc.id]);
      } else {
        await run('UPDATE customer_accounts SET failed_attempts=? WHERE id=?', [failed, acc.id]);
      }
    }
    throw new AppError('AUTH', 'Sai email hoac mat khau', 401);
  }
  await lockCheck(acc);
  await run('UPDATE customer_accounts SET failed_attempts=0, locked_until=NULL, last_login_at=? WHERE id=?', [nowISO(), acc.id]);
  const s = await createSession(acc, req);
  return { ...s, account: publicAccount(acc) };
}

/** Xoay vong refresh ATOMIC; reuse (token da rotate) => thu hoi toan bo phien. */
async function refresh(refreshToken, req = null) {
  if (!refreshToken) throw new AppError('AUTH', 'Phien da het han', 401);
  const h = hashToken(refreshToken);
  const row = await get('SELECT * FROM customer_sessions WHERE token_hash=?', [h]);
  if (!row) throw new AppError('AUTH', 'Phien da het han', 401);
  const revoked = row.revoked === true || row.revoked === 1;
  if (revoked) {
    if (String(row.revoked_reason || '') === 'rotated') {
      // Phat hien reuse: thu hoi TAT CA phien (ghi NGOAI transaction, khong rollback).
      await run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='reuse' WHERE account_id=? AND revoked IS NOT TRUE", [row.account_id]);
      try {
        await run('INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
          ['customer:' + row.account_id, 'security.customer_refresh_reuse', 'customer_sessions', row.id, null, JSON.stringify({ revoked_all: true })]);
      } catch { /* best-effort */ }
    }
    throw new AppError('AUTH', 'Phien da het han', 401);
  }
  if (Time.isExpired(row.expires_at, new Date())) {
    await run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='expired' WHERE id=?", [row.id]);
    throw new AppError('AUTH', 'Phien da het han', 401);
  }
  const out = await tx(async (c) => {
    const upd = await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='rotated' WHERE id=? AND revoked IS NOT TRUE", [row.id]);
    if (Number(upd?.changes || 0) !== 1) throw new AppError('AUTH', 'Phien da het han', 401);
    const acc = await c.get('SELECT * FROM customer_accounts WHERE id=?', [row.account_id]);
    if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
    await lockCheck(acc);
    const next = crypto.randomBytes(32).toString('hex');
    const ua = req ? String(req.headers['user-agent'] || '').slice(0, 200) : row.user_agent;
    await c.run(
      `INSERT INTO customer_sessions(account_id,token_hash,expires_at,user_agent,ip,device_label,rotated_from_id,last_used_at)
       VALUES(?,?,?,?,?,?,?,?)`,
      [acc.id, hashToken(next), toSqlDateTime(new Date(Date.now() + REFRESH_DAYS * 86400000)),
        ua, req ? String(req.ip || '').slice(0, 64) : row.ip, row.device_label, row.id, nowISO()]
    );
    return { access: signAccess(acc), refresh: next, account: publicAccount(acc) };
  });
  return out;
}

async function logout(refreshToken) {
  if (!refreshToken) return { revoked: false };
  await run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='logout' WHERE token_hash=?", [hashToken(refreshToken)]);
  return { revoked: true };
}

async function logoutAll(accountId) {
  const r = await run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='logout_all' WHERE account_id=? AND revoked IS NOT TRUE", [accountId]);
  return { revoked: true, changes: Number(r?.changes || 0) };
}

/**
 * Middleware xac thuc KHACH HANG (KHONG dung cho nhan vien).
 * Fail-closed: token sai/het han => 401. Tai khoan bi khoa => 401.
 */
async function authenticateCustomer(req, res, next) {
  try {
    const bearer = require('../common/security').parseBearer(req.headers.authorization || '');
    const token = bearer || (req.cookies && req.cookies.cust_access) || '';
    if (!token) throw new AppError('AUTH', 'Ban can dang nhap', 401);
    let p;
    try { p = verifyAccess(token); } catch { throw new AppError('AUTH', 'Phien da het han, vui long dang nhap lai', 401); }
    if (!p || p.typ !== 'customer') throw new AppError('AUTH', 'Token khong hop le', 401);
    const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [p.sub]);
    if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
    await lockCheck(acc);
    if (Number(p.av) !== Number(acc.auth_version || 1)) throw new AppError('AUTH', 'Phien da het han, vui long dang nhap lai', 401);
    req.customer = { id: Number(acc.id), email: acc.email, name: acc.name, customer_id: Number(acc.customer_id) };
    return next();
  } catch (e) { return next(e); }
}

/**
 * CSRF cho mutation cua khach: double-submit cookie (cust_csrf doc duoc boi JS
 * + header X-CSRF-Token). Mien khi dung Authorization: Bearer (khong cookie).
 * LY DO: /api/public/* duoc mien csrfGuard toan cuc (vi truoc day khong cookie
 * phien), nhung IAM khach hang CO cookie => phai bao ve rieng tai day.
 */
function customerCsrf(req, res, next) {
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(String(req.method || '').toUpperCase());
  if (safe) return next();
  const bearer = require('../common/security').parseBearer(req.headers.authorization || '');
  if (bearer) return next();
  const cookieToken = (req.cookies && req.cookies.cust_csrf) || '';
  const headerToken = req.headers['x-csrf-token'] || '';
  if (!cookieToken && !headerToken) {
    // Khong co phien cookie nao duoc gui => khong co gi de CSRF bao ve
    // (client la ung dung khac, khong tu gui cookie cua trinh duyet).
    const hasSession = req.cookies && (req.cookies.cust_refresh || req.cookies.cust_access);
    if (!hasSession) return next();
  }
  if (!cookieToken || !headerToken) return next(new AppError('FORBIDDEN', 'Thieu CSRF token', 403));
  const a = Buffer.from(String(cookieToken));
  const b = Buffer.from(String(headerToken));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return next(new AppError('FORBIDDEN', 'CSRF token khong hop le', 403));
  }
  return next();
}

/**
 * Xac thuc TUY CHON (guest checkout van chay): tra ve tai khoan khach neu token
 * hop le DAY DU, nguoc lai tra null.
 *
 * Vi sao phai kiem tra lai DB chu khong chi verify chu ky:
 *   - aud/iss do verifyAccess kiem tra (jwt.verify voi audience+issuer).
 *   - auth_version phai khop: doi mat khau => access token cu chet ngay.
 *   - status/locked_until phai con hoat dong.
 * Khong bao gio tin customer_account_id tu body.
 */
async function optionalCustomer(req) {
  try {
    const bearer = require('../common/security').parseBearer(req.headers.authorization || '');
    const tok = bearer || (req.cookies && req.cookies.cust_access) || '';
    if (!tok) return null;
    const p = verifyAccess(tok);
    if (!p || p.typ !== 'customer' || !p.sub) return null;
    const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [p.sub]);
    if (!acc) return null;
    try { await lockCheck(acc); } catch { return null; }
    if (Number(p.av) !== Number(acc.auth_version || 1)) return null;
    return { id: Number(acc.id), customer_id: Number(acc.customer_id) };
  } catch { return null; }
}

async function changePassword(accountId, oldPassword, newPassword) {
  const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]);
  if (!acc) throw new AppError('NOT_FOUND', 'Khong tim thay tai khoan', 404);
  const okOld = await bcrypt.compare(String(oldPassword || ''), acc.password_hash);
  if (!okOld) throw new AppError('AUTH', 'Mat khau hien tai khong dung', 401);
  const pw = checkPasswordPolicy(newPassword);
  if (await bcrypt.compare(pw, acc.password_hash)) throw new AppError('VALIDATION', 'Mat khau moi khong duoc trung mat khau cu', 400);
  const hash = await bcrypt.hash(pw, 10);
  await tx(async (c) => {
    await c.run('UPDATE customer_accounts SET password_hash=?, auth_version=COALESCE(auth_version,1)+1, failed_attempts=0, locked_until=NULL, updated_at=? WHERE id=?', [hash, nowISO(), acc.id]);
    await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='password_change' WHERE account_id=? AND revoked IS NOT TRUE", [acc.id]);
  });
  return { changed: true };
}

/**
 * Quen mat khau: LUON tra cung 1 thong bao (khong tiet lo email co ton tai).
 *
 * Gui lien ket THAT qua adapter `common/message-provider.js` (email, du phong SMS):
 *   - Chi luu HASH cua token, co TTL, dung 1 lan.
 *   - Khong log token (chi log ma ticket / ket qua kenh gui).
 *   - Chua cau hinh provider => KHONG tuyen bo da gui; mo ticket CSKH de nhan vien
 *     ho tro, va noi dung ticket KHONG chua manh token nao.
 *   - Gui that bai => vo hieu token vua tao (khong de token "mo coi" con song).
 * Token CHI tra ve khi NODE_ENV != production VA bat CUSTOMER_RESET_REVEAL=1.
 */
async function requestPasswordReset(email, req = null) {
  const GENERIC = { requested: true, message: 'Neu email da dang ky, huong dan dat lai mat khau se duoc gui.' };
  const em = String(email || '').trim().toLowerCase();
  if (!isEmail(em)) return GENERIC;
  const acc = await get('SELECT * FROM customer_accounts WHERE lower(email)=?', [em]);
  if (!acc) return GENERIC;
  // Chong lam dung: toi da 3 yeu cau / 30 phut / tai khoan.
  const recent = await get(
    "SELECT COUNT(*) AS n FROM customer_password_resets WHERE account_id=? AND created_at > (CURRENT_TIMESTAMP - INTERVAL '30 minutes')",
    [acc.id]
  );
  if (Number(recent?.n || 0) >= 3) return GENERIC;
  const mp = require('../common/message-provider');
  const raw = crypto.randomBytes(32).toString('hex');
  const tokHash = hashToken(raw);
  const ip = req ? String(req.ip || '').slice(0, 64) : null;
  await tx(async (c) => {
    await c.run('INSERT INTO customer_password_resets(account_id,token_hash,expires_at,ip) VALUES(?,?,?,?)',
      [acc.id, tokHash, toSqlDateTime(new Date(Date.now() + RESET_TTL_MINUTES * 60000)), ip]);
  });

  // Kenh gui: email neu co, khong thi SMS. Khong co kenh => khong gui duoc.
  const link = `${String(process.env.STOREFRONT_URL || 'http://localhost:5174').replace(/\/$/, '')}/tai-khoan/dat-lai-mat-khau?token=${encodeURIComponent(raw)}`
    + ` (het han sau ${RESET_TTL_MINUTES} phut)`;
  const text = `Dat lai mat khau BizOps: ${link}`;
  let delivered = { sent: false, channel: null, reason: 'not_configured' };
  if (mp.emailConfig().configured && acc.email) {
    delivered = await mp.sendEmail({ to: acc.email, subject: 'Dat lai mat khau tai khoan BizOps', text });
  }
  if (!delivered.sent && mp.smsConfig().configured && acc.phone) {
    delivered = await mp.sendSms({ to: acc.phone, text });
  }

  if (!delivered.sent) {
    // Khong gui duoc: XOA token vua tao (khong de ton tai token hop le ma khong ai nhan).
    await run('DELETE FROM customer_password_resets WHERE token_hash=? AND used_at IS NULL', [tokHash]);
    // Chuyen sang kenh ho tro nguoi that; KHONG dua token/manh token vao ticket.
    try {
      const hd = require('../modules/helpdesk/service');
      await tx(async (c) => hd.createTicket(c, {
        customer_id: acc.customer_id, category: 'policy_inquiry',
        subject: 'Yeu cau dat lai mat khau tai khoan khach hang',
        content: `Khach ${acc.email} yeu cau dat lai mat khau nhung kenh gui tu dong chua san sang (${String(delivered.reason || 'unknown')}). `
          + 'Xac minh quyen so huu qua dien thoai/email da dang ky roi gui lien ket dat lai thu cong. Khong ghi ma dat lai vao ticket.',
        priority: 'normal', actor: 'storefront',
      }));
    } catch { /* ticket loi khong duoc lam lo thong tin cho caller */ }
  }
  // Chi tra token cho dev khi tin THUC SU da gui duoc (khong dua token da vo hieu).
  const reveal = process.env.NODE_ENV !== 'production' && process.env.CUSTOMER_RESET_REVEAL === '1' && delivered.sent;
  return reveal ? { ...GENERIC, dev_reset_token: raw, delivery: delivered.channel || null } : GENERIC;
}

async function resetPassword(token, newPassword) {
  const h = hashToken(token);
  const row = await get('SELECT * FROM customer_password_resets WHERE token_hash=?', [h]);
  if (!row || row.used_at) throw new AppError('AUTH', 'Lien ket dat lai mat khau khong hop le hoac da dung', 400);
  if (Time.isExpired(row.expires_at, new Date())) throw new AppError('AUTH', 'Lien ket dat lai mat khau da het han', 400);
  const pw = checkPasswordPolicy(newPassword);
  const hash = await bcrypt.hash(pw, 10);
  await tx(async (c) => {
    const upd = await c.run('UPDATE customer_password_resets SET used_at=? WHERE id=? AND used_at IS NULL', [nowISO(), row.id]);
    if (Number(upd?.changes || 0) !== 1) throw new AppError('AUTH', 'Lien ket da duoc su dung', 400);
    await c.run('UPDATE customer_accounts SET password_hash=?, auth_version=COALESCE(auth_version,1)+1, failed_attempts=0, locked_until=NULL, updated_at=? WHERE id=?', [hash, nowISO(), row.account_id]);
    await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='password_reset' WHERE account_id=? AND revoked IS NOT TRUE", [row.account_id]);
  });
  return { reset: true };
}

// ---------------------------------------------------------------------------
// So dia chi
// ---------------------------------------------------------------------------
function cleanAddress(b = {}) {
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const out = {
    label: s(b.label, 40) || null,
    recipient_name: s(b.recipient_name || b.name, 120),
    phone: normalizePhoneVN(b.phone),
    address: s(b.address, 300),
    ward: s(b.ward, 80) || null,
    district: s(b.district, 80) || null,
    city: s(b.city, 80) || null,
  };
  if (!out.recipient_name) throw new AppError('VALIDATION', 'Thieu ten nguoi nhan', 400, { fields: ['recipient_name'] });
  if (!isPhoneVN(out.phone)) throw new AppError('VALIDATION', 'So dien thoai nguoi nhan chua dung', 400, { fields: ['phone'] });
  if (out.address.length < 5) throw new AppError('VALIDATION', 'Dia chi qua ngan', 400, { fields: ['address'] });
  return out;
}

async function listAddresses(accountId) {
  return all('SELECT * FROM customer_addresses WHERE account_id=? ORDER BY is_default DESC, id DESC', [accountId]);
}

async function createAddress(accountId, body) {
  const a = cleanAddress(body);
  return tx(async (c) => {
    const n = await c.get('SELECT COUNT(*) AS n FROM customer_addresses WHERE account_id=?', [accountId]);
    const isDefault = body.is_default === true || Number(n?.n || 0) === 0;
    if (isDefault) await c.run('UPDATE customer_addresses SET is_default=FALSE WHERE account_id=?', [accountId]);
    const r = await c.run(
      `INSERT INTO customer_addresses(account_id,label,recipient_name,phone,address,ward,district,city,is_default)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      [accountId, a.label, a.recipient_name, a.phone, a.address, a.ward, a.district, a.city, isDefault]
    );
    return c.get('SELECT * FROM customer_addresses WHERE id=?', [insertedId(r, 'customer_addresses')]);
  });
}

async function updateAddress(accountId, id, body) {
  const aid = Number(id);
  const own = await get('SELECT * FROM customer_addresses WHERE id=? AND account_id=?', [aid, accountId]);
  if (!own) throw new AppError('NOT_FOUND', 'Khong tim thay dia chi', 404);
  const a = cleanAddress({ ...own, ...body });
  return tx(async (c) => {
    const isDefault = body.is_default === true ? true : (body.is_default === false ? false : own.is_default === true);
    if (isDefault) await c.run('UPDATE customer_addresses SET is_default=FALSE WHERE account_id=?', [accountId]);
    await c.run(
      `UPDATE customer_addresses SET label=?, recipient_name=?, phone=?, address=?, ward=?, district=?, city=?, is_default=?, updated_at=?
        WHERE id=? AND account_id=?`,
      [a.label, a.recipient_name, a.phone, a.address, a.ward, a.district, a.city, isDefault, nowISO(), aid, accountId]
    );
    return c.get('SELECT * FROM customer_addresses WHERE id=?', [aid]);
  });
}

async function deleteAddress(accountId, id) {
  const aid = Number(id);
  const own = await get('SELECT * FROM customer_addresses WHERE id=? AND account_id=?', [aid, accountId]);
  if (!own) throw new AppError('NOT_FOUND', 'Khong tim thay dia chi', 404);
  await run('DELETE FROM customer_addresses WHERE id=? AND account_id=?', [aid, accountId]);
  if (own.is_default === true) {
    // Chon dia chi khac lam mac dinh (khong phai "lay ID vua ghi"): uu tien cai moi nhat.
    const next = await get('SELECT * FROM customer_addresses WHERE account_id=? ORDER BY is_default DESC, id DESC LIMIT 1', [accountId]);
    if (next) await run('UPDATE customer_addresses SET is_default=TRUE WHERE id=?', [next.id]);
  }
  return { deleted: true, id: aid };
}

async function updateProfile(accountId, body = {}) {
  const patch = {};
  if (body.name !== undefined) {
    const n = String(body.name || '').trim().slice(0, 120);
    if (!n) throw new AppError('VALIDATION', 'Ho ten khong duoc rong', 400, { fields: ['name'] });
    patch.name = n;
  }
  if (body.phone !== undefined) {
    const ph = body.phone ? normalizePhoneVN(body.phone) : null;
    if (ph && !isPhoneVN(ph)) throw new AppError('VALIDATION', 'So dien thoai chua dung', 400, { fields: ['phone'] });
    patch.phone = ph;
  }
  if (body.marketing_opt_in !== undefined) patch.marketing_opt_in = body.marketing_opt_in === true;
  const keys = Object.keys(patch);
  if (!keys.length) return publicAccount(await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]));
  const sets = keys.map((k) => `${k}=?`).join(', ');
  await run(`UPDATE customer_accounts SET ${sets}, updated_at=? WHERE id=?`, [...keys.map((k) => patch[k]), nowISO(), accountId]);
  return publicAccount(await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]));
}

/**
 * Lich su don cua CHINH khach: chi don gan customer_account_id.
 * Khong bao gio lo don cua khach khac (IDOR) va khong lo du lieu noi bo.
 */
async function listOrders(accountId, { limit = 20, offset = 0 } = {}) {
  const lim = Math.max(1, Math.min(50, Number(limit) || 20));
  const off = Math.max(0, Number(offset) || 0);
  const rows = await all(
    `SELECT id, code, amount, status, fulfillment_status, payment_status, pay_method, delivery_type,
            order_date, created_at, subtotal_amount, discount_amount, ship_fee, promo_code, shipping_method, customer_note
       FROM orders WHERE customer_account_id=? ORDER BY id DESC LIMIT ${lim} OFFSET ${off}`,
    [accountId]
  );
  const total = await get('SELECT COUNT(*) AS n FROM orders WHERE customer_account_id=?', [accountId]);
  return {
    items: rows.map((o) => ({
      id: Number(o.id), code: o.code, amount: Number(o.amount),
      status: o.status, fulfillment_status: o.fulfillment_status || null, payment_status: o.payment_status || null,
      pay_method: o.pay_method || null, delivery_type: o.delivery_type || null,
      order_date: o.order_date, created_at: o.created_at,
      subtotal: o.subtotal_amount == null ? null : Number(o.subtotal_amount),
      discount: Number(o.discount_amount || 0), ship_fee: Number(o.ship_fee || 0),
      promo_code: o.promo_code || null, shipping_method: o.shipping_method || null,
      note: o.customer_note || null,
    })),
    meta: { limit: lim, offset: off, total: Number(total?.n || 0) },
  };
}

/** Chi tiet 1 don cua CHINH khach (kiem tra quyen so huu o WHERE, khong o code). */
async function getOrder(accountId, code) {
  const c = String(code || '').trim().slice(0, 32);
  const o = await get('SELECT * FROM orders WHERE (code=? OR lookup_code=?) AND customer_account_id=?', [c, c, accountId]);
  if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don', 404);
  const items = await all(
    `SELECT oi.product_sku, oi.qty, oi.price, p.name, p.slug
       FROM order_items oi LEFT JOIN products p ON p.sku = oi.product_sku
      WHERE oi.order_id=? ORDER BY oi.id`,
    [o.id]
  );
  const ship = await get('SELECT carrier, tracking_code, status, ship_fee FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 1', [o.id]);
  const debts = await all("SELECT amount, paid, status FROM debts WHERE order_id=? AND type='receivable'", [o.id]);
  const paid = debts.reduce((s, d) => s + Number(d.paid || 0), 0);
  return {
    id: Number(o.id), code: o.code, amount: Number(o.amount),
    status: o.status, fulfillment_status: o.fulfillment_status || null, payment_status: o.payment_status || null,
    pay_method: o.pay_method || null, delivery_type: o.delivery_type || null,
    order_date: o.order_date, created_at: o.created_at,
    subtotal: o.subtotal_amount == null ? null : Number(o.subtotal_amount),
    discount: Number(o.discount_amount || 0), ship_fee: Number(o.ship_fee || 0),
    promo_code: o.promo_code || null, shipping_method: o.shipping_method || null,
    note: o.customer_note || null,
    paid, remain: Math.max(0, Number(o.amount) - paid),
    items: items.map((i) => ({ sku: i.product_sku, name: i.name || i.product_sku, slug: i.slug || null, qty: Number(i.qty), price: Number(i.price) })),
    shipment: ship ? { carrier: ship.carrier, tracking_code: ship.tracking_code, status: ship.status, ship_fee: Number(ship.ship_fee || 0) } : null,
  };
}

/**
 * Lien ket don GUEST vao tai khoan — CHI khi bang chung quyen so huu:
 *   - co lookup_token hop le (token phat luc dat hang), HOAC
 *   - ma don + thong tin lien he khop (cung co che tra cuu cong khai).
 * Don da thuoc khach KHAC => tu choi (khong chiem duoc don).
 */
async function linkOrder(accountId, { code, lookup_token = null, contact = null } = {}) {
  const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]);
  if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
  const c = String(code || '').trim().slice(0, 32);
  if (!c) throw new AppError('VALIDATION', 'Thieu ma don', 400);
  const o = await get('SELECT * FROM orders WHERE code=? OR lookup_code=?', [c, c]);
  const NOT_FOUND = new AppError('NOT_FOUND', 'Khong tim thay don hoac thong tin xac minh khong dung', 404);
  if (!o) return Promise.reject(NOT_FOUND);
  if (o.customer_account_id != null && Number(o.customer_account_id) !== Number(accountId)) {
    throw new AppError('FORBIDDEN', 'Don da thuoc mot tai khoan khac', 403);
  }
  let verified = false;
  const tok = String(lookup_token || '').trim();
  if (tok) {
    const h = hashToken(tok);
    // expires_at la TEXT voi 2 dinh dang (ISO-UTC va gio VN) => so sanh chuoi
    // trong SQL se sai. Doc ve roi so sanh thoi diem that bang Time.isExpired.
    const row = await get('SELECT id, expires_at FROM order_lookup_tokens WHERE order_id=? AND token_hash=?', [o.id, h]);
    if (row && !Time.isExpired(row.expires_at)) verified = true;
  }
  if (!verified && contact) {
    const cust = await get('SELECT phone, email FROM customers WHERE id=?', [o.customer_id]);
    const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '');
    const nc = norm(contact);
    const eq = (a, b) => a && b && crypto.timingSafeEqual(
      crypto.createHash('sha256').update(String(a)).digest(),
      crypto.createHash('sha256').update(String(b)).digest()
    );
    if (eq(nc, norm(cust && cust.phone)) || eq(nc, norm(cust && cust.email))) verified = true;
  }
  if (!verified) return Promise.reject(NOT_FOUND);
  await tx(async (c2) => {
    const upd = await c2.run('UPDATE orders SET customer_account_id=? WHERE id=? AND (customer_account_id IS NULL OR customer_account_id=?)',
      [accountId, o.id, accountId]);
    if (Number(upd?.changes || 0) !== 1) throw new AppError('CONFLICT', 'Don vua duoc lien ket boi tai khoan khac', 409);
    await c2.run('INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
      ['customer:' + accountId, 'link_order', 'orders', o.id, null, JSON.stringify({ code: o.code })]);
  });
  return { linked: true, code: o.code };
}

module.exports = {
  AUDIENCE, ACCESS_TTL, REFRESH_DAYS, MAX_SESSIONS,
  secret, verifyAccess, signAccess, hashToken,
  publicAccount, register, login, refresh, logout, logoutAll,
  authenticateCustomer, customerCsrf, optionalCustomer, changePassword,
  requestPasswordReset, resetPassword,
  listAddresses, createAddress, updateAddress, deleteAddress,
  updateProfile, listOrders, getOrder, linkOrder,
  checkPasswordPolicy, normalizePhoneVN, isPhoneVN, isEmail, todayVN,
};
