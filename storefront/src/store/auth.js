// store/auth.js — trang thai dang nhap cua KHACH HANG (khong phai nhan vien).
//
// Dung useSyncExternalStore: moi component doc cung mot nguon, khong can Context
// boc toan bo cay (giu bundle nho). Token nam trong cookie httpOnly; o day chi
// giu `account` (du lieu hien thi) va `status`.
import { useSyncExternalStore } from 'react';
import { customerApi } from '../services/customer.js';

// status: 'unknown' (chua biet) | 'guest' | 'authed'
let state = { status: 'unknown', account: null };
const listeners = new Set();
let booted = null;

function set(next) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function snapshot() { return state; }

/** Kiem tra phien hien tai 1 lan (goi tu App boot hoac trang can biet). */
export function bootAuth() {
  if (booted) return booted;
  booted = (async () => {
    try {
      const d = await customerApi.me();
      set({ status: 'authed', account: d.account });
    } catch {
      // Khong co phien (hoac het han): coi la khach vang lai, KHONG chan duyet web.
      set({ status: 'guest', account: null });
    }
  })();
  return booted;
}

export function useAuth() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export async function loginCustomer(email, password) {
  const d = await customerApi.login(email, password);
  set({ status: 'authed', account: d.account });
  return d.account;
}

export function registerCustomer(body) {
  return customerApi.register(body);
}

export async function logoutCustomer() {
  try { await customerApi.logout(); } catch { /* du phien da het han, van xoa trang thai */ }
  set({ status: 'guest', account: null });
}

export function updateAccount(account) {
  set({ account, status: account ? 'authed' : 'guest' });
}

/** Quen trang thai cu (vd sau khi doi mat khau => moi phien bi thu hoi). */
export function invalidateAuth() {
  booted = null;
  set({ status: 'guest', account: null });
}
