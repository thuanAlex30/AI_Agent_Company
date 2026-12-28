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
export function resetSession() { generation++; refreshing = null; }
export const sessionGeneration = () => generation;
function checkSession(start) {
  if (start !== generation) throw Object.assign(new Error('Phiên đã thay đổi.'), {code:'SESSION_CHANGED'});
}

function doRefresh() {
  if (!refreshing) {
    const start = generation;
    refreshing = raw('/api/public/customer/refresh', 'POST', {})
      .then((d) => (d && d.account ? d.account : null))
      .catch((e) => { if (generation === start && e.status === 401) onSessionExpired(); throw e; })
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
  const send = () => raw(path, method, body, headers, signal);
  let result;
  try { result = await send(); }
  catch (e) {
    checkSession(start);
    const guestCheckout = path.startsWith('/api/public/orders') && !csrfToken();
    if (!isAuthExpired(e) || guestCheckout || NO_REFRESH.includes(path)) throw e;
    await doRefresh();
    checkSession(start);
    result = await send();
  }
  checkSession(start);
  return result;
}
const authGet = (path, signal) => mut(path,'GET',undefined,{},signal);

export const customerApi = {
  me: () => authGet('/api/public/customer/me'),
  login: (email, password) => mut('/api/public/customer/login', 'POST', { email, password }),
  register: (body) => mut('/api/public/customer/register', 'POST', body),
  refresh: () => doRefresh().then((account) => ({ account })),
  logout: () => mut('/api/public/customer/logout', 'POST', {}),
  logoutAll: () => mut('/api/public/customer/logout-all', 'POST', {}),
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
