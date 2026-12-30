// services/customer.js — goi API tai khoan khach hang (/api/public/customer/*)
//
// Phien nam trong cookie httpOnly (cust_access / cust_refresh) do backend dat.
// JS chi doc duoc cookie CSRF (cust_csrf) de gui kem header X-CSRF-Token.
// KHONG luu token vao localStorage (XSS se lay duoc).
//
// REFRESH KHI ACCESS TOKEN HET HAN:
//   - 401 => thu refresh bang cookie cust_refresh DUNG MOT LAN.
//   - SINGLE-FLIGHT: nhieu request cung 401 chi dung CHUNG mot lan refresh
//     (neu moi request tu refresh, token rotation o backend se thay token cu
//     bi dung lai => hieu nham la REUSE va thu hoi toan bo phien).
//   - Retry toi da 1 lan, khong bao gio lap vo han.
//   - Refresh that bai => clear trang thai auth + bao cho store dieu huong.
import { request } from './http.js';

const CSRF_COOKIE = 'cust_csrf';
// Endpoint khong duoc kich hoat refresh (chinh no hoac dang nhap/dang ky).
const NO_REFRESH = [
  '/api/public/customer/refresh',
  '/api/public/customer/login',
  '/api/public/customer/logout',
  '/api/public/customer/logout-all',
  '/api/public/customer/register',
  '/api/public/customer/reset-password',
  // An expired OTP can itself return 401. Never replay a verification attempt.
  '/api/public/customer/orders/link',
];

export function csrfToken() {
  try {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + CSRF_COOKIE + '=([^;]+)'));
    return m ? decodeURIComponent(m[1]) : '';
  } catch { return ''; }
}

// Callback do store/auth.js dang ky (tranh import vong).
let onSessionExpired = () => {};
export function setSessionExpiredHandler(fn) { onSessionExpired = typeof fn === 'function' ? fn : () => {}; }

// Single-flight: promise cua lan refresh dang chay. Moi request 401 trong luc
// do await CHUNG promise nay thay vi refresh rieng.
let refreshing = null;
let generation = 0;
let session = new AbortController();
let refreshSerial = 0;
export const sessionChangeKey = 'bizops-auth-change';
function sessionMarker() {
  try { return localStorage.getItem(sessionChangeKey); } catch { return null; }
}
export function announceSessionChange() {
  try { localStorage.setItem(sessionChangeKey, crypto.randomUUID()); } catch { /* Storage is optional. */ }
}
export function resetSession() {
  generation++;
  refreshing = null;
  const previous = session;
  session = new AbortController();
  previous.abort();
}
export const sessionGeneration = () => generation;
export function captureSession() {
  const start = generation;
  const marker = sessionMarker();
  return () => start === generation && marker === sessionMarker();
}
function checkSession(start, marker) {
  if (start !== generation || marker !== sessionMarker()) throw Object.assign(new Error('Phiên đã thay đổi.'), {code:'SESSION_CHANGED'});
}

async function withSessionLock(signal, operation) {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) return operation();
  const wait = new AbortController();
  const cancel = () => wait.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 15000);
  let entered = false;
  try {
    if (signal.aborted) cancel();
    return await locks.request('bizops-customer-session', { signal: wait.signal }, () => {
      entered = true;
      clearTimeout(timer);
      return operation();
    });
  } catch (error) {
    if (entered) throw error;
    if (wait.signal.aborted) throw Object.assign(new Error('Không thể chờ làm mới phiên.'), { code: signal.aborted ? 'SESSION_CHANGED' : 'TIMEOUT' });
    return operation();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

function doRefresh(start, marker, serial, sentCsrf, force = false) {
  if (!refreshing) {
    const signal = session.signal;
    refreshing = withSessionLock(signal, async () => {
      checkSession(start, marker);
      const currentCsrf = csrfToken();
      if (!force && (serial !== refreshSerial || (currentCsrf && currentCsrf !== sentCsrf))) return null;
      const result = await raw('/api/public/customer/refresh', 'POST', {}, {}, signal);
      checkSession(start, marker);
      refreshSerial++;
      return result?.account ?? null;
    }).catch((error) => {
      checkSession(start, marker);
      if (error.status === 401) onSessionExpired();
      throw error;
    })
      .finally(() => { if (generation === start) refreshing = null; });
  }
  return refreshing;
}

function raw(path, method, body, headers = {}, signal) {
  const token = csrfToken();
  return request(path, {
    method, signal,
    headers: { ...headers, ...(token ? { 'X-CSRF-Token': token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function isAuthExpired(e) {
  return e && e.status === 401;
}

// Mutation can CSRF khi dang dung cookie phien + tu refresh 1 lan khi 401.
export async function mut(path, method, body, headers = {}, signal) {
  const start = generation;
  const marker = sessionMarker();
  const serial = refreshSerial;
  const sentCsrf = csrfToken();
  const requestSignal = signal ? AbortSignal.any([signal, session.signal]) : session.signal;
  const send = () => raw(path, method, body, headers, requestSignal);
  let result;
  try { result = await send(); }
  catch (e) {
    checkSession(start, marker);
    const guestCheckout = path.startsWith('/api/public/orders') && !sentCsrf;
    if (!isAuthExpired(e) || guestCheckout || NO_REFRESH.includes(path)) throw e;
    await doRefresh(start, marker, serial, sentCsrf);
    checkSession(start, marker);
    try { result = await send(); }
    catch (error) {
      checkSession(start, marker);
      if (isAuthExpired(error)) onSessionExpired();
      throw error;
    }
  }
  checkSession(start, marker);
  return result;
}
const authGet = (path, signal) => mut(path,'GET',undefined,{},signal);
async function changeSession(path, body) {
  const start = generation;
  const marker = sessionMarker();
  return withSessionLock(session.signal, async () => {
    checkSession(start, marker);
    const result = await mut(path, 'POST', body);
    announceSessionChange();
    return result;
  });
}

export const customerApi = {
  me: () => authGet('/api/public/customer/me'),
  login: (email, password) => changeSession('/api/public/customer/login', { email, password }),
  register: (body) => mut('/api/public/customer/register', 'POST', body),
  refresh: () => doRefresh(generation, sessionMarker(), refreshSerial, csrfToken(), true).then((account) => ({ account })),
  logout: () => changeSession('/api/public/customer/logout', {}),
  logoutAll: () => changeSession('/api/public/customer/logout-all', {}),
  forgotPassword: (email) => mut('/api/public/customer/forgot-password', 'POST', { email }),
  resetPassword: (token, password) => mut('/api/public/customer/reset-password', 'POST', { token, password }),
  changePassword: (old_password, new_password) => mut('/api/public/customer/change-password', 'POST', { old_password, new_password }),
  updateProfile: (body) => mut('/api/public/customer/me', 'PATCH', body),
  addresses: () => authGet('/api/public/customer/addresses'),
  addAddress: (body) => mut('/api/public/customer/addresses', 'POST', body),
  updateAddress: (id, body) => mut(`/api/public/customer/addresses/${encodeURIComponent(id)}`, 'PATCH', body),
  deleteAddress: (id) => mut(`/api/public/customer/addresses/${encodeURIComponent(id)}`, 'DELETE'),
  orders: (q = '', signal) => authGet('/api/public/customer/orders' + (q ? `?${q}` : ''), signal),
  order: (code, signal) => authGet(`/api/public/customer/orders/${encodeURIComponent(code)}`, signal),
  linkOrder: (body) => mut('/api/public/customer/orders/link', 'POST', body),
  requestLinkOtp: (code) => mut('/api/public/customer/orders/link/request-otp', 'POST', { code }),
  requestVerification: (target_type) => mut('/api/public/customer/verification/request', 'POST', { target_type }),
  confirmVerification: (token) => mut('/api/public/customer/verification/confirm', 'POST', { token }),
};
