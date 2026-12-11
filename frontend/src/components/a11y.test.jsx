import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmDialog, DataTable, FormField, StatusBadge, Tabs } from './ui.jsx';
import CommandPalette from './CommandPalette.jsx';

/**
 * Kiểm tra trợ năng nhẹ, KHÔNG thêm dependency (không axe):
 * các bất biến dễ hồi quy nhất của design system.
 */
describe('Trợ năng: bất biến của design system', () => {
  it('FormField: nhãn gắn với ô nhập qua htmlFor/id', () => {
    render(<FormField label="Mã đơn" htmlFor="ma-don"><input id="ma-don" className="input" /></FormField>);
    expect(screen.getByLabelText('Mã đơn')).toHaveAttribute('id', 'ma-don');
  });

  it('FormField: lỗi được công bố với role="alert"', () => {
    render(<FormField label="Số tiền" htmlFor="amt" error="Số tiền phải lớn hơn 0"><input id="amt" /></FormField>);
    expect(screen.getByRole('alert')).toHaveTextContent('Số tiền phải lớn hơn 0');
  });

  it('StatusBadge: trạng thái là chữ, không chỉ màu', () => {
    render(<StatusBadge value="pending" />);
    expect(screen.getByText('Đang chờ')).toBeInTheDocument();
  });

  it('DataTable: tiêu đề cột có scope và aria-sort khi sắp xếp', async () => {
    render(
      <DataTable
        columns={[{ key: 'sku', head: 'SKU' }, { key: 'qty', head: 'SL' }]}
        rows={[{ id: 1, sku: 'A', qty: 2 }]}
        keyOf={(r) => r.id}
      />,
    );
    expect(screen.getAllByRole('columnheader').every((th) => th.getAttribute('scope') === 'col')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: /SKU/ }));
    expect(screen.getByRole('columnheader', { name: /SKU/ })).toHaveAttribute('aria-sort', 'ascending');
  });

  it('ConfirmDialog: role dialog, aria-modal, aria-labelledby trỏ tới tiêu đề', () => {
    render(<ConfirmDialog open title="Xóa bản ghi?" body="Không thể hoàn tác." onCancel={() => {}} onConfirm={() => {}} />);
    const dlg = screen.getByRole('dialog', { name: 'Xóa bản ghi?' });
    expect(dlg).toHaveAttribute('aria-modal', 'true');
  });

  it('ConfirmDialog: Esc đóng và focus được giữ trong hộp thoại', async () => {
    let closed = false;
    render(<ConfirmDialog open title="Xác nhận" body="Nội dung" onCancel={() => { closed = true; }} onConfirm={() => {}} />);
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement);
    await userEvent.keyboard('{Escape}');
    expect(closed).toBe(true);
  });

  it('CommandPalette: là dialog có tên, input được focus, Enter chạy lệnh đang chọn', async () => {
    const ran = [];
    render(
      <CommandPalette
        open
        onClose={() => {}}
        groups={[{ name: 'Nhóm', items: [{ id: 'sales', label: 'Kinh doanh' }] }]}
        onNavigate={(id) => ran.push(id)}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Bảng lệnh' })).toBeInTheDocument();
    const input = screen.getByRole('combobox', { name: 'Tìm lệnh' });
    expect(document.activeElement).toBe(input);
    await userEvent.keyboard('{Enter}');
    expect(ran).toEqual(['sales']);
  });

  it('Tabs: aria-selected phản ánh tab đang chọn', () => {
    render(<Tabs items={[{ id: 'a', label: 'Một' }, { id: 'b', label: 'Hai' }]} value="b" onChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Hai' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Một' })).toHaveAttribute('aria-selected', 'false');
  });
});
