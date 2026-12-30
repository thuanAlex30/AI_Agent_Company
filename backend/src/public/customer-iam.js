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
const { get, run, all, tx, insertedId, nowISO, todayVN } = require('../common/db');
const { AppError } = require('../common/errors');
const Time = require('../common/time');

// Customer expiry columns are TIMESTAMPTZ. Always send an explicit offset.
const toSqlDateTime = date => date.toISOString();
const AUDIENCE = 'customer';
const ACCESS_TTL = process.env.CUSTOMER_ACCESS_TTL || '30m';
const REFRESH_DAYS = Number(process.env.CUSTOMER_REFRESH_DAYS || 7);
const MAX_SESSIONS = Number(process.env.CUSTOMER_MAX_SESSIONS || 5);
const LOCK_THRESHOLD = Number(process.env.CUSTOMER_LOCK_THRESHOLD || 6);
const LOCK_MINUTES = Number(process.env.CUSTOMER_LOCK_MINUTES || 15);
const RESET_TTL_MINUTES = Number(process.env.CUSTOMER_RESET_TTL_MINUTES || 30);
// OTP xac minh quyen so huu don guest truoc khi lien ket.
const LINK_OTP_TTL_MINUTES = Number(process.env.CUSTOMER_LINK_OTP_TTL_MINUTES || 10);
const LINK_OTP_MAX_ATTEMPTS = Number(process.env.CUSTOMER_LINK_OTP_MAX_ATTEMPTS || 5);
const LINK_OTP_MAX_PER_HOUR = Number(process.env.CUSTOMER_LINK_OTP_MAX_PER_HOUR || 5);
const VERIFY_TTL_MINUTES = Number(process.env.CUSTOMER_VERIFY_TTL_MINUTES || 1440);
// Hash bcrypt THAT (sinh 1 lan luc nap module, cost 10) dung khi email khong ton
// tai: phai ton dung thoi gian nhu khi co tai khoan, neu khong do timing la biet
// email nao da dang ky (account enumeration).
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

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

function signAccess(acc, family) {
  if (!family) throw new AppError('AUTH','Thiếu phiên khách hàng.',401);
  return jwt.sign(
    {
      sub: acc.id, typ: 'customer', sid:family,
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
      // Registration must not claim another person's CRM record by contact alone.
      const code = require('../common/codes').newBusinessCode('KHW', 6);
      const r = await c.run(
        'INSERT INTO customers(code,name,phone,email,type) VALUES(?,?,?,?,?)',
        [code, nm, ph || null, em, 'retail']
      );
      const cid = insertedId(r, 'customers');
      const { setBusinessScope, resolveResourceDept } = require('../common/scope');
      const dept = await resolveResourceDept(c, 'customers', {});
      await setBusinessScope(c, 'customers', cid, dept);
      const cust = { id: cid };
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

async function createSession(acc, req, c) {
  const family = crypto.randomUUID();
  const refresh = crypto.randomBytes(32).toString('hex');
  const ua = req ? String(req.headers['user-agent'] || '').slice(0,200) : null;
  const ip = req ? String(req.ip || '').slice(0,64) : null;
  await c.run(`INSERT INTO customer_sessions(account_id,token_hash,expires_at,user_agent,ip,device_label,session_family,last_used_at)
     VALUES(?,?,?,?,?,?,?,?)`,
    [acc.id,hashToken(refresh),toSqlDateTime(new Date(Date.now()+REFRESH_DAYS*86400000)),ua,ip,
      ua ? require('../common/auth').deviceLabel(ua) : null,family,nowISO()]);
  const rows = await c.query('SELECT id FROM customer_sessions WHERE account_id=? AND revoked IS NOT TRUE ORDER BY created_at ASC, id ASC',
    [acc.id]
  );
  if (rows.length > MAX_SESSIONS) {
    const excess = rows.slice(0, rows.length - MAX_SESSIONS).map((x) => x.id);
    const ph = excess.map(() => '?').join(',');
    await c.run(`UPDATE customer_sessions SET revoked=TRUE, revoked_reason='session_limit' WHERE id IN (${ph})`, excess);
  }
  return { access: signAccess(acc,family), refresh };
}

async function login({ email, password }, req = null) {
  const em = String(email || '').trim().toLowerCase();
  const acc = em ? await get('SELECT * FROM customer_accounts WHERE lower(email)=?', [em]) : null;
  let okPwd = false;
  // Thoi gian tuong duong khi email khong ton tai: so sanh voi hash THAT.
  // (Hash gia viet tay truoc day chi dai 58 ky tu -> bcrypt tu choi ngay ~0ms,
  // trong khi email co that ton ~70ms => do thoi gian la biet email da dang ky.)
  try { okPwd = await bcrypt.compare(String(password || ''), acc ? acc.password_hash : DUMMY_HASH); } catch { okPwd = false; }
  if (!acc || !okPwd) {
    if (acc) {
      await tx(async c => {
        const current = await c.lock('SELECT failed_attempts,locked_until,password_hash FROM customer_accounts WHERE id=?', [acc.id]);
        if (!current || current.password_hash !== acc.password_hash || new Date(current.locked_until) > new Date()) return;
        const failed = Number(current.failed_attempts) + 1;
        if (failed >= LOCK_THRESHOLD) {
          await c.run('UPDATE customer_accounts SET failed_attempts=0, locked_until=?, auth_version=auth_version+1 WHERE id=?',
            [toSqlDateTime(new Date(Date.now() + LOCK_MINUTES * 60000)), acc.id]);
          await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='locked' WHERE account_id=? AND revoked IS NOT TRUE", [acc.id]);
        } else {
          await c.run('UPDATE customer_accounts SET failed_attempts=? WHERE id=?', [failed, acc.id]);
        }
      });
    }
    throw new AppError('AUTH', 'Sai email hoac mat khau', 401);
  }
  return tx(async c => {
    const current = await c.lock('SELECT * FROM customer_accounts WHERE id=?',[acc.id]);
    if (!current || current.password_hash !== acc.password_hash || current.auth_version !== acc.auth_version)
      throw new AppError('AUTH','Tài khoản đã thay đổi.',401);
    await lockCheck(current);
    await c.run('UPDATE customer_accounts SET failed_attempts=0, locked_until=NULL, last_login_at=? WHERE id=?', [nowISO(),acc.id]);
    return { ...await createSession(current,req,c), account:publicAccount(current) };
  });
}

// No sibling sessions. Commit revocation before reporting replay to the caller.
async function refresh(refreshToken, req = null) {
  if (typeof refreshToken !== 'string' || !/^[0-9a-f]{64}$/.test(refreshToken)) throw new AppError('AUTH', 'Phien da het han', 401);
  const h = hashToken(refreshToken);
  const pre = await get('SELECT id, account_id FROM customer_sessions WHERE token_hash=?', [h]);
  if (!pre) throw new AppError('AUTH', 'Phien da het han', 401);
  const ua = req ? String(req.headers['user-agent'] || '').slice(0, 200) : null;
  const ip = req ? String(req.ip || '').slice(0, 64) : null;

  const out = await tx(async (c) => {
    // 1) Khoa TAI KHOAN truoc (thu tu co dinh) ...
    const acc = await c.lock('SELECT * FROM customer_accounts WHERE id=?', [pre.account_id]);
    if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
    // 2) ... roi khoa DONG PHIEN: moi request tren cung token phai xep hang.
    const row = await c.lock('SELECT * FROM customer_sessions WHERE id=?', [pre.id]);
    if (!row) throw new AppError('AUTH', 'Phien da het han', 401);
    await lockCheck(acc);

    if (row.revoked === true || row.revoked === 1) {
      if (String(row.revoked_reason || '') !== 'rotated') {
        throw new AppError('AUTH', 'Phien da het han', 401);
      }
      await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='reuse' WHERE account_id=? AND revoked IS NOT TRUE", [acc.id]);
      await c.run('INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
        ['customer:' + acc.id, 'security.customer_refresh_reuse', 'customer_sessions', row.id, null, JSON.stringify({ revoked_all: true })]);
      return { reuse: true };
    }

    if (Time.isExpired(row.expires_at, new Date())) {
      await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='expired' WHERE id=? AND revoked IS NOT TRUE", [row.id]);
      return { expired:true };
    }

    const family = row.session_family || crypto.randomUUID();
    const next = crypto.randomBytes(32).toString('hex');
    const upd = await c.run(
      "UPDATE customer_sessions SET revoked=TRUE, revoked_reason='rotated', rotated_at=CURRENT_TIMESTAMP, last_used_at=? WHERE id=? AND revoked IS NOT TRUE",
      [nowISO(), row.id]
    );
    if (Number(upd?.changes || 0) !== 1) throw new AppError('AUTH', 'Phien da het han', 401);
    const nr = await c.run(
      `INSERT INTO customer_sessions(account_id,token_hash,expires_at,user_agent,ip,device_label,rotated_from_id,last_used_at,session_family)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      [acc.id, hashToken(next), toSqlDateTime(new Date(Date.now() + REFRESH_DAYS * 86400000)),
        ua || row.user_agent, ip || row.ip, row.device_label, row.id, nowISO(), family]
    );
    await c.run('UPDATE customer_sessions SET replaced_by_id=? WHERE id=?', [insertedId(nr, 'customer_sessions'), row.id]);
    return { access: signAccess(acc,family), refresh: next, account: publicAccount(acc) };
  });
  if (out.reuse || out.expired) throw new AppError('AUTH', 'Phien da het han', 401);
  return out;
}

async function logout(refreshToken) {
  if (typeof refreshToken !== 'string' || !refreshToken) return { revoked:false };
  const h = hashToken(refreshToken);
  const pre = await get('SELECT account_id FROM customer_sessions WHERE token_hash=?',[h]);
  if (!pre) return { revoked:false };
  return tx(async c => {
    await c.lock('SELECT id FROM customer_accounts WHERE id=?',[pre.account_id]);
    await c.run(`UPDATE customer_sessions SET revoked=TRUE,revoked_reason='logout' WHERE account_id=?
      AND (token_hash=? OR session_family=(SELECT session_family FROM customer_sessions WHERE token_hash=?))
      AND revoked IS NOT TRUE`,[pre.account_id,h,h]);
    return { revoked:true };
  });
}

async function logoutAll(accountId) {
  return tx(async c => {
    await c.lock('SELECT id FROM customer_accounts WHERE id=?',[accountId]);
    const r = await c.run("UPDATE customer_sessions SET revoked=TRUE,revoked_reason='logout_all' WHERE account_id=? AND revoked IS NOT TRUE",[accountId]);
    return { revoked:true, changes:r.changes };
  });
}

async function liveCustomer(p, c = null) {
  if (p?.typ !== 'customer' || !p.sid || !Number.isSafeInteger(p.sub) || p.exp*1000 <= Date.now())
    throw new AppError('AUTH','Phiên khách hàng không hợp lệ.',401);
  const read = c ? c.get : get;
  const acc = await read('SELECT id,customer_id,name,email,status,locked_until,auth_version FROM customer_accounts WHERE id=?' +
    (c ? ' FOR UPDATE' : ''),[p.sub]);
  if (!acc || acc.auth_version !== p.av || !Number.isSafeInteger(acc.customer_id))
    throw new AppError('AUTH','Phiên khách hàng đã thay đổi.',401);
  await lockCheck(acc);
  const session = await read(`SELECT id FROM customer_sessions WHERE account_id=? AND session_family=?
    AND revoked IS NOT TRUE AND expires_at>clock_timestamp()` + (c ? ' FOR SHARE' : ''),[acc.id,p.sid]);
  if (!session) throw new AppError('AUTH','Phiên khách hàng đã bị thu hồi.',401);
  return acc;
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
    const acc = await liveCustomer(p);
    req.customer = { id: Number(acc.id), email: acc.email, name: acc.name, customer_id: Number(acc.customer_id) };
    if (!['GET','HEAD','OPTIONS'].includes(req.method))
      return require('../common/db').mutationGuard.run(c => liveCustomer(p,c), next);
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
  if (bearer && !req.cookies?.cust_refresh && !req.cookies?.cust_access) return next();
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
  const bearer = require('../common/security').parseBearer(req.headers.authorization || '');
  const tok = bearer || req.cookies?.cust_access;
  if (!tok) return null;
  let p;
  try { p = verifyAccess(tok); } catch { return null; }
  try {
    const acc = await liveCustomer(p);
    return { id:acc.id, customer_id:acc.customer_id, recheck:c => liveCustomer(p,c) };
  } catch (e) {
    if (e instanceof AppError && e.status === 401) return null;
    throw e;
  }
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
    const current = await c.lock('SELECT password_hash,auth_version FROM customer_accounts WHERE id=?', [acc.id]);
    if (!current || current.password_hash !== acc.password_hash || current.auth_version !== acc.auth_version)
      throw new AppError('AUTH','Tài khoản đã thay đổi.',401);
    await c.run('UPDATE customer_accounts SET password_hash=?, auth_version=COALESCE(auth_version,1)+1, failed_attempts=0, locked_until=NULL, updated_at=? WHERE id=?', [hash, nowISO(), acc.id]);
    await c.run('UPDATE customer_password_resets SET used_at=clock_timestamp() WHERE account_id=? AND used_at IS NULL', [acc.id]);
    await c.run("INSERT INTO audit_log(actor,action,table_name,record_id) VALUES(?,'security.customer_password_change','customer_accounts',?)", ['customer:' + acc.id, acc.id]);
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
  const mp = require('../common/message-provider');
  const raw = crypto.randomBytes(32).toString('hex');
  const tokHash = hashToken(raw);
  const ip = req ? String(req.ip || '').slice(0, 64) : null;
  const acc = await tx(async (c) => {
    const account = await c.lock('SELECT id,customer_id,email,phone,phone_verified,status FROM customer_accounts WHERE lower(email)=?', [em]);
    if (!account || account.status !== 'active') return null;
    const recent = await c.get(
      "SELECT COUNT(*) AS n FROM customer_password_resets WHERE account_id=? AND created_at > (clock_timestamp() - INTERVAL '30 minutes')",
      [account.id]
    );
    if (Number(recent.n) >= 3) return null;
    // Chi 1 lien ket dat lai con song: yeu cau moi vo hieu cac token cu chua dung.
    // Neu khong, moi lan yeu cau lai (toi 3 lan/30 phut) de lai them mot manh token
    // song song — cang nhieu manh token con hieu luc thi cang de bi do/lo.
    // Danh dau used_at thay vi DELETE: so dong van la bo dem cho rate limit
    // (xoa di se lam gioi han 3 lan/30 phut bi vo hieu).
    await c.run('UPDATE customer_password_resets SET used_at=clock_timestamp() WHERE account_id=? AND used_at IS NULL', [account.id]);
    await c.run('INSERT INTO customer_password_resets(account_id,token_hash,expires_at,ip) VALUES(?,?,?,?)',
      [account.id, tokHash, toSqlDateTime(new Date(Date.now() + RESET_TTL_MINUTES * 60000)), ip]);
    return account;
  });
  if (!acc) return GENERIC;

  // Kenh gui: email neu co, khong thi SMS. Khong co kenh => khong gui duoc.
  const link = `${String(process.env.STOREFRONT_URL || 'http://localhost:5174').replace(/\/$/, '')}/tai-khoan/dat-lai-mat-khau?token=${encodeURIComponent(raw)}`
    + ` (het han sau ${RESET_TTL_MINUTES} phut)`;
  const text = `Dat lai mat khau BizOps: ${link}`;
  let delivered = { sent: false, channel: null, delivery: 'not_configured', reason: 'not_configured' };
  if (mp.emailConfig().configured && acc.email) {
    delivered = await mp.sendEmail({ to: acc.email, subject: 'Dat lai mat khau tai khoan BizOps', text });
  }
  if (!delivered.sent && delivered.delivery !== 'unknown' && acc.phone_verified && acc.phone && mp.smsConfig().configured) {
    delivered = await mp.sendSms({ to: acc.phone, text });
  }

  if (!delivered.sent && delivered.delivery !== 'unknown') {
    // Preserve failed delivery attempts for the shared rate limit.
    await run('UPDATE customer_password_resets SET used_at=clock_timestamp() WHERE token_hash=? AND used_at IS NULL', [tokHash]);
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
    const acc = await c.lock('SELECT status FROM customer_accounts WHERE id=?', [row.account_id]);
    if (acc?.status !== 'active') throw new AppError('AUTH', 'Lien ket dat lai mat khau khong hop le', 400);
    const upd = await c.run(`UPDATE customer_password_resets SET used_at=clock_timestamp()
      WHERE id=? AND account_id=? AND token_hash=? AND used_at IS NULL AND expires_at>clock_timestamp()`, [row.id, row.account_id, h]);
    if (Number(upd?.changes || 0) !== 1) throw new AppError('AUTH', 'Lien ket da duoc su dung', 400);
    await c.run('UPDATE customer_accounts SET password_hash=?, auth_version=COALESCE(auth_version,1)+1, failed_attempts=0, locked_until=NULL, updated_at=? WHERE id=?', [hash, nowISO(), row.account_id]);
    await c.run("UPDATE customer_sessions SET revoked=TRUE, revoked_reason='password_reset' WHERE account_id=? AND revoked IS NOT TRUE", [row.account_id]);
    await c.run('UPDATE customer_password_resets SET used_at=clock_timestamp() WHERE account_id=? AND used_at IS NULL', [row.account_id]);
    await c.run("INSERT INTO audit_log(actor,action,table_name,record_id) VALUES(?,'security.customer_password_reset','customer_accounts',?)", ['customer:' + row.account_id, row.account_id]);
  });
  return { reset: true };
}

// ---------------------------------------------------------------------------
// Xac minh email / so dien thoai
// ---------------------------------------------------------------------------
/**
 * POLICY xac minh (mot noi duy nhat, ap dung o middleware):
 *   - `status='active'` la trang thai TAI KHOAN, KHONG co nghia email/phone da xac minh.
 *     Truoc day he thong de hieu nham dieu nay; gio tach ro 2 khai niem.
 *   - Chua xac minh VAN duoc: dang nhap, dat hang (guest checkout khong bi chan),
 *     dat lai mat khau qua email (chinh email do nhan duoc lien ket => tu chung minh),
 *     va lien ket don guest NEU chung minh duoc quyen so huu don (OTP gui toi lien he
 *     cua don / lookup_token) — bang chung nam o DON, khong phai o tai khoan.
 *   - Doi EMAIL: khong ho tro (email la dinh danh dang nhap). Doi SDT: duoc, nhung
 *     trang thai xac minh cua so MOI quay ve FALSE ngay (khong duoc mang
 *     `phone_verified=TRUE` sang mot so khac).
 */
function isVerified(acc, targetType) {
  if (!acc) return false;
  return targetType === 'phone' ? acc.phone_verified === true : acc.email_verified === true;
}

/** Tao token xac minh (chi luu hash), gui qua kenh tuong ung. Khong tiet lo ket qua that. */
async function requestVerification(accountId, { target_type = 'email' } = {}, req = null) {
  const GENERIC = { requested: true, message: 'Neu thong tin can xac minh ton tai, huong dan da duoc gui.' };
  const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]);
  if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
  const type = target_type === 'phone' ? 'phone' : 'email';
  const value = type === 'phone' ? acc.phone : acc.email;
  if (!value) return GENERIC;
  if (isVerified(acc, type)) return { ...GENERIC, already_verified: true };
  const mp = require('../common/message-provider');
  const cfg = type === 'email' ? mp.emailConfig() : mp.smsConfig();
  if (!cfg.configured) return { ...GENERIC, delivered: false, reason: 'not_configured' };

  const raw = crypto.randomBytes(32).toString('hex');
  const issued = await tx(async (c) => {
    const current = await c.lock('SELECT phone,email,status,phone_verified,email_verified FROM customer_accounts WHERE id=?', [accountId]);
    if (current?.status !== 'active' || current[type] !== value || isVerified(current, type)) return false;
    const recent = await c.get(
      "SELECT COUNT(*) AS n FROM customer_verifications WHERE account_id=? AND target_type=? AND created_at > (clock_timestamp() - INTERVAL '30 minutes')",
      [acc.id, type]
    );
    if (Number(recent.n) >= 3) return false;
    await c.run('UPDATE customer_verifications SET used_at=clock_timestamp() WHERE account_id=? AND target_type=? AND used_at IS NULL', [acc.id, type]);
    await c.run('INSERT INTO customer_verifications(account_id,target_type,target_value,token_hash,expires_at,ip) VALUES(?,?,?,?,?,?)',
      [acc.id, type, String(value), hashToken(raw), toSqlDateTime(new Date(Date.now() + VERIFY_TTL_MINUTES * 60000)),
        req ? String(req.ip || '').slice(0, 64) : null]);
    return true;
  });
  if (!issued) return GENERIC;
  const link = `${String(process.env.STOREFRONT_URL || 'http://localhost:5174').replace(/\/$/, '')}/tai-khoan/xac-minh?token=${encodeURIComponent(raw)}`;
  const text = `Xac minh ${type === 'email' ? 'email' : 'so dien thoai'} tai khoan BizOps: ${link} (het han sau ${Math.round(VERIFY_TTL_MINUTES / 60)} gio)`;
  const sent = type === 'email'
    ? await mp.sendEmail({ to: value, subject: 'Xac minh tai khoan BizOps', text })
    : await mp.sendSms({ to: value, text });
  if (!sent.sent) {
    // 'unknown' (timeout) => co the da toi: giu token de khong vo hieu lien ket da gui.
    if (sent.delivery !== 'unknown') {
      await run('UPDATE customer_verifications SET used_at=clock_timestamp() WHERE token_hash=? AND used_at IS NULL', [hashToken(raw)]);
    }
    return { ...GENERIC, delivered: false, reason: sent.reason || 'provider_failed', delivery: sent.delivery || null };
  }
  return { ...GENERIC, delivered: true };
}

/** Xac nhan token: dung 1 lan, co TTL, phai khop gia tri hien tai cua tai khoan. */
async function confirmVerification(token) {
  const BAD = new AppError('AUTH', 'Lien ket xac minh khong hop le hoac da het han', 400);
  const h = hashToken(String(token || ''));
  if (!token) throw BAD;
  const row = await get('SELECT * FROM customer_verifications WHERE token_hash=?', [h]);
  if (!row || row.used_at) throw BAD;
  if (Time.isExpired(row.expires_at, new Date())) throw BAD;
  await tx(async (c) => {
    const acc = await c.lock('SELECT email,phone,status FROM customer_accounts WHERE id=?', [row.account_id]);
    if (acc?.status !== 'active') throw BAD;
    const current = row.target_type === 'phone' ? acc.phone : acc.email;
    // Gia tri da doi sau khi phat token => token nay khong con dung.
    if (String(current || '') !== String(row.target_value || '')) throw BAD;
    const upd = await c.run('UPDATE customer_verifications SET used_at=clock_timestamp() WHERE id=? AND used_at IS NULL AND expires_at>clock_timestamp()', [row.id]);
    if (Number(upd?.changes || 0) !== 1) throw BAD;
    const col = row.target_type === 'phone' ? 'phone_verified' : 'email_verified';
    await c.run(`UPDATE customer_accounts SET ${col}=TRUE, updated_at=? WHERE id=?`, [nowISO(), row.account_id]);
    await c.run('INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
      ['customer:' + row.account_id, 'verify_' + row.target_type, 'customer_accounts', row.account_id, null, JSON.stringify({ verified: true })]);
  });
  return { verified: true, target_type: row.target_type };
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

function addressId(id) {
  const aid = require('../common/db').asNumericId(id);
  if (aid == null) throw new AppError('NOT_FOUND', 'Khong tim thay dia chi', 404);
  return aid;
}

async function addressMutation(accountId, action, mutate) {
  return tx(async c => {
    // The account lock also protects the first address when there is no row to lock.
    const account = await c.lock('SELECT status FROM customer_accounts WHERE id=?', [accountId]);
    if (account?.status !== 'active') throw new AppError('AUTH', 'Phiên không hợp lệ.', 401);
    const result = await mutate(c);
    await c.run("INSERT INTO audit_log(actor,action,table_name,record_id) VALUES(?,?,'customer_addresses',?)",
      ['customer:' + accountId, 'customer.address_' + action, result.id]);
    return result;
  });
}

async function createAddress(accountId, body) {
  const a = cleanAddress(body);
  return addressMutation(accountId, 'create', async c => {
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
  const aid = addressId(id);
  return addressMutation(accountId, 'update', async c => {
    const own = await c.lock('SELECT * FROM customer_addresses WHERE id=? AND account_id=?', [aid, accountId]);
    if (!own) throw new AppError('NOT_FOUND', 'Khong tim thay dia chi', 404);
    const a = cleanAddress({ ...own, ...body });
    const isDefault = body.is_default === true ? true : (body.is_default === false ? false : own.is_default === true);
    if (isDefault) await c.run('UPDATE customer_addresses SET is_default=FALSE WHERE account_id=?', [accountId]);
    await c.run(
      `UPDATE customer_addresses SET label=?, recipient_name=?, phone=?, address=?, ward=?, district=?, city=?, is_default=?, updated_at=?
        WHERE id=? AND account_id=?`,
      [a.label, a.recipient_name, a.phone, a.address, a.ward, a.district, a.city, isDefault, nowISO(), aid, accountId]
    );
    return c.get('SELECT * FROM customer_addresses WHERE id=? AND account_id=?', [aid, accountId]);
  });
}

async function deleteAddress(accountId, id) {
  const aid = addressId(id);
  return addressMutation(accountId, 'delete', async c => {
    const own = await c.get('DELETE FROM customer_addresses WHERE id=? AND account_id=? RETURNING is_default', [aid, accountId]);
    if (!own) throw new AppError('NOT_FOUND', 'Khong tim thay dia chi', 404);
    if (own.is_default) {
      await c.run(`UPDATE customer_addresses SET is_default=TRUE
        WHERE id=(SELECT MAX(id) FROM customer_addresses WHERE account_id=?)`, [accountId]);
    }
    return { deleted: true, id: aid };
  });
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
  // Doi so dien thoai => trang thai xac minh cua so MOI quay ve chua xac minh.
  // Neu khong reset, co `phone_verified=TRUE` se nam tren mot so khac
  // (trang thai noi doi) va duoc dung lam bang chung o cac luong khac.
  const keys = Object.keys(patch);
  return tx(async c => {
    const current = await c.lock('SELECT id, email, name, phone, email_verified, phone_verified, marketing_opt_in, status, created_at FROM customer_accounts WHERE id=?', [accountId]);
    if (current?.status !== 'active') throw new AppError('AUTH', 'Phiên không hợp lệ.', 401);
    if (!keys.length) return publicAccount(current);
    const changePhone = patch.phone !== undefined && patch.phone !== current.phone;
    const sets = keys.map((k) => `${k}=?`).join(', ') + (changePhone ? ', phone_verified=FALSE' : '');
    await c.run(`UPDATE customer_accounts SET ${sets}, updated_at=clock_timestamp() WHERE id=?`, [...keys.map((k) => patch[k]), accountId]);
    if (changePhone) {
      await c.run("UPDATE customer_verifications SET used_at=clock_timestamp() WHERE account_id=? AND target_type='phone' AND used_at IS NULL", [accountId]);
      await c.run('UPDATE customer_password_resets SET used_at=clock_timestamp() WHERE account_id=? AND used_at IS NULL', [accountId]);
    }
    await c.run("INSERT INTO audit_log(actor,action,table_name,record_id,new_json) VALUES(?,'customer.profile_update','customer_accounts',?,?)",
      ['customer:' + accountId, accountId, JSON.stringify({ fields:keys })]);
    return publicAccount({ ...current, ...patch, phone_verified:changePhone ? false : current.phone_verified });
  });
}

/**
 * Lich su don cua CHINH khach: chi don gan customer_account_id.
 * Khong bao gio lo don cua khach khac (IDOR) va khong lo du lieu noi bo.
 */
async function listOrders(accountId, { limit = 20, offset = 0 } = {}) {
  const lim = Math.max(1, Math.min(50, Math.trunc(Number(limit)) || 20));
  const off = Math.min(2147483647, Math.max(0, Math.trunc(Number(offset)) || 0));
  const rows = await all(
    `SELECT id, code, amount, status, fulfillment_status, payment_status, pay_method, delivery_type,
            order_date, created_at, subtotal_amount, discount_amount, ship_fee, promo_code, shipping_method, customer_note
       FROM orders WHERE customer_account_id=? ORDER BY id DESC LIMIT ${lim} OFFSET ${off}`,
    [accountId]
  );
  const total = await get('SELECT COUNT(*) AS n FROM orders WHERE customer_account_id=?', [accountId]);
  return {
    items: rows.map((o) => ({
      id: o.id, code: o.code, amount: o.amount,
      status: o.status, fulfillment_status: o.fulfillment_status || null, payment_status: o.payment_status || null,
      pay_method: o.pay_method || null, delivery_type: o.delivery_type || null,
      order_date: o.order_date, created_at: o.created_at,
      subtotal: o.subtotal_amount == null ? null : o.subtotal_amount,
      discount: o.discount_amount ?? 0, ship_fee: o.ship_fee ?? 0,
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
  const balance = await require('./order-balance').orderBalance(o);
  return {
    id: o.id, code: o.code, amount: o.amount,
    status: o.status, fulfillment_status: o.fulfillment_status || null, payment_status: o.payment_status || null,
    pay_method: o.pay_method || null, delivery_type: o.delivery_type || null,
    order_date: o.order_date, created_at: o.created_at,
    subtotal: o.subtotal_amount == null ? null : o.subtotal_amount,
    discount: o.discount_amount ?? 0, ship_fee: o.ship_fee ?? 0,
    promo_code: o.promo_code || null, shipping_method: o.shipping_method || null,
    note: o.customer_note || null,
    ...balance,
    items: items.map((i) => ({ sku: i.product_sku, name: i.name || i.product_sku, slug: i.slug || null, qty: i.qty, price: i.price })),
    shipment: ship ? { carrier: ship.carrier, tracking_code: ship.tracking_code, status: ship.status, ship_fee: ship.ship_fee ?? 0 } : null,
  };
}

/**
 * OTP lien ket don: HASH bang HMAC voi secret RIENG cua customer IAM.
 * Ly do khong dung SHA-256 tran: OTP 6 so chi co 1e6 kha nang, ai doc duoc
 * bang order_link_otps cung co the do nguoc ngay. HMAC can secret server.
 */
function otpHash(orderId, accountId, otp) {
  return crypto.createHmac('sha256', secret())
    .update(`order-link:${orderId}:${accountId}:${String(otp || '').trim()}`).digest('hex');
}
function newOtp() { return String(crypto.randomInt(0, 1000000)).padStart(6, '0'); }

/**
 * Tim don theo ma. `revealOwnership=false` (mac dinh cho luong chua co bang chung)
 * KHONG tiet lo don da thuoc ai: chi 404 chung. Khi da co bang chung quyen so huu
 * moi bao 403 de nguoi dung that hieu vi sao khong lien ket duoc.
 */
async function loadOrderForLink(code, { revealOwnership = false, accountId = null } = {}) {
  const c = String(code || '').trim().slice(0, 32);
  if (!c) throw new AppError('VALIDATION', 'Thieu ma don', 400);
  const o = await get('SELECT * FROM orders WHERE code=? OR lookup_code=?', [c, c]);
  // Thong bao GIONG NHAU khi khong thay don: khong xac nhan ma don ton tai.
  const NOT_FOUND = new AppError('NOT_FOUND', 'Khong tim thay don hoac thong tin xac minh khong dung', 404);
  if (!o) throw NOT_FOUND;
  const other = o.customer_account_id != null && Number(o.customer_account_id) !== Number(accountId);
  if (other) {
    if (!revealOwnership) throw NOT_FOUND;
    throw new AppError('FORBIDDEN', 'Don da thuoc mot tai khoan khac', 403);
  }
  return o;
}

/**
 * Don cho buoc XAC MINH (chua co bang chung): KHONG tiet lo don thuoc ai.
 * Tra ve ca don da thuoc nguoi khac de con xac minh bang chung truoc; viec bao
 * 403 chi xay ra SAU khi da chung minh (xem linkOrder).
 */
async function loadOrderForProof(code) {
  const c = String(code || '').trim().slice(0, 32);
  if (!c) throw new AppError('VALIDATION', 'Thieu ma don', 400);
  const o = await get('SELECT * FROM orders WHERE code=? OR lookup_code=?', [c, c]);
  if (!o) throw new AppError('NOT_FOUND', 'Khong tim thay don hoac thong tin xac minh khong dung', 404);
  return o;
}

/**
 * Buoc 1: gui OTP ve dung email/SO DIEN THOAI da gan voi don.
 *
 * Vi sao KHONG chi dua vao "biet ma don + email/SDT": kien thuc khong phai
 * quyen so huu. Ma don tung hien tren man hinh, email/SDT tung bi lo o nhieu
 * noi => biet chung khong chung minh duoc gi. OTP chung minh dang giu quyen
 * truy cap chinh kenh lien he do.
 *
 * Khong tiet lo dia chi lien he (chi tra kenh), khong tra OTP trong response.
 * Khong co provider => tra delivered=false voi reason that, KHONG gia vang.
 */
async function requestOrderLinkOtp(accountId, { code } = {}, req = null) {
  const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]);
  if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
  // revealOwnership=false: don cua tai khoan khac tra 404 giong "khong co don",
  // va KHONG gui OTP (khong lam phien chu don that).
  const o = await loadOrderForLink(code, { accountId });
  if (Number(o.customer_account_id) === Number(accountId)) return { linked: true, already: true, code: o.code };

  const cust = await get('SELECT phone, email FROM customers WHERE id=?', [o.customer_id]);
  const mp = require('../common/message-provider');
  const emailCfg = mp.emailConfig();
  const smsCfg = mp.smsConfig();
  const channel = (emailCfg.configured && cust && cust.email) ? 'email'
    : (smsCfg.configured && cust && cust.phone) ? 'sms' : null;
  if (!channel) {
    // Khong gui duoc: KHONG tao OTP, KHONG noi "da gui".
    return { requested: false, delivered: false, channel: null, reason: 'not_configured', code: o.code };
  }

  const otp = newOtp();
  const otpId = await tx(async c => {
    const order = await c.lock('SELECT customer_account_id FROM orders WHERE id=?',[o.id]);
    if (!order || order.customer_account_id != null) throw new AppError('NOT_FOUND','Không tìm thấy đơn.',404);
    const recent = await c.get(
      "SELECT COUNT(*) AS n FROM order_link_otps WHERE order_id=? AND created_at > CURRENT_TIMESTAMP - INTERVAL '60 minutes'", [o.id]);
    if (Number(recent.n) >= LINK_OTP_MAX_PER_HOUR)
      throw new AppError('RATE_LIMITED','Bạn đã yêu cầu quá nhiều mã. Vui lòng thử lại sau.',429);
    await c.run('UPDATE order_link_otps SET used_at=CURRENT_TIMESTAMP WHERE order_id=? AND account_id=? AND used_at IS NULL',[o.id,accountId]);
    const r = await c.run(
      'INSERT INTO order_link_otps(order_id,account_id,channel,otp_hash,max_attempts,expires_at,requested_ip) VALUES(?,?,?,?,?,?,?)',
      [o.id, accountId, channel, otpHash(o.id, accountId, otp), LINK_OTP_MAX_ATTEMPTS,
        toSqlDateTime(new Date(Date.now() + LINK_OTP_TTL_MINUTES * 60000)),
        req ? String(req.ip || '').slice(0, 64) : null]
    );
    return insertedId(r, 'order_link_otps');
  });
  const text = `Ma xac minh lien ket don hang cua ban la ${otp}. Ma het han sau ${LINK_OTP_TTL_MINUTES} phut. Khong chia se ma nay voi bat ky ai.`;
  const delivered = channel === 'email'
    ? await mp.sendEmail({ to: cust.email, subject: 'Ma xac minh lien ket don hang', text })
    : await mp.sendSms({ to: cust.phone, text });
  if (!delivered.sent) {
    // delivery='unknown' (timeout) => tin CO THE da toi: giu OTP de khong chan oan
    // nguoi dung, nhung KHONG bao la da gui.
    if (delivered.delivery !== 'unknown') {
      await run('UPDATE order_link_otps SET used_at=CURRENT_TIMESTAMP WHERE id=? AND used_at IS NULL', [otpId]);
    }
    return {
      requested: false, delivered: false, channel, reason: delivered.reason || 'provider_failed',
      delivery: delivered.delivery || null, code: o.code,
    };
  }
  return { requested: true, delivered: true, channel, expires_in_minutes: LINK_OTP_TTL_MINUTES, code: o.code };
}

/**
 * Buoc 2: lien ket don. Bang chung duoc chap nhan:
 *   - lookup_token hop le phat luc dat hang, HOAC
 *   - OTP dung (hashed, TTL ngan, gioi han so lan thu, dung 1 lan).
 * KHONG con chap nhan "ma don + email/SDT khop".
 * Don da thuoc khach KHAC => tu choi (khong chiem duoc don).
 */
async function linkOrder(accountId, { code, lookup_token = null, otp = null } = {}) {
  const acc = await get('SELECT * FROM customer_accounts WHERE id=?', [accountId]);
  if (!acc) throw new AppError('AUTH', 'Tai khoan khong ton tai', 401);
  const o = await loadOrderForProof(code);
  // Da thuoc chinh tai khoan nay => khong can bang chung nua (idempotent).
  if (Number(o.customer_account_id) === Number(accountId)) return { linked: true, already: true, code: o.code };
  const NOT_FOUND = new AppError('NOT_FOUND', 'Khong tim thay don hoac thong tin xac minh khong dung', 404);
  let verified = false;
  let via = null;
  let otpRowId = null;
  const tok = String(lookup_token || '').trim();
  if (tok) {
    const h = hashToken(tok);
    // expires_at la TEXT voi 2 dinh dang (ISO-UTC va gio VN) => so sanh chuoi
    // trong SQL se sai. Doc ve roi so sanh thoi diem that bang Time.isExpired.
    const row = await get('SELECT id, expires_at FROM order_lookup_tokens WHERE order_id=? AND token_hash=?', [o.id, h]);
    if (row && !Time.isExpired(row.expires_at)) { verified = true; via = 'lookup_token'; }
  }
  const otpRaw = String(otp || '').trim();
  if (!verified && /^\d{6}$/.test(otpRaw)) {
    // Chi xet OTP MOI NHAT con hieu luc cua (don, tai khoan) nay.
    const row = await get(
      `SELECT * FROM order_link_otps
        WHERE order_id=? AND account_id=? AND used_at IS NULL
        ORDER BY id DESC LIMIT 1`, [o.id, accountId]
    );
    if (row) {
      if (Time.isExpired(row.expires_at, new Date())) {
        await run('UPDATE order_link_otps SET used_at=CURRENT_TIMESTAMP WHERE id=? AND used_at IS NULL', [row.id]);
        throw new AppError('AUTH', 'Ma xac minh da het han. Vui long yeu cau ma moi.', 401);
      }
      if (Number(row.attempts || 0) >= Number(row.max_attempts || LINK_OTP_MAX_ATTEMPTS)) {
        throw new AppError('RATE_LIMITED', 'Ban da nhap sai qua nhieu lan. Vui long yeu cau ma moi.', 429);
      }
      // So sanh hang thoi gian tren hash (cung do dai => khong lo tien to dung).
      const calc = Buffer.from(otpHash(o.id, accountId, otpRaw));
      const stored = Buffer.from(String(row.otp_hash || ''));
      const eq = stored.length === calc.length && crypto.timingSafeEqual(calc, stored);
      // Tang attempts TRUOC khi ket luan: sai hay dung deu tinh, CAS de khong
      // 2 request song song cung vuot gioi han.
      const bump = await run(
        'UPDATE order_link_otps SET attempts=attempts+1 WHERE id=? AND used_at IS NULL AND attempts < max_attempts',
        [row.id]
      );
      if (Number(bump?.changes || 0) !== 1) {
        throw new AppError('RATE_LIMITED', 'Ban da nhap sai qua nhieu lan. Vui long yeu cau ma moi.', 429);
      }
      if (!eq) throw NOT_FOUND;
      verified = true;
      via = 'otp';
      otpRowId = row.id;
    }
  }
  if (!verified) throw NOT_FOUND;
  await tx(async (c2) => {
    // Tieu thu OTP CUNG transaction voi viec gan quyen so huu: neu buoc sau that bai
    // (don da thuoc nguoi khac, hoac loi DB) thi OTP duoc hoan lai, nguoi dung that
    // khong bi dot mat ma chi vi mot lan lien ket that bai.
    const current = await c2.lock('SELECT customer_account_id FROM orders WHERE id=?',[o.id]);
    if (!current || (current.customer_account_id != null && Number(current.customer_account_id)!==Number(accountId))) throw NOT_FOUND;
    if (otpRowId != null) {
      const consumed = await c2.run('UPDATE order_link_otps SET used_at=CURRENT_TIMESTAMP WHERE id=? AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP AND attempts <= max_attempts', [otpRowId]);
      if (Number(consumed?.changes || 0) !== 1) throw NOT_FOUND;
    }
    if (via === 'lookup_token') {
      const token = await c2.lock('SELECT expires_at FROM order_lookup_tokens WHERE order_id=? AND token_hash=?',[o.id,hashToken(String(lookup_token).trim())]);
      if (!token || Time.isExpired(token.expires_at)) throw NOT_FOUND;
    }
    const upd = await c2.run('UPDATE orders SET customer_account_id=? WHERE id=? AND (customer_account_id IS NULL OR customer_account_id=?)',
      [accountId, o.id, accountId]);
    // Chi bao "don thuoc nguoi khac" SAU KHI da chung minh lookup_token/OTP dung
    // (truoc do se la oracle do ma don).
    if (Number(upd?.changes || 0) !== 1) throw new AppError('FORBIDDEN', 'Don da thuoc mot tai khoan khac', 403);
    await c2.run('INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
      ['customer:' + accountId, 'link_order', 'orders', o.id, null, JSON.stringify({ code: o.code, via })]);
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
  updateProfile, listOrders, getOrder, linkOrder, requestOrderLinkOtp,
  isVerified, requestVerification, confirmVerification,
  checkPasswordPolicy, normalizePhoneVN, isPhoneVN, isEmail, todayVN,
};
