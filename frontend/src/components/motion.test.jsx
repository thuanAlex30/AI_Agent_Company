// motion.test.jsx — KPI dem so + DataTable (chon dong, highlight realtime) +
// ton trong prefers-reduced-motion. Kiem tra "khong giat/khong mat trang thai".
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CountUp, DataTable } from './ui.jsx';
import { SearchContext } from '../hooks/useSearch.js';

/** Chay requestAnimationFrame theo buoc thoi gian that de kiem tra hieu ung. */
function withRaf() {
  const cbs = [];
  let now = 0;
  vi.stubGlobal('requestAnimationFrame', (cb) => { cbs.push(cb); return cbs.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  return {
    flush(step = 100) {
      now += step;
      const batch = cbs.splice(0, cbs.length);
      act(() => { for (const cb of batch) cb(now); });
    },
  };
}

function renderTable(props = {}) {
  const columns = [
    { key: 'code', label: 'Mã' },
    { key: 'amount', label: 'Số tiền', align: 'right' },
  ];
  const rows = props.rows || [
    { id: 1, code: 'SO-1', amount: 100 },
    { id: 2, code: 'SO-2', amount: 200 },
  ];
  return render(
    <SearchContext.Provider value="">
      <DataTable caption="Đơn hàng" columns={columns} rows={rows} pageSize={50} {...props} />
    </SearchContext.Provider>,
  );
}

beforeEach(() => {
  if (!window.matchMedia) {
    window.matchMedia = (q) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
  }
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('CountUp', () => {
  it('hien gia tri cuoi cung sau khi hieu ung ket thuc', async () => {
    const raf = withRaf();
    render(<CountUp value={1250} format={(v) => Math.round(v).toLocaleString('vi-VN')} />);
    raf.flush(50);
    raf.flush(700); // qua duration 620ms
    await waitFor(() => expect(screen.getByText('1.250')).toBeInTheDocument());
  });

  it('SO DUNG luon co trong DOM du khung hinh chua chay (khong ket o 0)', () => {
    // Khong stub rAF: jsdom co the khong ve frame. So lieu that phai doc duoc ngay.
    render(<CountUp value={1500000} format={(v) => Math.round(v).toLocaleString('vi-VN')} />);
    // aria-hidden = so dang chay (0), sr-only = so that -> phai ton tai ca hai.
    expect(screen.getByText('1.500.000')).toBeInTheDocument();
  });

  it('khong co requestAnimationFrame -> render thang, khong treo o 0', () => {
    vi.stubGlobal('requestAnimationFrame', undefined);
    render(<CountUp value={42} />);
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('hieu ung chay xong thi chi con 1 node so (khong lap text)', async () => {
    const raf = withRaf();
    render(<CountUp value={88} />);
    raf.flush(50);
    raf.flush(800);
    await waitFor(() => expect(document.querySelectorAll('.sr-only')).toHaveLength(0));
    expect(screen.getAllByText('88')).toHaveLength(1);
  });

  it('reduced-motion -> nhay thang, khong chay khung hinh trung gian', async () => {
    window.matchMedia = () => ({ matches: true, media: '(prefers-reduced-motion: reduce)', addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false });
    const rafSpy = vi.fn();
    vi.stubGlobal('requestAnimationFrame', rafSpy);
    render(<CountUp value={777} />);
    expect(await screen.findByText('777')).toBeInTheDocument();
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('gia tri khong phai so -> render nguyen ban, khong crash', () => {
    render(<CountUp value="N/A" />);
    expect(screen.getByText('N/A')).toBeInTheDocument();
  });

  it('gia tri am (lo) dem duoc', async () => {
    const raf = withRaf();
    render(<CountUp value={-40} />);
    raf.flush(50);
    raf.flush(800);
    await waitFor(() => expect(screen.getByText('-40')).toBeInTheDocument());
  });
});

describe('DataTable — tuong tac dong', () => {
  it('render dung so dong va tieu de cot', () => {
    renderTable();
    expect(screen.getByRole('table', { name: 'Đơn hàng' })).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(3); // header + 2
  });

  it('bam dong -> danh dau selected + goi onRowClick', async () => {
    const onRowClick = vi.fn();
    renderTable({ onRowClick });
    const row = screen.getByText('SO-1').closest('tr');
    await userEvent.click(row);
    expect(onRowClick).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    expect(row.className).toContain('selected');
    expect(row).toHaveAttribute('aria-selected', 'true');
  });

  it('chon dong khac -> chi 1 dong selected', async () => {
    renderTable({ onRowClick: () => {} });
    await userEvent.click(screen.getByText('SO-1').closest('tr'));
    await userEvent.click(screen.getByText('SO-2').closest('tr'));
    expect(document.querySelectorAll('tr.selected')).toHaveLength(1);
    expect(screen.getByText('SO-2').closest('tr').className).toContain('selected');
  });

  it('highlightKey -> dong tuong ung nhay 1 lan roi tro lai', async () => {
    vi.useFakeTimers();
    const { rerender } = renderTable();
    const columns = [{ key: 'code', label: 'Mã' }, { key: 'amount', label: 'Số tiền', align: 'right' }];
    const rows = [{ id: 1, code: 'SO-1', amount: 100 }, { id: 2, code: 'SO-2', amount: 200 }];
    rerender(
      <SearchContext.Provider value="">
        <DataTable caption="Đơn hàng" columns={columns} rows={rows} pageSize={50} highlightKey={2} />
      </SearchContext.Provider>,
    );
    expect(screen.getByText('SO-2').closest('tr').className).toContain('updated');
    act(() => { vi.advanceTimersByTime(1700); });
    expect(screen.getByText('SO-2').closest('tr').className).not.toContain('updated');
    vi.useRealTimers();
  });

  it('co thong bao/refresh KHONG lam mat trang dang xem (page giu nguyen)', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, code: 'SO-' + (i + 1), amount: i }));
    const columns = [{ key: 'code', label: 'Mã' }];
    const { rerender } = render(
      <SearchContext.Provider value="">
        <DataTable caption="Đơn" columns={columns} rows={many} pageSize={10} />
      </SearchContext.Provider>,
    );
    // Sang trang 2
    const next = screen.getByRole('button', { name: /sau|tiếp|next/i });
    await userEvent.click(next);
    expect(screen.getByText('SO-11')).toBeInTheDocument();
    // Du lieu cap nhat (realtime) -> van o trang 2
    rerender(
      <SearchContext.Provider value="">
        <DataTable caption="Đơn" columns={columns} rows={[...many]} pageSize={10} />
      </SearchContext.Provider>,
    );
    expect(screen.getByText('SO-11')).toBeInTheDocument();
  });

  it('rong -> hien empty state', () => {
    renderTable({ rows: [] });
    expect(screen.getByText(/chưa có dữ liệu|Không có/i)).toBeInTheDocument();
  });
});
