import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ActivateAccount from './ActivateAccount.jsx';
import { mockFetch, okBody, errBody } from '../test/mockFetch.js';

// Dat token trong URL nhu link HR/IT gui.
function withToken(token) {
  window.history.replaceState({}, '', token ? `/?token=${token}` : '/');
}

describe('ActivateAccount', () => {
  it('khong co token => bao link khong hop le, khong goi API', () => {
    withToken(null);
    const f = mockFetch({});
    render(<ActivateAccount toast={() => {}} />);
    expect(screen.getByText(/Link kích hoạt không hợp lệ/)).toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });

  it('mat khau nhap lai khong khop => chan truoc khi goi API', async () => {
    withToken('tok-abc');
    const f = mockFetch({});
    render(<ActivateAccount toast={() => {}} />);
    await userEvent.type(screen.getByLabelText(/Mật khẩu mới/), 'Abc12345!');
    await userEvent.type(screen.getByLabelText(/Nhập lại mật khẩu/), 'Khac12345!');
    await userEvent.click(screen.getByRole('button', { name: /Kích hoạt/ }));
    expect(screen.getByRole('alert')).toHaveTextContent(/không khớp/);
    expect(f).not.toHaveBeenCalled();
  });

  it('kich hoat thanh cong => POST /api/auth/activate voi token va mat khau', async () => {
    withToken('tok-abc');
    let done = 0;
    const f = mockFetch({ '/api/auth/activate': () => ({ body: okBody({ activated: true }) }) });
    render(<ActivateAccount toast={() => {}} onDone={() => { done += 1; }} />);
    await userEvent.type(screen.getByLabelText(/Mật khẩu mới/), 'Abc12345!');
    await userEvent.type(screen.getByLabelText(/Nhập lại mật khẩu/), 'Abc12345!');
    await userEvent.click(screen.getByRole('button', { name: /Kích hoạt/ }));
    expect(done).toBe(1);
    const call = f.mock.calls.find((c) => String(c[0]).includes('/api/auth/activate'));
    expect(call).toBeTruthy();
    const body = JSON.parse(call[1].body);
    expect(body.token).toBe('tok-abc');
    expect(body.password).toBe('Abc12345!');
  });

  it('token het han => hien loi tu backend, khong tuyen bo thanh cong', async () => {
    withToken('tok-expired');
    mockFetch({ '/api/auth/activate': () => ({ status: 400, body: errBody('AUTH', 'Link kich hoat khong hop le hoac da het han.') }) });
    render(<ActivateAccount toast={() => {}} />);
    await userEvent.type(screen.getByLabelText(/Mật khẩu mới/), 'Abc12345!');
    await userEvent.type(screen.getByLabelText(/Nhập lại mật khẩu/), 'Abc12345!');
    await userEvent.click(screen.getByRole('button', { name: /Kích hoạt/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/het han|hợp lệ/i);
  });
});
