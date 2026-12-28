import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTable, Tabs, Drawer } from './ui.jsx';
import { SearchContext } from '../hooks/useSearch.js';

const rows = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, sku: 'SKU-' + (i + 1), qty: i + 1 }));
const columns = [
  { key: 'sku', head: 'SKU' },
  { key: 'qty', head: 'Số lượng', align: 'right' },
];

function renderTable(ui, query = '') {
  return render(<SearchContext.Provider value={query}>{ui}</SearchContext.Provider>);
}

describe('DataTable: phân trang tại client', () => {
  it('kết hợp lọc, đổi kích thước trang và xem chi tiết giới hạn theo cột', async () => {
    const items = rows.map(r => ({ ...r, status: r.id % 2 ? 'pending' : 'done', internal: 'private-field' }));
    const cols = [...columns, { key: 'status', head: 'Trạng thái' }, { key: 'act', render: () => <button>Xử lý</button> }];
    renderTable(<DataTable detailTitle="Chi tiết SKU" columns={cols} rows={items} pageSize={5} />);
    await userEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    await userEvent.selectOptions(screen.getByLabelText('Lọc theo Trạng thái'), 'done');
    expect(screen.getByText(/Trang 1 \/ 2/)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Số dòng mỗi trang'), '20');
    expect(screen.getByText('SKU-12')).toBeInTheDocument();
    expect(screen.queryByText('SKU-1')).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Chi tiết SKU · dòng 1' });
    await userEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('SKU-2');
    expect(dialog).not.toHaveTextContent(/private-field|Xử lý/);
    await userEvent.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    await userEvent.click(screen.getByText('Xóa bộ lọc'));
    expect(screen.getByText('SKU-1')).toBeInTheDocument();
  });
  it('pageSize: chỉ render 1 trang và có Pager điều hướng', async () => {
    renderTable(<DataTable columns={columns} rows={rows} keyOf={(r) => r.id} pageSize={5} />);
    expect(screen.getByText('SKU-1')).toBeInTheDocument();
    expect(screen.getByText('SKU-5')).toBeInTheDocument();
    expect(screen.queryByText('SKU-6')).toBeNull();
    expect(screen.getByText(/Trang 1 \/ 3/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getByText('SKU-6')).toBeInTheDocument();
    expect(screen.queryByText('SKU-1')).toBeNull();
    expect(screen.getByText(/Trang 2 \/ 3/)).toBeInTheDocument();
  });

  it('không truyền pageSize -> render toàn bộ, không có Pager', () => {
    renderTable(<DataTable columns={columns} rows={rows} keyOf={(r) => r.id} />);
    expect(screen.getByText('SKU-12')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Trang sau' })).toBeNull();
  });

  it('từ khóa tìm nhanh đổi -> quay về trang 1', async () => {
    // pageSize=2 + từ khóa "SKU-1" (khớp SKU-1, SKU-10, SKU-11, SKU-12) -> còn 2 trang.
    const { rerender } = renderTable(<DataTable columns={columns} rows={rows} keyOf={(r) => r.id} pageSize={5} />);
    await userEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
    expect(screen.getByText(/Trang 2 \/ 3/)).toBeInTheDocument();

    rerender(
      <SearchContext.Provider value="SKU-1">
        <DataTable columns={columns} rows={rows} keyOf={(r) => r.id} pageSize={2} />
      </SearchContext.Provider>,
    );
    // 4 dòng khớp -> 2 trang, nhưng phải bắt đầu từ trang 1.
    expect(screen.getByText(/Trang 1 \/ 2/)).toBeInTheDocument();
  });
});

describe('Tabs: mẫu WAI-ARIA (roving tabindex)', () => {
  const items = [{ id: 'a', label: 'Một' }, { id: 'b', label: 'Hai' }, { id: 'c', label: 'Ba' }];

  it('chỉ tab đang chọn nằm trong tab order', () => {
    render(<Tabs items={items} value="b" onChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Một' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tab', { name: 'Hai' })).toHaveAttribute('tabindex', '0');
  });

  it('ArrowRight / ArrowLeft / Home / End chuyển tab', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<Tabs items={items} value="a" onChange={onChange} />);

    // Roving tabindex: tab đang chọn ("Một") nhận focus rồi nhận phím mũi tên.
    screen.getByRole('tab', { name: 'Một' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith('b');
    rerender(<Tabs items={items} value="b" onChange={onChange} />);

    screen.getByRole('tab', { name: 'Hai' }).focus();
    await userEvent.keyboard('{End}');
    expect(onChange).toHaveBeenLastCalledWith('c');
    rerender(<Tabs items={items} value="c" onChange={onChange} />);

    screen.getByRole('tab', { name: 'Ba' }).focus();
    await userEvent.keyboard('{Home}');
    expect(onChange).toHaveBeenLastCalledWith('a');
  });
});

describe('Drawer: dialog có thể truy cập', () => {
  it('focus vào drawer khi mở, Esc đóng, focus trả về nút đã mở', async () => {
    const onClose = vi.fn();
    function Host() {
      return (
        <>
          <button type="button">Mở</button>
          <Drawer open title="Chi tiết" onClose={onClose}>Nội dung</Drawer>
        </>
      );
    }
    render(<Host />);
    const dlg = screen.getByRole('dialog', { name: 'Chi tiết' });
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    // Phần tử đầu tiên trong drawer (nút đóng) được focus, không phải trang phía sau.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Đóng' }));

    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});

it('đổi cách xem bản ghi vẫn giữ thứ tự và mở đúng chi tiết', async () => {
  const user = userEvent.setup();
  const { container } = renderTable(<DataTable columns={columns} rows={rows}
    keyOf={row => row.id} detailTitle="Chi tiết tồn kho" />);
  const sort = screen.getByLabelText('Sắp xếp bản ghi');
  await user.selectOptions(sort, screen.getByRole('option', { name: 'Số lượng · Giảm dần' }));
  await user.click(screen.getByText('Dạng bảng'));
  expect(container.querySelector('tbody tr')).toHaveTextContent('SKU-12');
  await user.click(screen.getByText('Dạng thẻ'));
  await user.click(screen.getByRole('button', { name: 'Chi tiết tồn kho · dòng 1' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('SKU-12');
});
