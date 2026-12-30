// store/auth.js — trang thai dang nhap cua KHACH HANG (khong phai nhan vien).
//
// Dung useSyncExternalStore: moi component doc cung mot nguon, khong can Context
// boc toan bo cay (giu bundle nho). Token nam trong cookie httpOnly; o day chi
// giu `account` (du lieu hien thi) va `status`.
import { useSyncExternalStore } from 'react';
import { announceSessionChange, csrfToken, customerApi, sessionChangeKey, setSessionExpiredHandler, resetSession, sessionGeneration } from '../services/customer.js';
import { readCheckoutDraft, saveCheckoutDraft, clearCheckoutDraft, clearOrderReceipts, pendingOrder } from '../services/checkout.js';
import { selectCartAccount } from './cart.js';

// status: 'unknown' | 'guest' | 'authed' | 'unavailable'
let state = { status: 'unknown', account: null };
if (typeof window !== 'undefined' && csrfToken()) selectCartAccount(null, { pending:true });
const listeners = new Set();
let booted = null;

function set(next, resumeCheckout = false) {
  state = { ...state, ...next };
  if (typeof window !== 'undefined') selectCartAccount(state.account?.id, {
    pending: ['unknown','unavailable'].includes(state.status), resumeCheckout,
  });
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
function clearCheckoutIdentity() {
  const account = state.account?.id;
  if (account == null) return;
  clearCheckoutDraft(account);
  clearOrderReceipts(account);
}

function transition(next, guestDraft, resumeCheckout = false) {
  clearCheckoutIdentity();
  if (guestDraft && next.account) saveCheckoutDraft(next.account.id, guestDraft);
  if (next.account && state.status === 'guest') {
    clearCheckoutDraft(null);
    clearOrderReceipts(null);
  }
  resetSession();
  booted = null;
  set(next, resumeCheckout);
}
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== sessionChangeKey) return;
  clearCheckoutIdentity();
  resetSession();
  booted = null;
  set({status:'unknown',account:null});
  bootAuth();
});
function sessionExpired() {
  clearCheckoutIdentity();
  resetSession();
  booted = null;
  if (state.status !== 'guest' || state.account) set({ status: 'guest', account: null });
}
setSessionExpiredHandler(sessionExpired);

/** Kiem tra phien hien tai 1 lan (goi tu App boot hoac trang can biet). */
export function bootAuth() {
  if (booted) return booted;
  // The backend issues this readable cookie alongside each customer session.
  if (!csrfToken()) {
    set({ status: 'guest', account: null });
    return (booted = Promise.resolve());
  }
  if (state.status === 'unavailable') set({ status: 'unknown', account: null });
  const start = sessionGeneration();
  booted = (async () => {
    try {
      const d = await customerApi.me();
      if (start === sessionGeneration()) set({ status: 'authed', account: d.account });
    } catch (error) {
      if (start !== sessionGeneration() || error.code === 'SESSION_CHANGED') return;
      booted = null;
      set({ status: error.status === 401 ? 'guest' : 'unavailable', account: null });
    }
  })();
  return booted;
}

export function useAuth() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export async function loginCustomer(email, password, { resumeCheckout = false } = {}) {
  const d = await customerApi.login(email, password);
  const resume = resumeCheckout && state.status === 'guest' && !pendingOrder(null);
  const guestDraft = resume ? readCheckoutDraft(null) : null;
  transition({ status: 'authed', account: d.account }, guestDraft, resume);
  return d.account;
}

export function registerCustomer(body) {
  return customerApi.register(body);
}

export async function logoutCustomer() {
  await customerApi.logout();
  transition({ status: 'guest', account: null });
}

/** Dang xuat khoi MOI thiet bi: backend thu hoi het phien cua tai khoan. */
export async function logoutAllDevices() {
  await customerApi.logoutAll();
  transition({ status: 'guest', account: null });
}

export function updateAccount(account) {
  if (account && account.id !== state.account?.id) return;
  if (!account) clearCheckoutIdentity();
  set({ account, status: account ? 'authed' : 'guest' });
}

/** Quen trang thai cu (vd sau khi doi mat khau => moi phien bi thu hoi). */
export function invalidateAuth() {
  transition({ status: 'guest', account: null });
  announceSessionChange();
}
