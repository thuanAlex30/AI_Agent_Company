import { describe, it, expect } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App, { canSeeTab } from './App.jsx';
import { mockFetch, okBody } from './test/mockFetch.js';

const ME_STAFF = {
  user: { username: 'nv1', role: 'staff', employee_code: 'NV001' },
  permissions: ['orders.read', 'qa.write', 'sop.write', 'it.write'], // [U1] staff co orders.read -> thay tab doc orders.read
  scope: { dept_code: 'qa', depts: ['qa'] },
};

function healthRoute() {
  return { '/api/health': () => ({ body: okBody({ status: 'up', version: '11.1.0' }) }) };
}

describe('canSeeTab (phan quyen giao dien)', () => {
  it('owner/ceo thay moi tab', () => {
    expect(canSeeTab([], 'owner', ['finance.read', 'hr.read'])).toBe(true);
    expect(canSeeTab([], 'ceo', ['finance.read'])).toBe(true);
  });
  it('role thuong can DU quyen cua tab (khong phai chi 1)', () => {
    expect(canSeeTab(['orders.write'], 'sales', ['orders.write', 'leads.write'])).toBe(false);
    expect(canSeeTab(['orders.write', 'leads.write'], 'sales', ['orders.write', 'leads.write'])).toBe(true);
  });
  it('khong co quyen nao -> an tab', () => {
    expect(canSeeTab([], 'staff', ['finance.read'])).toBe(false);
  });
});

describe('App', () => {
  it('hien form dang nhap khi /api/auth/me tra 401', async () => {
    mockFetch({
      '/api/auth/me': () => ({ status: 401, body: { ok: false, error: { code: 'AUTH', message: 'chua dang nhap' } } }),
      ...healthRoute(),
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeInTheDocument();
  });

  it('dang nhap san: chi hien tab theo quyen, hien pham vi scope server tra ve', async () => {
    mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      ...healthRoute(),
    });
    render(<App />);
    // QA/IT/Product co quyen -> hien
    expect(await screen.findByRole('button', { name: 'QA' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'IT' })).toBeInTheDocument();
    // Finance/HR khong co quyen -> KHONG hien
    expect(screen.queryByRole('button', { name: 'Finance' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'HR' })).toBeNull();
    // Pham vi do server quyet dinh duoc hien thi
    expect(screen.getByText(/qa · qa/)).toBeInTheDocument();
    // Version lay tu /api/health, khong hardcode
    await waitFor(() => expect(screen.getByText('11.1.0')).toBeInTheDocument());
  });

  it('owner thay toan bo 11 tab nghiep vu', async () => {
    mockFetch({
      '/api/auth/me': () => ({ body: okBody({ user: { username: 'boss', role: 'owner' }, permissions: [], scope: { all_depts: true, dept_code: 'ceo' } }) }),
      ...healthRoute(),
    });
    render(<App />);
    for (const label of ['CEO', 'Sales', 'Marketing', 'CSKH', 'Ops / Kho', 'Finance', 'Product', 'QA', 'HR', 'IT', 'Legal']) {
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText(/toàn công ty/)).toBeInTheDocument();
  });

  it('dang xuat: goi /api/auth/logout roi quay ve form dang nhap', async () => {
    const fetchFn = mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      '/api/auth/logout': () => ({ body: okBody({}) }),
      ...healthRoute(),
    });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Đăng xuất' }));
    expect(fetchFn.mock.calls.some(([u]) => String(u).startsWith('/api/auth/logout'))).toBe(true);
    expect(await screen.findByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeInTheDocument();
  });

  it('su kien auth:expired -> hien lai form dang nhap + toast', async () => {
    mockFetch({
      '/api/auth/me': () => ({ body: okBody(ME_STAFF) }),
      ...healthRoute(),
    });
    render(<App />);
    await screen.findByRole('button', { name: 'QA' });
    act(() => { window.dispatchEvent(new CustomEvent('auth:expired')); });
    expect(await screen.findByRole('heading', { name: /Đăng nhập BizOps AI/ })).toBeInTheDocument();
    expect(screen.getByText(/Phiên đăng nhập đã hết/)).toBeInTheDocument();
  });
});
