import { describe, it, expect, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Login from '../components/Login.jsx';
import { mockFetch, okBody, errBody } from '../test/mockFetch.js';

describe('Login', () => {
  beforeEach(() => { document.cookie = 'csrf_token=; max-age=0; path=/'; });

  it('báo lỗi và chuyển focus đến trường còn thiếu mà không gọi API', async () => {
    const fetchFn = mockFetch({});
    render(<Login onDone={() => {}} toast={() => {}} />);
    const username = screen.getByLabelText('Tên đăng nhập', { exact: true });
    const password = screen.getByLabelText('Mật khẩu', { exact: true });
    const submit = screen.getByRole('button', { name: 'Đăng nhập' });
    await userEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Nhập tên đăng nhập.');
    expect(username).toHaveFocus();
    expect(username).toHaveAttribute('aria-invalid', 'true');
    await userEvent.type(username, 'admin');
    await userEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Nhập mật khẩu.');
    expect(password).toHaveFocus();
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('khóa lần gửi tiếp theo trong khi đang đăng nhập', async () => {
    let complete;
    const pending = new Promise(resolve => { complete = resolve; });
    const fetchFn = mockFetch({ '/api/auth/login': () => pending });
    render(<Login onDone={() => {}} toast={() => {}} />);
    await userEvent.type(screen.getByLabelText('Tên đăng nhập'), 'admin');
    await userEvent.type(screen.getByLabelText('Mật khẩu'), 'test-password');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    const submitting = screen.getByRole('button', { name: 'Đang đăng nhập…' });
    expect(submitting).toBeDisabled();
    fireEvent.submit(submitting.form);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    complete({ body: okBody({}) });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Đăng nhập' })).toBeEnabled());
  });

  it('dang nhap thanh cong -> goi onDone, luu csrf_token vao cookie', async () => {
    let done = 0;
    mockFetch({
      '/api/auth/login': () => ({ body: okBody({ user: { username: 'admin' }, csrf_token: 'csrf-abc' }) }),
    });
    render(<Login onDone={() => { done += 1; }} toast={() => {}} />);
    await userEvent.type(screen.getByLabelText(/Tên đăng nhập/), 'admin');
    await userEvent.type(screen.getByLabelText('Mật khẩu'), 'Admin@123');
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
    await userEvent.type(screen.getByLabelText('Mật khẩu'), 'sai');
    await userEvent.click(screen.getByRole('button', { name: /Đăng nhập/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sai tài khoản hoặc mật khẩu.');
    expect(done).toBe(0);
  });
});
