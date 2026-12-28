import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useToasts } from './Toasts.jsx';

function Host() {
  const { toast, notify, viewport, clear } = useToasts();
  return <>
    <button onClick={() => toast('Đã lưu', 'ok')}>Lưu</button>
    <button onClick={() => toast('Lỗi kết nối', 'err')}>Lỗi</button>
    <button onClick={() => clear()}>Xóa phiên</button>
    <button onClick={() => {
      notify({ title: 'Đơn hàng' });
      notify({ title: 'Tồn kho' });
      notify({ title: 'Cần xử lý', priority: 'urgent' });
      notify({ title: 'Đối soát', priority: 'high' });
    }}>Nhận tin</button>
    {viewport}
  </>;
}

const tick = ms => act(() => vi.advanceTimersByTime(ms));
const click = label => fireEvent.click(screen.getByText(label));
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); render(<Host />); });
afterEach(() => vi.useRealTimers());

it('gộp nội dung trùng, gia hạn thời gian và nhận lại trong lúc đóng', () => {
  click('Lưu');
  tick(4000);
  click('Lưu');
  expect(screen.getByText('×2')).toBeInTheDocument();
  tick(1000);
  expect(screen.getAllByText('Đã lưu')).toHaveLength(1);
  tick(3500);
  expect(screen.getByText('Đã lưu').closest('.toast-slot')).toHaveAttribute('data-closing');
  click('Lưu');
  tick(250);
  expect(screen.getByText('×3')).toBeInTheDocument();
  tick(4250);
  tick(210);
  expect(screen.queryByText('Đã lưu')).toBeNull();
});

it('chỉ tiếp tục đếm thời gian khi chuột và bàn phím đều rời thông báo', () => {
  click('Lưu');
  const toast = screen.getByText('Đã lưu');
  const close = screen.getByRole('button', { name: 'Đóng thông báo' });
  tick(2000);
  fireEvent.mouseEnter(toast);
  tick(5000);
  fireEvent.focus(close);
  fireEvent.mouseLeave(toast);
  tick(5000);
  expect(toast).toBeInTheDocument();
  fireEvent.blur(close);
  tick(2500);
  tick(200);
  expect(toast).not.toBeInTheDocument();
});

it('giữ lỗi cho đến khi người dùng đóng và xóa thông báo khi đổi phiên', () => {
  click('Lỗi');
  tick(30000);
  expect(screen.getByText('Lỗi kết nối')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Đóng thông báo' }));
  tick(200);
  expect(screen.queryByText('Lỗi kết nối')).toBeNull();
  click('Lưu');
  click('Xóa phiên');
  expect(screen.queryByText('Đã lưu')).toBeNull();
});

it('gộp các tin gần nhau và giữ riêng cảnh báo ưu tiên', () => {
  click('Nhận tin');
  expect(screen.getByText('2 thông báo mới')).toBeInTheDocument();
  expect(screen.getByText('Tồn kho')).toBeInTheDocument();
  expect(screen.getByText('2 thông báo ưu tiên')).toBeInTheDocument();
  expect(screen.queryByText('Đối soát')).toBeNull();
  expect(document.querySelectorAll('.toast')).toHaveLength(2);
  tick(5000);
  tick(200);
  expect(screen.getByText('Cần xử lý')).toBeInTheDocument();
  expect(document.querySelectorAll('.toast')).toHaveLength(1);
});
