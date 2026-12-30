const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { get, run, all, nowISO, toSqlDateTime, insertedId, asNumericId } = require('./db');
const Time = require('./time');
const { AppError } = require('./errors');
const logger = require('./logger');

// PHASE 2 (B9): mot nguon JWT secret duy nhat = config.JWT_SECRET.
// KHONG fallback ngoai NODE_ENV=test (config.js da fail-fast).
function jwtSecret() {
  // config.js fail-fast khi thieu/yeu secret -> loi tu day nem tiep ra ngoai.
  const cfg = require('../config');
  if (cfg && cfg.JWT_SECRET) return cfg.JWT_SECRET;
  if (process.env.NODE_ENV === 'test') return 'test-secret-32-ky-tu-cho-ci-du-dai';
  throw new Error('[config] JWT_SECRET thieu (fail-fast)');
}
const JWT_SECRET = jwtSecret();
const JWT_ALGORITHMS = ['HS256'];
// PHASE 2 (B1): khoa tai khoan = nowUtc + LOCK_MINUTES (mac dinh 15), luu UTC.
const LOCK_MINUTES = Number(process.env.LOCK_MINUTES || 15);
const LOCK_THRESHOLD = Number(process.env.LOCK_THRESHOLD || 5);
const LOCK_WINDOW_MINUTES = Number(process.env.LOCK_WINDOW_MINUTES || 15);
// Backoff theo cap username+ip: nguong thap hon, khoa mem truoc.
const PAIR_THRESHOLD = Number(process.env.LOCK_PAIR_THRESHOLD || 5);
const PAIR_LOCK_MINUTES = Number(process.env.LOCK_PAIR_MINUTES || 15);
// Hash gia de login luon chay bcrypt.compare khi user khong ton tai (chong enumeration).
const DUMMY_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8aQ8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8Q8';
// Coalesce concurrent reads only. Completed authorization decisions cannot be
// reused after another replica has changed the role or disabled the account.
const _authCache = new Map();
function authCacheInvalidate(uid, family = null) {
  for (const [key, flight] of _authCache) {
    if (!key.startsWith(String(uid) + ':') || (family && key !== uid + ':' + family)) continue;
    flight.invalidated = true;
    _authCache.delete(key);
  }
}
function revokeLocalSessions(uid, reason, family = null) {
  authCacheInvalidate(uid, family);
  require('./notify-hub').closeUser(uid, reason, family);
}
// UTC ISO cho khoa/thoi han (khong dung gio VN).
// B1: PHAI co 'Z' — chuoi khong tz bi PG hieu theo timezone phien (VN, +7)
// => moc luu bi lech 7h => khoa tai khoan vo hieu. ISO co Z dung ca 2 dialect.
function utcSql(d = new Date()) { return new Date(d).toISOString(); }
// PHASE 2 (B1): doc lai moc UTC da luu ('YYYY-MM-DD HH:mm:ss' = UTC, KHONG phai gio VN).
// Time.toDate coi chuoi khong TZ la gio VN => lech 7h => cua so khoa vo hieu.
// parseUtc() o duoi parse dung: chuoi khong TZ => hieu la UTC.
function parseUtc(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  const s = String(v).trim();
  if (!s) return null;
  if (/[zZ]$/.test(s) || /[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return isNaN(d.getTime()) ? null : d;
}
// Phase 2 (P1-13): access token rut ngan 30p (truoc 8h) + refresh tu dong o FE.// ACCESS_TTL (dung dang "30m") hoac ACCESS_TTL_MINUTES (dung dang so phut).
const ACCESS_TTL_MINUTES = Number(process.env.ACCESS_TTL_MINUTES || 0) || null;
const ACCESS_TTL = process.env.ACCESS_TTL
  || (ACCESS_TTL_MINUTES ? `${ACCESS_TTL_MINUTES}m` : '30m');
const REFRESH_DAYS = Number(process.env.REFRESH_DAYS || 7);
// Phase 2 (P1-12): toi da 5 phien dong thoi cho 1 user.
// MAX_SESSIONS_PER_USER la ten chuan (prompt v8.1); MAX_SESSIONS la alias cu.
const MAX_SESSIONS = Number(
  process.env.MAX_SESSIONS_PER_USER || process.env.MAX_SESSIONS || 5
);

/**
 * Phase 1 (P0-1) — ID người dùng dạng SỐ.
 *
 * Cột `created_by` / `updated_by` / `requester` / `decided_by` trong migration
 * đều là BIGINT. Trước đây code truyền `req.user.username` (chuỗi) vào đó
 * => PostgreSQL trả 500 "invalid input syntax for type bigint" => TOÀN BỘ
 * luồng tạo dữ liệu (đơn ERP, đơn web, kho, công nợ, PO, báo giá, hợp đồng,
 * chi phí) chết trên production.
 *
 * Quy ước mới (bắt buộc):
 *   - `created_by` (BIGINT)  <- `actorId(req.user)`  (SỐ hoặc null)
 *   - `audit_log.actor` (TEXT) <- `req.user.username` (tên đọc dễ)
 */
function actorId(user) {
  return asNumericId(user?.id);
}

/**
 * IAM-01: trang thai tai khoan (`users.account_status`, migration 013).
 *
 * `pending`  = da provisioning nhung CHUA kich hoat (chua dat mat khau that).
 * `locked`   = bi quan tri khoa (khac `locked_until` tam thoi cua brute-force).
 * `disabled` = da nghi viec / bi vo hieu hoa.
 *
 * Chi `active` (hoac NULL o DB cu chua backfill) duoc dang nhap. FAIL-CLOSED:
 * gia tri la khong dang nhap duoc, khong doan "co le van duoc".
 */
const ACCOUNT_STATUS_OK = new Set(['active', '']);
function assertAccountUsable(user) {
  const st = String((user && user.account_status) || '').trim().toLowerCase();
  if (ACCOUNT_STATUS_OK.has(st)) return true;
  if (st === 'pending') {
    throw new AppError('AUTH', 'Tai khoan chua kich hoat — vui long dung link kich hoạt da gui', 401);
  }
  if (st === 'locked') throw new AppError('AUTH', 'Tai khoan da bi khoa boi quan tri', 401);
  if (st === 'disabled') throw new AppError('AUTH', 'Tai khoan da bi vo hieu hoa', 401);
  throw new AppError('AUTH', 'Tai khoan khong o trang thai hoat dong', 401);
}

/**
 * IAM-02: `users.must_change_password` (migration 013).
 *
 * Mat khau tam (provisioning / admin reset / demo activate) phai duoc doi o lan
 * dang nhap dau. Truoc day cot nay chi duoc GHI, khong ai DOC => tai khoan van
 * dung binh thuong voi mat khau tam (co the da lo qua file/report).
 *
 * Nhung duong dan duoc phep khi con co: doi mat khau, dang xuat, xem thong tin
 * phien cua chinh minh. Moi module nghiep vu bi chan bang 403 co ma rieng de
 * frontend dieu huong sang man doi mat khau.
 */
const MUST_CHANGE_ALLOW = new Set([
  '/api/auth/change-password', '/api/auth/logout', '/api/auth/logout-all',
  '/api/auth/me', '/api/auth/sessions', '/api/auth/refresh',
]);
function assertPasswordRotated(user, reqPath = '') {
  if (!user || user.must_change_password !== true) return true;
  const p = String(reqPath || '').split('?')[0];
  if (MUST_CHANGE_ALLOW.has(p)) return true;
  // Thong bao cua chinh minh van doc duoc (khong phai du lieu nghiep vu).
  if (p.startsWith('/api/notifications')) return true;
  // Thu hoi 1 phien cua chinh minh cung phai lam duoc (bảo mật khi nghi bi lo).
  if (/^\/api\/auth\/sessions\/\d+$/.test(p)) return true;
  throw new AppError('FORBIDDEN', 'Bat buoc doi mat khau tam truoc khi tiep tuc', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
}

function signAccess(user, family) {
  if (!family) throw new AppError('AUTH', 'Thiếu phiên làm việc.', 401);
  return jwt.sign(
    {
      sub: user.id,
      sid: family, typ: 'employee',
      username: user.username,
      role: user.role,
      employee_code: user.employee_code || null,
      // P1-13: jri de doi token la duy nhat + auth_version de vo hieu hoa
      // toan bo access token khi doi mat khau / doi role / khoa tai khoan.
      jti: crypto.randomUUID(),
      av: Number(user.auth_version || 1),
    },
    JWT_SECRET,
    { expiresIn: ACCESS_TTL, algorithm: 'HS256', issuer:'bizops-erp', audience:'bizops-erp' }
  );
}
function verifyAccess(token) {
  // PHASE 2 (B9): khoa thuat toan HS256, tu choi alg:none / secret mac dinh.
  const p = jwt.verify(token, JWT_SECRET, { algorithms: JWT_ALGORITHMS, issuer:'bizops-erp', audience:'bizops-erp' });
  if (p.typ !== 'employee' || !p.sid || !Number.isSafeInteger(p.sub) || p.sub <= 0)
    throw new AppError('AUTH', 'Phiên không hợp lệ.', 401);
  return p;
}
// PHASE 2 (B10): dung chung parseBearer voi csrfGuard.
function parseBearerLocal(h) {
  try { return require('./security').parseBearer(h); } catch { return ''; }
}
function hashToken(t) { return crypto.createHash('sha256').update(t).digest('hex'); }

/** Rút gọn User-Agent -> nhãn thiết bị đọc được (Chrome / Windows). */
function deviceLabel(ua = '') {
  const s = String(ua || '').slice(0, 200);
  const browser = /Edg\//.test(s) ? 'Edge'
    : /OPR\//.test(s) ? 'Opera'
      : /Chrome\//.test(s) ? 'Chrome'
        : /Safari\//.test(s) ? 'Safari'
          : /Firefox\//.test(s) ? 'Firefox'
            : /curl/i.test(s) ? 'curl'
              : /node/i.test(s) ? 'Node'
                : 'Unknown';
  const os = /Windows/i.test(s) ? 'Windows'
    : /Android/i.test(s) ? 'Android'
      : /iPhone|iPad|iOS/i.test(s) ? 'iOS'
        : /Mac OS/i.test(s) ? 'macOS'
          : /Linux/i.test(s) ? 'Linux'
            : 'Unknown';
  return `${browser} / ${os}`;
}

/** Lay IP thong qua proxy-trust (KHONG tin X-Forwarded-For raw). */
function requestIp(req) {
  try {
    const { clientIp } = require('./security');
    return String(clientIp(req) || '').slice(0, 64);
  } catch {
    return String((req && req.ip) || '').slice(0, 64);
  }
}

/**
 * Phase 2 (P1-12): gioi han so phien dong thoi.
 * Khi login moi va vuot MAX_SESSIONS -> thu hoi token CUOI CUNG (oldest).
 */
async function enforceSessionLimit(userId) {
  const rows = await all(
    `SELECT id,session_family FROM refresh_tokens WHERE user_id=? AND revoked IS NOT TRUE
      ORDER BY created_at ASC, id ASC`,
    [userId]
  );
  if (rows.length <= MAX_SESSIONS) return [];
  const excess = rows.slice(0, rows.length - MAX_SESSIONS);
  if (!excess.length) return [];
  const placeholders = excess.map(() => '?').join(',');
  await run(
    `UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='session_limit' WHERE id IN (${placeholders})`,
    excess.map(r => r.id)
  );
  return excess.map(r => r.session_family);
}

// Always acquire the account before changing a session family.
function withUserLock(id, fn) {
  return require('./db').tx(async c => {
    const user = await c.lock('SELECT * FROM users WHERE id=?',[id]);
    if (!user) throw new AppError('AUTH','Tài khoản không tồn tại.',401);
    return fn(user,c);
  });
}

async function login(username, password, req = null) {
  const uname = String(username || '').trim();
  const ip = req ? requestIp(req) : 'unknown';
  const user = uname ? await get('SELECT * FROM users WHERE username=?', [uname]) : null;
  // PHASE 2 (B1): backoff cap username+ip. Chi CHAN SOM khi tai khoan KHONG ton
  // tai (chong spray/enumeration ma khong ton chi phi bcrypt). Voi tai khoan
  // that, bo dem khoa chuan ben duoi quyet dinh (tranh bi chiem khoa admin).
  if (!user) {
    try {
      const pair = await get('SELECT * FROM login_throttles WHERE username=? AND ip=?', [uname.toLowerCase(), ip]);
      const pairUntil = pair && parseUtc(pair.locked_until);
      if (pairUntil && pairUntil > new Date()) {
        throw new AppError('AUTH', 'Tai khoan bi khoa tam thoi, thu lai sau 15 phut', 401);
      }
    } catch (e) { if (e instanceof AppError) throw e; /* bang chua migrate -> bo qua */ }
  }
  // PHASE 2 (B9): luon bcrypt.compare (ke ca user khong ton tai) + thong bao dong nhat.
  const hashToCheck = user ? user.password_hash : DUMMY_HASH;
  let okPwd = false;
  try { okPwd = await bcrypt.compare(String(password || ''), hashToCheck); } catch { okPwd = false; }
  if (!user || !okPwd) {
    // Dem sai theo cua so thoi gian; reset khi dang nhap dung.
    if (user) {
      const now = new Date();
      const winStart = parseUtc(user.failed_window_start);
      const winExpired = !winStart || (now.getTime() - winStart.getTime()) > LOCK_WINDOW_MINUTES * 60000;
      const failed = winExpired ? 1 : (Number(user.failed_attempts || 0) + 1);
      if (failed >= LOCK_THRESHOLD) {
        const until = utcSql(new Date(now.getTime() + LOCK_MINUTES * 60000));
        await run('UPDATE users SET failed_attempts=?, failed_window_start=?, locked_until=? WHERE id=?', [failed, utcSql(now), until, user.id]);
        authCacheInvalidate(user.id);
        await bumpAuthVersion(user.id);
      } else if (winExpired) {
        await run('UPDATE users SET failed_attempts=1, failed_window_start=? WHERE id=?', [utcSql(now), user.id]);
      } else {
        await run('UPDATE users SET failed_attempts=? WHERE id=?', [failed, user.id]);
      }
    }
    // Backoff cap username+ip.
    try {
      const now = new Date();
      const pair = await get('SELECT * FROM login_throttles WHERE username=? AND ip=?', [uname.toLowerCase(), ip]);
      const winStart = pair && parseUtc(pair.window_start);
      const winExpired = !pair || !winStart || (now.getTime() - winStart.getTime()) > LOCK_WINDOW_MINUTES * 60000;
      const fails = winExpired ? 1 : (Number((pair && pair.fails) || 0) + 1);
      if (fails >= PAIR_THRESHOLD) {
        const until = utcSql(new Date(now.getTime() + PAIR_LOCK_MINUTES * 60000));
        await run(
          'INSERT INTO login_throttles(username,ip,fails,window_start,locked_until) VALUES(?,?,?,?,?) ON CONFLICT(username,ip) DO UPDATE SET fails=excluded.fails, window_start=excluded.window_start, locked_until=excluded.locked_until',
          [uname.toLowerCase(), ip, fails, utcSql(now), until]
        );
      } else if (!pair || winExpired) {
        await run(
          'INSERT INTO login_throttles(username,ip,fails,window_start,locked_until) VALUES(?,?,?,?,?) ON CONFLICT(username,ip) DO UPDATE SET fails=excluded.fails, window_start=excluded.window_start, locked_until=NULL',
          [uname.toLowerCase(), ip, fails, utcSql(now), null]
        );
      } else {
        await run('UPDATE login_throttles SET fails=? WHERE username=? AND ip=?', [fails, uname.toLowerCase(), ip]);
      }
    } catch (e) { if (e instanceof AppError) throw e; /* best-effort */ }
    throw new AppError('AUTH', 'Sai tai khoan hoac mat khau', 401);
  }
  // PHASE 2 (B1): so sanh Date-voi-Date (khong so chuoi), thong bao khop thoi han.
  if (user.locked_until && parseUtc(user.locked_until) && parseUtc(user.locked_until) > new Date()) {
    throw new AppError('AUTH', `Tai khoan bi khoa tam thoi, thu lai sau ${LOCK_MINUTES} phut`, 401);
  }
  // IAM-01: `users.account_status` (migration 013) la trang thai TAI KHOAN do
  // quan tri dat: active | pending | locked | disabled. Truoc day cot nay chi
  // duoc doc de bao cao, KHONG ai chan dang nhap => tai khoan `disabled`/
  // `pending` (chua kich hoat, chua dat mat khau) van dang nhap duoc bang mat
  // khau cu. Chan ngay tai login, fail-closed voi moi gia tri la khac 'active'.
  assertAccountUsable(user);
  const { evicted, ...result } = await withUserLock(user.id, async (current,c) => {
    if (current.password_hash !== user.password_hash || current.auth_version !== user.auth_version ||
        (current.locked_until && parseUtc(current.locked_until) > new Date()))
      throw new AppError('AUTH','Tài khoản đã thay đổi.',401);
    assertAccountUsable(current);
    await c.run('UPDATE users SET failed_attempts=0, failed_window_start=NULL, locked_until=NULL WHERE id=?', [user.id]);
    await c.run('UPDATE login_throttles SET fails=0, window_start=NULL, locked_until=NULL WHERE username=? AND ip=?', [uname.toLowerCase(),ip]);
    const family = crypto.randomUUID();
    const refresh = crypto.randomBytes(32).toString('hex');
    const ua = req ? String(req.headers['user-agent'] || '').slice(0,200) : null;
    await c.run(`INSERT INTO refresh_tokens(user_id,token_hash,expires_at,user_agent,ip,device_label,last_used_at,session_family)
      VALUES(?,?,?,?,?,?,?,?)`, [current.id,hashToken(refresh),toSqlDateTime(new Date(Date.now()+REFRESH_DAYS*86400000)),
      ua,req ? requestIp(req) : null,ua ? deviceLabel(ua) : null,nowISO(),family]);
    const evicted = await enforceSessionLimit(current.id);
    return { evicted, token:signAccess(current,family), refresh,
      user:{id:current.id,username:current.username,role:current.role,employee_code:current.employee_code} };
  });
  for (const family of evicted) revokeLocalSessions(user.id, 'session_limit', family);
  return result;
}

// Return a sentinel on reuse so revocation commits before the HTTP 401.
async function refresh(refreshToken, req = null) {
  const invalid = () => new AppError('AUTH','Refresh token het han',401);
  if (typeof refreshToken !== 'string' || !/^[0-9a-f]{64}$/.test(refreshToken)) throw invalid();
  const h = hashToken(refreshToken);
  const pre = await get('SELECT user_id FROM refresh_tokens WHERE token_hash=?',[h]);
  if (!pre) throw invalid();
  const out = await withUserLock(pre.user_id, async (user,c) => {
    const row = await c.lock('SELECT * FROM refresh_tokens WHERE token_hash=? AND user_id=?',[h,user.id]);
    if (!row) return null;
    if (row.revoked) {
      if (row.revoked_reason === 'rotated') {
        await c.run("UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='reuse' WHERE user_id=? AND revoked IS NOT TRUE",[user.id]);
        await c.run('INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
          [user.username,'security.refresh_reuse','refresh_tokens',row.id,null,JSON.stringify({revoked_all:true})]);
        return { revoked: 'reuse' };
      }
      return null;
    }
    if (Time.isExpired(row.expires_at,new Date())) {
      await c.run("UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='expired' WHERE id=?", [row.id]);
      return { revoked: 'expired', family: row.session_family };
    }
    const ua = req ? String(req.headers['user-agent'] || '').slice(0,200) : null;
    const ip = req ? requestIp(req) : null;
    if (row.user_agent && ua && row.user_agent !== ua) {
      await c.run('UPDATE refresh_tokens SET risk_score=COALESCE(risk_score,0)+1 WHERE id=?',[row.id]);
      await c.run('INSERT INTO audit_log(actor,action,table_name,record_id) VALUES(?,?,?,?)',
        [user.username,'security.refresh_ua_mismatch','refresh_tokens',row.id]);
    }
    if (row.ip && ip && row.ip !== ip)
      await c.run('INSERT INTO audit_log(actor,action,table_name,record_id) VALUES(?,?,?,?)',
        [user.username,'security.refresh_ip_mismatch','refresh_tokens',row.id]);
    const upd = await c.run(
      'UPDATE refresh_tokens SET revoked=TRUE, revoked_reason=\'rotated\' WHERE id=? AND revoked IS NOT TRUE',
      [row.id]
    );
    if (!upd || Number(upd.changes) !== 1) {
      // Request khac da xoay vong truoc -> 401 (chi 1 request duoc phep).
      throw new AppError('AUTH', 'Refresh token het han', 401);
    }
    const _lu = parseUtc(user.locked_until);
    if (_lu && _lu > new Date()) {
      throw new AppError('AUTH', 'Tai khoan bi khoa tam thoi', 401);
    }
    // IAM-01: tai khoan bi vo hieu hoa/khoa thi KHONG duoc cap access token moi.
    assertAccountUsable(user);
    const family = row.session_family || crypto.randomUUID();
    const access = signAccess(user,family);
    const next = crypto.randomBytes(32).toString('hex');
    const r = await c.run(
      `INSERT INTO refresh_tokens(user_id,token_hash,expires_at,user_agent,ip,device_label,rotated_from_id,last_used_at,session_family)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      [
        user.id, hashToken(next), toSqlDateTime(new Date(Date.now() + REFRESH_DAYS * 86400000)),
        ua || row.user_agent, ip || row.ip, row.device_label, row.id, nowISO(), family,
      ]
    );
    // P1-8: ID ban ghi vua tao (KHONG fallback ve id token cu — se ghi
    // audit sai vao ban ghi khac).
    const newId = insertedId(r, 'refresh_tokens');
    // INV-2: audit TRONG cung transaction voi du lieu.
    await c.run(
      'INSERT INTO audit_log(actor,action,table_name,record_id,old_json,new_json) VALUES(?,?,?,?,?,?)',
      [String(user.username), 'security.refresh_rotate', 'refresh_tokens', newId, null, null]
    );
    return { token: access, refresh: next, user_id: user.id };
  });

  if (!out) throw invalid();
  if (out.revoked) {
    revokeLocalSessions(pre.user_id, out.revoked, out.family);
    throw invalid();
  }
  return { token: out.token, refresh: out.refresh };
}

/** Thu hoi 1 phien (token hien tai). */
async function logout(refreshToken, accessToken) {
  const hash = typeof refreshToken === 'string' && refreshToken ? hashToken(refreshToken) : null;
  const row = hash && await get('SELECT user_id,session_family FROM refresh_tokens WHERE token_hash=?',[hash]);
  let userId = row?.user_id;
  let family = row?.session_family;
  if (!row) {
    try {
      const token = verifyAccess(accessToken);
      userId = token.sub;
      family = token.sid;
    } catch { return { revoked:false }; }
  }
  await withUserLock(userId, async (user,c) => {
    await c.run(`UPDATE refresh_tokens SET revoked=TRUE,revoked_reason='logout' WHERE user_id=?
      AND (token_hash=? OR session_family=?) AND revoked IS NOT TRUE`, [user.id,hash,family]);
  });
  revokeLocalSessions(userId, 'logout', family);
  return { revoked:true, user_id:userId };
}

/** Thu hoi TOAN BO phien cua user. */
async function logoutAll(userId) {
  const result = await withUserLock(userId, async (user,c) => {
    const r = await c.run("UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='logout_all' WHERE user_id=? AND revoked IS NOT TRUE",[user.id]);
    return { revoked:true, changes:r.changes };
  });
  revokeLocalSessions(userId, 'logout_all');
  return result;
}

/** Danh sach phien dang active — CHI phien cua chinh user goi (P0-2 / INV-9). */
async function listSessions(userId) {
  const rows = await all(
    `SELECT id, device_label, ip, user_agent, created_at, last_used_at, expires_at
       FROM refresh_tokens
      WHERE user_id=? AND revoked IS NOT TRUE AND expires_at > ?
      ORDER BY created_at DESC, id DESC`,
    [userId, nowISO()]
  );
  return rows;
}

/** Thu hoi 1 phien theo id — phai thuoc user goi (khong IDOR). */
async function revokeSession(userId, sessionId) {
  const id = asNumericId(sessionId);
  if (id == null) throw new AppError('VALIDATION', 'Session id khong hop le', 400);
  const family = await withUserLock(userId, async (user,c) => {
    const row = await c.get('SELECT session_family FROM refresh_tokens WHERE id=? AND user_id=?',[id,user.id]);
    if (!row) throw new AppError('NOT_FOUND','Khong tim thay phien',404);
    await c.run("UPDATE refresh_tokens SET revoked=TRUE,revoked_reason='revoked_by_user' WHERE user_id=? AND (id=? OR session_family=?) AND revoked IS NOT TRUE",
      [user.id,id,row.session_family]);
    return row.session_family;
  });
  revokeLocalSessions(userId, 'revoked', family);
  return { revoked:true,id };
}

/** Tang auth_version -> vohieu hoa toan bo access token dang hieu luc. */
async function bumpAuthVersion(userId) {
  await run('UPDATE users SET auth_version = COALESCE(auth_version,1) + 1 WHERE id=?', [userId]);
  revokeLocalSessions(userId, 'auth_version_changed');
  return true;
}

// PHASE 2 (B9): 1 truy van duy nhat cho authenticate (gom dept_code + auth_version).
async function loadAuthContext(userId, employeeCode, role, family) {
  const db = require('./db');
  const key = String(userId) + ':' + family;
  let pending = _authCache.get(key);
  if (!pending) {
    const lookup = db.get(`SELECT u.auth_version,u.account_status,u.locked_until,u.must_change_password,
      u.role,u.employee_code,e.dept_code FROM users u LEFT JOIN employees e ON e.code=u.employee_code
      WHERE u.id=? AND EXISTS (SELECT 1 FROM refresh_tokens s WHERE s.user_id=u.id
        AND s.session_family=? AND s.revoked IS NOT TRUE AND s.expires_at>to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS'))`, [userId,family]);
    pending = { lookup, invalidated: false, waiters: 0 };
    _authCache.set(key, pending);
  }
  let u;
  pending.waiters++;
  try {
    u = await pending.lookup;
    if (pending.invalidated) throw new AppError('AUTH', 'Phiên làm việc đã thay đổi.', 401);
  } finally {
    if (--pending.waiters === 0 && _authCache.get(key) === pending) _authCache.delete(key);
  }
  if (!u || (role && (u.role !== role || (u.employee_code ?? null) !== (employeeCode ?? null))))
    throw new AppError('AUTH', 'Phiên làm việc không hợp lệ.', 401);
  return { av:u.auth_version ?? 1, lockedUntil:u.locked_until, deptCode:u.dept_code,
    accountStatus:u.account_status, mustChangePassword:u.must_change_password === true };
}

/**
 * Kiem tra phien cua 1 ket noi dang mo con hieu luc hay khong.
 *
 * Dung cho SSE stream: kenh mo co the song hang gio, trong khi access token
 * het han / auth_version bi bump (doi mat khau, doi role, khoa user). Neu
 * khong kiem tra dinh ky thi stream la "cua hau" ton tai vo thoi han.
 *
 * @returns {Promise<boolean>} false => phai dong ket noi
 */
async function isSessionStillValid(userId, tokenAv, identity = null) {
  try {
    const db = require('./db');
    // Bo qua cache: kiem tra dinh ky 25s/lan nen di thang DB la chap nhan duoc,
    // va cache 15s co the lam stream song them 15s sau khi bi thu hoi.
    const u = await db.get(`SELECT u.auth_version,u.locked_until,u.account_status,u.role,u.employee_code,e.dept_code
      FROM users u LEFT JOIN employees e ON e.code=u.employee_code WHERE u.id=?
      AND (?::uuid IS NULL OR EXISTS (SELECT 1 FROM refresh_tokens s WHERE s.user_id=u.id
        AND s.session_family=? AND s.revoked IS NOT TRUE AND s.expires_at>to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS')))`,
    [userId,identity?.sid ?? null,identity?.sid ?? null]);
    if (!u) return false;                       // tai khoan da bi xoa
    if (u.locked_until && new Date(u.locked_until).getTime() > Date.now()) return false;
    // IAM-01: stream phai dong khi tai khoan bi vo hieu hoa/khoa.
    if (!ACCOUNT_STATUS_OK.has(String(u.account_status || '').trim().toLowerCase())) return false;
    if (tokenAv != null && String(u.auth_version ?? 1) !== String(tokenAv)) return false;
    if (identity && (u.role !== identity.role || (u.employee_code ?? null) !== (identity.employee_code ?? null)
        || (u.dept_code ?? null) !== (identity.dept_code ?? null))) return false;
    return true;
  } catch {
    // On an unavailable identity store an SSE stream must reconnect and authenticate.
    return false;
  }
}

/**
 * ENTERPRISE-AUTH-01: doi mat khau cua CHINH user goi.
 *
 * Quy tac:
 *   - Phai biet mat khau cu (chong session bi cuop doi mat khau).
 *   - Mat khau moi >= 8 ky tu, co chu + so (policy toi thieu).
 *   - Khong duoc trung mat khau cu.
 *   - Doi xong: tang auth_version (vo hieu hoa MOI access token cu NGAY),
 *     thu hoi TOAN BO refresh session (ke ca phien hien tai) — user phai
 *     dang nhap lai. Audit trong CUNG transaction (INV-2).
 */
function checkPasswordPolicy(pw) {
  const s = String(pw || '');
  if (s.length < 8) throw new AppError('VALIDATION', 'Mat khau moi phai >= 8 ky tu', 400, { fields: ['new_password'] });
  if (s.length > 128) throw new AppError('VALIDATION', 'Mat khau moi qua dai (toi da 128 ky tu)', 400, { fields: ['new_password'] });
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) {
    throw new AppError('VALIDATION', 'Mat khau moi phai co ca chu va so', 400, { fields: ['new_password'] });
  }
  return s;
}

async function changePassword(userId, oldPassword, newPassword) {
  const uid = asNumericId(userId);
  if (uid == null) throw new AppError('VALIDATION', 'User id khong hop le', 400);
  if (!oldPassword) throw new AppError('VALIDATION', 'Thieu mat khau cu', 400, { fields: ['old_password'] });
  if (!newPassword) throw new AppError('VALIDATION', 'Thieu mat khau moi', 400, { fields: ['new_password'] });
  const pw = checkPasswordPolicy(newPassword);
  const db = require('./db');
  const { writeAudit } = require('./audit');
  const user = await db.get('SELECT * FROM users WHERE id=?', [uid]);
  if (!user) throw new AppError('NOT_FOUND', 'Khong tim thay tai khoan', 404);
  const okPwd = await bcrypt.compare(String(oldPassword), user.password_hash);
  if (!okPwd) throw new AppError('AUTH', 'Mat khau cu khong dung', 401);
  const sameAsOld = await bcrypt.compare(pw, user.password_hash);
  if (sameAsOld) throw new AppError('VALIDATION', 'Mat khau moi khong duoc trung mat khau cu', 400, { fields: ['new_password'] });
  const hash = await bcrypt.hash(pw, 10);
  await db.tx(async (c) => {
    const current = await c.lock('SELECT password_hash,auth_version FROM users WHERE id=?', [uid]);
    if (!current || current.password_hash !== user.password_hash || current.auth_version !== user.auth_version)
      throw new AppError('AUTH', 'Tài khoản đã thay đổi.', 401);
    await c.run('UPDATE users SET password_hash=?, failed_attempts=0, failed_window_start=NULL, locked_until=NULL, must_change_password=FALSE, auth_version = COALESCE(auth_version,1) + 1 WHERE id=?', [hash, uid]);
    await c.run(
      "UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='password_change' WHERE user_id=? AND revoked IS NOT TRUE",
      [uid]
    );
    await writeAudit(c, String(user.username), 'security.password_change', 'users', uid, null, { changed: true });
  });
  revokeLocalSessions(uid, 'password_changed');
  logger.info('password changed — thu hoi toan bo session', { user_id: uid });
  return { changed: true };
}

// PHASE 2 (B9): doi role + khoa/mor khoa user — deu bumpAuthVersion de token cu 401 ngay.
// Dung trong API quan tri (thieu truoc day nen bumpAuthVersion "khong ai goi").
const VALID_ROLES = require('./roles').VALID_ROLES;
async function setUserRole(targetId, newRole, actorUsername) {
  const rid = asNumericId(targetId);
  if (rid == null) throw new AppError('VALIDATION', 'User id khong hop le', 400);
  if (!VALID_ROLES.includes(String(newRole))) throw new AppError('VALIDATION', 'Role khong hop le', 400, { fields: ['role'] });
  const db = require('./db');
  const { writeAudit } = require('./audit');
  const u = await db.get('SELECT * FROM users WHERE id=?', [rid]);
  if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay tai khoan', 404);
  const oldRole = u.role;
  await db.tx(async (c) => {
    await c.run('UPDATE users SET role=?, auth_version = COALESCE(auth_version,1) + 1 WHERE id=?', [String(newRole), rid]);
    await writeAudit(c, String(actorUsername || 'system'), 'security.role_change', 'users', rid, { role: oldRole }, { role: String(newRole) });
  });
  // REALTIME: role doi => token cu bi vo hieu => dong SSE de client bat buoc
  // dang nhap lai va nhan dung quyen moi (khong giu stream voi quyen cu).
  try { require('./notify-hub').closeUser(rid, 'role_changed'); } catch { /* bo qua */ }
  authCacheInvalidate(rid);
  logger.warn('role changed — auth_version bumped', { user_id: rid, oldRole, newRole });
  return { id: rid, role: String(newRole) };
}

async function lockUser(targetId, actorUsername, minutes = LOCK_MINUTES) {
  const rid = asNumericId(targetId);
  if (rid == null) throw new AppError('VALIDATION', 'User id khong hop le', 400);
  const mins = Math.max(1, Math.min(Number(minutes) || LOCK_MINUTES, 24 * 60));
  const until = utcSql(new Date(Date.now() + mins * 60000));
  const db = require('./db');
  const { writeAudit } = require('./audit');
  const u = await db.get('SELECT * FROM users WHERE id=?', [rid]);
  if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay tai khoan', 404);
  await db.tx(async (c) => {
    await c.run('UPDATE users SET locked_until=?, auth_version = COALESCE(auth_version,1) + 1 WHERE id=?', [until, rid]);
    await writeAudit(c, String(actorUsername || 'system'), 'security.lock', 'users', rid, null, { locked_until: until });
  });
  authCacheInvalidate(rid);
  // REALTIME: user bi khoa => dong SSE ngay (neu khong, tai khoan bi khoa van
  // tiep tuc nhan thong bao noi bo qua stream dang mo).
  try { require('./notify-hub').closeUser(rid, 'locked'); } catch { /* bo qua */ }
  return { id: rid, locked_until: until };
}

async function adminResetPassword(targetId, newPassword, actorUsername) {
  const rid = asNumericId(targetId);
  if (rid == null) throw new AppError('VALIDATION', 'User id khong hop le', 400);
  const pw = checkPasswordPolicy(newPassword);
  const db = require('./db');
  const { writeAudit } = require('./audit');
  const u = await db.get('SELECT * FROM users WHERE id=?', [rid]);
  if (!u) throw new AppError('NOT_FOUND', 'Khong tim thay tai khoan', 404);
  const hash = await bcrypt.hash(pw, 10);
  await db.tx(async (c) => {
    // IAM-02: mat khau do quan tri dat lai la mat khau TAM => buoc doi o lan
    // dang nhap ke tiep (nguoi dung cuoi khong giu mat khau do admin biet).
    await c.run('UPDATE users SET password_hash=?, failed_attempts=0, failed_window_start=NULL, locked_until=NULL, must_change_password=TRUE, auth_version = COALESCE(auth_version,1) + 1 WHERE id=?', [hash, rid]);
    await c.run(
      "UPDATE refresh_tokens SET revoked=TRUE, revoked_reason='password_change' WHERE user_id=? AND revoked IS NOT TRUE",
      [rid]
    );
    await writeAudit(c, String(actorUsername || 'system'), 'security.password_reset', 'users', rid, null, { changed: true });
  });
  authCacheInvalidate(rid);
  try { require('./notify-hub').closeUser(rid, 'password_reset'); } catch { /* bo qua */ }
  return { id: rid, changed: true };
}

// Several routers mounted on /api run this guard before matching the route.
// Never carry a verified identity to another request, even on the same socket.
const verifiedReads = new WeakMap();

async function authenticate(req, res, next) {  // dev-only: x-user-code (mac dinh TAT)
  // F-07: header dinh danh dev chi duoc chap nhan khi BAT TUONG MINH
  // (DEV_IDENTITY_HEADER=1) va khong phai production (config.js fail-fast).
  // Moi truong hop khac: tu choi, KHONG dat req.userDev.
  if (req.headers['x-user-code']) {
    const devIdentity = require('../config').DEV_IDENTITY_ENABLED === true;
    if (!devIdentity) {
      logger.warn('x-user-code bi tu choi', { code: String(req.headers['x-user-code']).slice(0, 40), env: process.env.NODE_ENV || 'unset' });
      return next(new AppError('FORBIDDEN', 'x-user-code khong duoc phep (chi dev khi bat DEV_IDENTITY_HEADER)', 403));
    }
    logger.warn('x-user-code dev-only', { code: req.headers['x-user-code'] });
    req.userDev = String(req.headers['x-user-code']);
  }
  // SPA dung httpOnly cookie (credentials:include) — uu tien Bearer, fallback cookie
  // PHASE 2 (B10): dung chung parseBearer voi csrfGuard.
  const token = parseBearerLocal(req.headers.authorization || '') || (req.cookies && req.cookies.access_token) || '';
  if (!token) return next(new AppError('AUTH', 'Thieu token', 401));
  const read = req.method === 'GET' || req.method === 'HEAD';
  const verified = read && verifiedReads.get(req);
  if (verified && verified.token === token && verified.user === req.user &&
      verified.url === req.originalUrl && verified.expiresAt > Date.now()) return next();
  let p;
  try {
    p = verifyAccess(token);
  } catch {
    return next(new AppError('AUTH', 'Token het han hoac khong hop le', 401));
  }
  // av phai duoc truyen tiep: SSE stream dung req.user.av de kiem tra dinh ky
  // (isSessionStillValid). Thieu av => kiem tra version bi bo qua => stream song
  // mai sau khi doi mat khau / doi role / khoa tai khoan.
  req.user = { id: p.sub, username: p.username, role: p.role, employee_code: p.employee_code, av: p.av };
  Object.defineProperty(req.user, 'sid', { value:p.sid });
  req.tokenExpiresAt = Number(p.exp) * 1000;
  // Phase 2 (P1-13) + B9: auth_version — doi mat khau / doi role / khoa user
  // => token cu 401 NGAY. Fail-closed: loi DB => 503, khong next().
  try {
    const ctx = await loadAuthContext(p.sub, req.user.employee_code, p.role, p.sid);
    if (ctx.deptCode) req.user.dept_code = ctx.deptCode;
    if (ctx.mustChangePassword === true) req.user.must_change_password = true;
    const lu = parseUtc(ctx.lockedUntil);
    if (lu && lu > new Date()) {
      return next(new AppError('AUTH', 'Tai khoan bi khoa tam thoi', 401));
    }
    // IAM-01: access token dang song nhung tai khoan da bi `disabled`/`locked`/
    // `pending` => tu choi ngay (khong doi token het han).
    assertAccountUsable({ account_status: ctx.accountStatus });
    if (p.av == null || String(p.av) !== String(ctx.av)) {
      logger.warn('access token bi vohieu hoa (auth_version thay doi)', { user_id: p.sub });
      return next(new AppError('AUTH', 'Token het han hoac khong hop le', 401));
    }
    // IAM-02: mat khau tam chua doi => chan moi module nghiep vu (tru doi mat khau
    // / dang xuat / xem phien cua chinh minh).
    assertPasswordRotated({ must_change_password: ctx.mustChangePassword === true }, req.originalUrl || req.url);
  } catch (e) {
    if (e instanceof AppError) return next(e);
    logger.warn('auth_version check fail (fail-closed 503)', { code: e.code || 'AUTH_LOOKUP', request_id: req.requestId });
    return next(new AppError('INTERNAL', 'Khong xac thuc duoc phien (loi dich vu)', 503));
  }
  if (read) verifiedReads.set(req, {
    token, user: Object.freeze(req.user), url: req.originalUrl, expiresAt: req.tokenExpiresAt,
  });
  const selfService = /^\/api\/auth\/(?:logout-all|change-password|sessions\/\d+)\/?(?:\?|$)/i.test(req.originalUrl || '');
  if (!['GET','HEAD','OPTIONS'].includes(req.method) && !selfService) {
    const identity = { ...req.user, sid:p.sid };
    return require('./db').mutationGuard.run(c => verifyMutationIdentity(c, identity, req.tokenExpiresAt), next);
  }
  return next();
}

async function verifyMutationIdentity(c, user, expiresAt) {
  const row = await c.get(`SELECT role,employee_code,auth_version,account_status,locked_until,must_change_password
    FROM users WHERE id=? FOR SHARE`, [user.id]);
  if (!row || expiresAt <= Date.now() || row.role !== user.role || row.must_change_password ||
      String(row.auth_version) !== String(user.av) || (row.employee_code ?? null) !== (user.employee_code ?? null) ||
      (row.locked_until && parseUtc(row.locked_until) > new Date()))
    throw new AppError('AUTH', 'Phiên làm việc đã thay đổi.', 401);
  assertAccountUsable(row);
  const live = await c.get(`SELECT id FROM refresh_tokens WHERE user_id=? AND session_family=?
    AND revoked IS NOT TRUE AND expires_at>to_char(clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD HH24:MI:SS') FOR SHARE`, [user.id,user.sid]);
  if (!live) throw new AppError('AUTH','Phiên đã bị thu hồi.',401);
  if (row.employee_code) {
    const emp = await c.get('SELECT dept_code FROM employees WHERE code=? FOR SHARE', [row.employee_code]);
    if (!emp || (emp.dept_code ?? null) !== (user.dept_code ?? null))
      throw new AppError('FORBIDDEN', 'Phòng ban đã thay đổi.', 403);
  }
}

let rolesCache = null;
function loadRoles() {
  if (!rolesCache) {
    rolesCache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs/contract/roles-permissions.json'), 'utf8'));
  }
  return rolesCache;
}
function requirePerm(perm) {
  return (req, res, next) => {
    const role = req.user && req.user.role;
    if (!role) return next(new AppError('AUTH', 'Chua dang nhap', 401));
    const matrix = loadRoles().matrix || {};
    const allowed = matrix[perm] || [];
    if (allowed.includes('*') || allowed.includes(role)) return next();
    // Phase 6 (OPS-04): log MOI quyet dinh RBAC 403 kem user/role/dept/resource
    // => truy vet duoc IDOR va "sai quyen".
    try {
      require('./logger').warn('RBAC 403 — quyen bi tu choi', {
        user: req.user.username || null,
        role,
        dept: (req.user && req.user.dept_code) || null,
        perm,
        resource: req.originalUrl || req.url || null,
        method: req.method,
        request_id: req.requestId || null,
      });
    } catch (logErr) { void logErr; /* best-effort: log RBAC that bai khong duoc chan 403 */ }
    return next(new AppError('FORBIDDEN', `Vai ${role} khong co quyen ${perm}`, 403));
  };
}
function filterEmployeeRow(row, role) {
  const allow = (loadRoles().field_filter || {})['employees.salary_base'];
  if (!row) return row;
  if (allow && allow.allow.includes(role)) return row;
  const copy = { ...row };
  // SEC-FIELDS: payroll_preview duoc TINH TU salary_base nen cung la du lieu luong
  // -> phai xoa cung, neu khong se ro ri so tien qua field dan xuat.
  delete copy.salary_base;
  delete copy.payroll_preview;
  delete copy.gross;
  return copy;
}
function userPermissions(role) {
  const matrix = loadRoles().matrix || {};
  return Object.keys(matrix).filter((p) => matrix[p].includes('*') || matrix[p].includes(role));
}

module.exports = {
  login, refresh, logout, logoutAll, authenticate, requirePerm, filterEmployeeRow,
  userPermissions, signAccess, verifyAccess, actorId, deviceLabel, listSessions, revokeSession,
  bumpAuthVersion, changePassword, checkPasswordPolicy, setUserRole, lockUser, adminResetPassword,
  assertAccountUsable,
  assertPasswordRotated,
  loadAuthContext, authCacheInvalidate, isSessionStillValid,
  ACCESS_TTL, ACCESS_TTL_MINUTES, REFRESH_DAYS, MAX_SESSIONS,
  LOCK_MINUTES, LOCK_THRESHOLD, LOCK_WINDOW_MINUTES, VALID_ROLES,
};
