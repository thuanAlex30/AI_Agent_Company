const express = require('express');
const {
  login, refresh, logout, logoutAll, authenticate, userPermissions,
  listSessions, revokeSession, changePassword, setUserRole, lockUser, adminResetPassword,
} = require('../common/auth');
const { ok, fail, AppError } = require('../common/errors');
const { loginLimiter, loginUserLimiter, refreshLimiter, changePasswordLimiter, newCsrfToken } = require('../common/security');
const { requirePerm } = require('../common/auth');

const router = express.Router();

// SEC-04 / AUTH-COOKIE-001: cookie phai dung chuan production.
//   - httpOnly: JS khoc doc duoc token -> chong XSS exfil.
//   - secure: chi gui qua HTTPS (production).
//   - sameSite: 'lax' cho SPA cung-site; 'strict' neu COOKIE_SAMESITE=strict.
// Cookie xoa (clearCookie) PHAI dung DUNG cac thuoc tinh giong luc set
// (neu khong, trinh duyet khong xoa duoc cookie).
function secureFlag() {
  const isProd = process.env.NODE_ENV === 'production';
  const v = process.env.COOKIE_SECURE;
  return v === undefined || v === ''
    ? isProd
    : !(v === '0' || v.toLowerCase() === 'false');
}
function cookieOptions(maxAgeMs) {
  const sameSite = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
  // PHASE 3 (D6): cookie Secure chi hoat dong qua HTTPS. Mac dinh bat o prod;
  // co the ep bat/tat bang COOKIE_SECURE (vd tat khi dev qua http, bat khi
  // TLS terminate o nginx/Caddy/Traefik phia truoc).
  const secure = secureFlag();
  return {
    httpOnly: true,
    secure,
    sameSite: sameSite === 'strict' ? 'strict' : sameSite === 'none' ? 'none' : 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

// Phase 2 (P1-16): CSRF token cookie — KHONG httpOnly (FE can doc de gui
// header X-CSRF-Token). Gia tri random 32 bytes.
function csrfCookieOptions(maxAgeMs) {
  const sameSite = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
  return {
    httpOnly: false,
    secure: secureFlag(),
    sameSite: sameSite === 'strict' ? 'strict' : sameSite === 'none' ? 'none' : 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

const ACCESS_MAX_AGE = 30 * 60 * 1000;   // Phase 2 (P1-13): access 30p
const REFRESH_MAX_AGE = 7 * 86400000;
const CSRF_MAX_AGE = REFRESH_MAX_AGE;

function issueCsrf(res) {
  const token = newCsrfToken();
  res.cookie('csrf_token', token, csrfCookieOptions(CSRF_MAX_AGE));
  return token;
}

// PHASE 2 (B4): cookie httpOnly la kenh chinh — body KHONG tra token/refresh
// (giua csrf_token de FE dung). Chi tra token trong body khi ALLOW_BEARER=1
// (client khong-trinh-duyet) hoac NODE_ENV=test (test dung Bearer).
function isBearerMode() {
  if ((process.env.ALLOW_BEARER || '') === '1') return true;
  if (process.env.NODE_ENV === 'test') return true;
  return false;
}
function authBody(out, csrf) {
  if (isBearerMode()) return { ...out, csrf_token: csrf };
  // Che do cookie: chi tra user + csrf_token, KHONG tra token/refresh.
  return { user: out.user, csrf_token: csrf };
}

router.post('/login', loginLimiter, loginUserLimiter, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const out = await login(username, password, req);
    // httpOnly cookie cho ca access + refresh — SPA dung credentials:include, khong can Bearer
    res.cookie('access_token', out.token, cookieOptions(ACCESS_MAX_AGE));
    res.cookie('refresh_token', out.refresh, cookieOptions(REFRESH_MAX_AGE));
    const csrf = issueCsrf(res);
    return ok(res, authBody(out, csrf));
  } catch (e) { return fail(res, e); }
});

router.post('/refresh', refreshLimiter, async (req, res) => {
  try {
    const t = (req.body && req.body.refresh) || req.cookies?.refresh_token;
    const out = await refresh(t, req);
    res.cookie('access_token', out.token, cookieOptions(ACCESS_MAX_AGE));
    res.cookie('refresh_token', out.refresh, cookieOptions(REFRESH_MAX_AGE));
    const csrf = issueCsrf(res);
    return ok(res, authBody(out, csrf));
  } catch (e) { return fail(res, e); }
});

// ---------------------------------------------------------------------------
// Kich hoat tai khoan bang token MOT LAN (migration 013: user_activation_tokens
// chi luu hash, co han). Truoc day activateAccount() co trong service nhung
// KHONG co route => token duoc phat hanh ma khong bao gio dung duoc, tai khoan
// provisioning nam `pending` vinh vien.
//
// Bao mat:
//  - PUBLIC (nguoi dung chua dang nhap duoc) nhung rate-limit chat + token dai.
//  - Loi tra ve CHUNG MOT thong bao: khong tiet lo tai khoan co ton tai hay khong.
//  - Mat khau phai dat policy (kiem tra trong activateAccount).
// ---------------------------------------------------------------------------
router.post('/activate', changePasswordLimiter, async (req, res) => {
  const { activateAccount } = require('../modules/iam/provision-service');
  const { token, password } = req.body || {};
  const GENERIC = 'Link kich hoat khong hop le hoac da het han.';
  if (!token || !password) return fail(res, new AppError('VALIDATION', GENERIC, 400));
  try {
    await activateAccount(String(token), String(password));
    return ok(res, { activated: true });
  } catch (e) {
    // Khong phan biet "khong ton tai"/"het han"/"da dung" ra ngoai.
    if (e.code === 'INVALID_TOKEN') return fail(res, new AppError('AUTH', GENERIC, 400));
    if (e.code === 'VALIDATION') return fail(res, new AppError('VALIDATION', 'Mat khau chua dap ung chinh sach.', 400));
    return fail(res, e);
  }
});

router.post('/logout', async (req, res) => {
  try {
    const t = (req.body && req.body.refresh) || req.cookies?.refresh_token;
    const out = await logout(t);
    // REALTIME: dong ket noi SSE cua user nay. Neu khong, token da thu hoi
    // nhung stream van song => tiep tuc nhan thong bao noi bo sau khi dang xuat.
    //
    // Route nay KHONG co `authenticate` (phai goi duoc ca khi token het han),
    // nen thu ba nguon theo thu tu: user_id tu refresh token -> user_id tu
    // access token (verify tai cho, bo qua het han) -> khong biet thi thoi.
    try {
      const hub = require('../common/notify-hub');
      let targetId = out && out.user_id ? Number(out.user_id) : null;
      if (!targetId) {
        const bearer = require('../common/security').parseBearer(req.headers.authorization || '');
        if (bearer) {
          const payload = require('../common/auth').verifyAccess(bearer);
          if (payload && payload.sub) targetId = Number(payload.sub);
        }
      }
      if (targetId) hub.closeUser(targetId, 'logout');
    } catch { /* token het han/hong: bo qua, khong lam hong logout */ }
    // clearCookie PHAI dung cung options (path/sameSite/secure) neu set.
    const opts = cookieOptions(0);
    res.clearCookie('access_token', opts);
    res.clearCookie('refresh_token', opts);
    res.clearCookie('csrf_token', csrfCookieOptions(0));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// Phase 2 (P1-12): thu hoi TOAN BO phien (dung khi nghi bi can doi mat khau).
router.post('/logout-all', authenticate, async (req, res) => {
  try {
    const out = await logoutAll(req.user.id);
    // REALTIME: dong MOI ket noi cua user (moi tab/thiet bi).
    try { require('../common/notify-hub').closeUser(req.user.id, 'logout_all'); } catch { /* bo qua */ }
    const opts = cookieOptions(0);
    res.clearCookie('access_token', opts);
    res.clearCookie('refresh_token', opts);
    res.clearCookie('csrf_token', csrfCookieOptions(0));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// GET /api/auth/me — tra kem `dept_code` + `scope.depts` (Phase 3, 4.1) de FE
// hien thi pham vi du lieu va debug.
router.get('/me', authenticate, async (req, res) => {
  try {
    const { resolveScope } = require('../common/scope');
    const s = resolveScope(req.user);
    return ok(res, {
      user: req.user,
      permissions: userPermissions(req.user.role),
      dept_code: req.user.dept_code || null,
      must_change_password: req.user.must_change_password === true,
      scope: {
        role: s.role,
        dept: s.dept,
        user_dept: s.userDept,
        all_depts: s.allDepts,
        depts: s.allDepts ? 'ALL' : s.depts,
        denied: s.denied,
      },
    });
  } catch (e) { return fail(res, e); }
});

// ENTERPRISE-AUTH-01: doi mat khau cua chinh user goi (can CSRF + auth).
// Doi xong thu hoi TOAN BO session (ke ca phien hien tai) => FE phai login lai.
// PHASE 2 (B9): rate-limit rieng (chong brute-force old_password).
router.post('/change-password', authenticate, changePasswordLimiter, async (req, res) => {
  try {
    const out = await changePassword(
      req.user.id,
      (req.body && req.body.old_password) || null,
      (req.body && req.body.new_password) || null
    );
    // REALTIME: mat khau doi => moi phien cu bi thu hoi => phai dong SSE,
    // neu khong ke tan cong dang giu stream se tiep tuc doc thong bao.
    try { require('../common/notify-hub').closeUser(req.user.id, 'password_changed'); } catch { /* bo qua */ }
    const opts = cookieOptions(0);
    res.clearCookie('access_token', opts);
    res.clearCookie('refresh_token', opts);
    res.clearCookie('csrf_token', csrfCookieOptions(0));
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

// Phase 2 (P1-12): quan ly phien — CHI phien cua chinh user goi (INV-9).
router.get('/sessions', authenticate, async (req, res) => {
  try { return ok(res, await listSessions(req.user.id)); }
  catch (e) { return fail(res, e); }
});
router.delete('/sessions/:id', authenticate, async (req, res) => {
  try { return ok(res, await revokeSession(req.user.id, req.params.id)); }
  catch (e) { return fail(res, e); }
});

// PHASE 2 (B9): API quan tri — doi role / khoa user / reset mat khau.
// Truoc day khong co API nao goi bumpAuthVersion => token cu van song.
// Moi thao tac deu bump auth_version => access token cu bi tu choi ngay.
router.post('/users/:id/role', authenticate, requirePerm('users.write'), async (req, res) => {
  try {
    const out = await setUserRole(req.params.id, (req.body && req.body.role) || null, req.user.username);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/users/:id/lock', authenticate, requirePerm('users.write'), async (req, res) => {
  try {
    const out = await lockUser(req.params.id, req.user.username, (req.body && req.body.minutes) || undefined);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});
router.post('/users/:id/reset-password', authenticate, requirePerm('users.write'), async (req, res) => {
  try {
    const out = await adminResetPassword(req.params.id, (req.body && req.body.new_password) || null, req.user.username);
    return ok(res, out);
  } catch (e) { return fail(res, e); }
});

module.exports = router;

