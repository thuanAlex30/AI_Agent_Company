import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Login from '../components/Login.jsx';
import { mockFetch, okBody, errBody } from '../test/mockFetch.js';

describe('Login', () => {
  beforeEach(() => { document.cookie = 'csrf_token=; max-age=0; path=/'; });

  it('chan submit khi thieu username/mat khau (khong goi API)', async () => {
    const fetchFn = mockFetch({});
    render(<Login onDone={() => {}} toast={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /Đăng nhập/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Nhập đủ username và mật khẩu.');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('dang nhap thanh cong -> goi onDone, luu csrf_token vao cookie', async () => {
    let done = 0;
    mockFetch({
      '/api/auth/login': () => ({ body: okBody({ user: { username: 'admin' }, csrf_token: 'csrf-abc' }) }),
    });
    render(<Login onDone={() => { done += 1; }} toast={() => {}} />);
    await userEvent.type(screen.getByLabelText(/Tên đăng nhập/), 'admin');
    await userEvent.type(screen.getByLabelText(/Mật khẩu/), 'Admin@123');
    await userEvent.click(screen.getByRole('button', { name: /Đăng nhập/ }));
    expect(done).toBe(1);
    expect(document.cookie).toContain('csrf_token=csrf-abc');
  });

  it('sai mat khau (401) -> bao loi ro rang, KHONG goi onDone', async () => {
    let done = 0;
    mockFetch({
      '/api/auth/login': () => ({ status: 401, body: errBody('AUTH_FAILED', 'Sai thong tin') }),
    });
    render(<Login onDone={() => { done += 1; }} toast={() => {}} />);
    await userEvent.type(screen.getByLabelText(/Tên đăng nhập/), 'admin');
    await userEvent.type(screen.getByLabelText(/Mật khẩu/), 'sai');
    await userEvent.click(screen.getByRole('button', { name: /Đăng nhập/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sai tài khoản hoặc mật khẩu.');
    expect(done).toBe(0);
  });
});
