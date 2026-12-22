// services/customer.js — goi API tai khoan khach hang (/api/public/customer/*)
//
// Phien nam trong cookie httpOnly (cust_access / cust_refresh) do backend dat.
// JS chi doc duoc cookie CSRF (cust_csrf) de gui kem header X-CSRF-Token.
// KHONG luu token vao localStorage (XSS se lay duoc).
import { request } from './http.js';

function csrfToken() {
  try {
    const m = document.cookie.match(/(?:^|;\s*)cust_csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  } catch { return ''; }
}

// Mutation can CSRF khi dang dung cookie phien.
function mut(path, method, body) {
  const token = csrfToken();
  return request(path, {
    method,
    headers: token ? { 'X-CSRF-Token': token } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export const customerApi = {
  me: () => request('/api/public/customer/me'),
  login: (email, password) => mut('/api/public/customer/login', 'POST', { email, password }),
  register: (body) => mut('/api/public/customer/register', 'POST', body),
  refresh: () => mut('/api/public/customer/refresh', 'POST', {}),
  logout: () => mut('/api/public/customer/logout', 'POST', {}),
  logoutAll: () => mut('/api/public/customer/logout-all', 'POST', {}),
  forgotPassword: (email) => mut('/api/public/customer/forgot-password', 'POST', { email }),
  resetPassword: (token, password) => mut('/api/public/customer/reset-password', 'POST', { token, password }),
  changePassword: (old_password, new_password) => mut('/api/public/customer/change-password', 'POST', { old_password, new_password }),
  updateProfile: (body) => mut('/api/public/customer/me', 'PATCH', body),
  addresses: () => request('/api/public/customer/addresses'),
  addAddress: (body) => mut('/api/public/customer/addresses', 'POST', body),
  updateAddress: (id, body) => mut(`/api/public/customer/addresses/${encodeURIComponent(id)}`, 'PATCH', body),
  deleteAddress: (id) => mut(`/api/public/customer/addresses/${encodeURIComponent(id)}`, 'DELETE'),
  orders: (q = '') => request('/api/public/customer/orders' + (q ? `?${q}` : '')),
  order: (code) => request(`/api/public/customer/orders/${encodeURIComponent(code)}`),
  linkOrder: (body) => mut('/api/public/customer/orders/link', 'POST', body),
};
