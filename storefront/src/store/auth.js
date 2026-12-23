// store/auth.js — trang thai dang nhap cua KHACH HANG (khong phai nhan vien).
//
// Dung useSyncExternalStore: moi component doc cung mot nguon, khong can Context
// boc toan bo cay (giu bundle nho). Token nam trong cookie httpOnly; o day chi
// giu `account` (du lieu hien thi) va `status`.
import { useSyncExternalStore } from 'react';
import { customerApi, setSessionExpiredHandler } from '../services/customer.js';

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

/**
 * Khi refresh cookie that bai (het han / bi thu hoi / reuse detection):
 * bo trang thai da dang nhap NGAY, de UI khong hien "dang nhap" trong khi
 * moi API deu 401. `booted` duoc reset de lan kiem tra sau hoi lai server.
 */
function sessionExpired() {
  booted = null;
  if (state.status !== 'guest' || state.account) set({ status: 'guest', account: null });
}
setSessionExpiredHandler(sessionExpired);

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
  booted = null;
  set({ status: 'authed', account: d.account });
  return d.account;
}

export function registerCustomer(body) {
  return customerApi.register(body);
}

export async function logoutCustomer() {
  try { await customerApi.logout(); } catch { /* du phien da het han, van xoa trang thai */ }
  booted = null;
  set({ status: 'guest', account: null });
}

/** Dang xuat khoi MOI thiet bi: backend thu hoi het phien cua tai khoan. */
export async function logoutAllDevices() {
  try { await customerApi.logoutAll(); } catch { /* idem */ }
  booted = null;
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
