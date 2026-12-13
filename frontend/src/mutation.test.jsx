import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMutation } from './components/ui.jsx';

/**
 * Regression: chong gui lap phai dung KHOA DONG BO (ref), khong dung state `busy`.
 *
 * Loi da gap: hai cu click trong CUNG mot tick deu doc `busy === false` vi React
 * chua flush setState -> ca hai deu goi API -> tao 2 don/2 khoan thanh toan trung.
 */
describe('useMutation chong gui lap', () => {
  it('hai lan run lien tiep chi thuc thi MOT lan', async () => {
    const calls = [];
    // Promise giu nguyen dang xu ly de lan goi thu hai roi vao luc dang busy.
    let release;
    const gate = new Promise((r) => { release = r; });
    const fn = vi.fn(async (n) => { calls.push(n); await gate; });

    function H() {
      const m = useMutation(fn);
      return (
        <button type="button" onClick={() => { m.run(1); m.run(2); m.run(3); }}>go</button>
      );
    }
    render(<H />);
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([1]);
    // Dong promise trong act de setBusy(false) duoc flush truoc khi test ket thuc.
    await act(async () => { release(); });
  });

  it('sau khi xong thi run lai duoc (khoa duoc mo)', async () => {
    const fn = vi.fn(async () => {});
    function H() {
      const m = useMutation(fn);
      return <button type="button" onClick={() => m.run()}>go</button>;
    }
    render(<H />);
    const btn = screen.getByRole('button', { name: 'go' });
    await userEvent.click(btn);
    await userEvent.click(btn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('loi van duoc nem ra cho noi goi xu ly (khong nuot loi)', async () => {
    const err = new Error('boom');
    const fn = vi.fn(async () => { throw err; });
    let caught = null;
    function H() {
      const m = useMutation(fn);
      return <button type="button" onClick={() => m.run().catch((e) => { caught = e; })}>go</button>;
    }
    render(<H />);
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(caught).toBe(err);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
