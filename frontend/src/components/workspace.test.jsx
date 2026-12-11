import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { DataTable } from './ui.jsx';
import CommandPalette from './CommandPalette.jsx';
import { SearchContext, filterRows, normText } from '../hooks/useSearch.js';

const ROWS = [
  { id: 1, code: 'ORD-001', customer: 'Nguyễn An', amount: 300 },
  { id: 2, code: 'ORD-002', customer: 'Trần Bình', amount: 100 },
  { id: 3, code: 'ORD-003', customer: 'Lê Cường', amount: 200 },
];
const COLS = [
  { key: 'code', head: 'Mã' },
  { key: 'customer', head: 'Khách' },
  { key: 'amount', head: 'Số tiền', align: 'right' },
];

describe('useSearch helpers', () => {
  it('normText bo dau tieng Viet', () => {
    expect(normText('Phê duyệt Đơn')).toBe('phe duyet don');
  });
  it('filterRows khop khong phan biet dau va khong phan biet hoa/thuong', () => {
    expect(filterRows(ROWS, 'tran binh').map((r) => r.id)).toEqual([2]);
    expect(filterRows(ROWS, 'ORD-00').length).toBe(3);
    expect(filterRows(ROWS, '').length).toBe(3);
  });
});

describe('DataTable', () => {
  it('loc theo tu khoa o SearchContext', () => {
    render(
      <SearchContext.Provider value="binh">
        <DataTable columns={COLS} rows={ROWS} keyOf={(r) => r.id} />
      </SearchContext.Provider>,
    );
    expect(screen.getByText('ORD-002')).toBeInTheDocument();
    expect(screen.queryByText('ORD-001')).toBeNull();
    expect(screen.getByText(/1 \/ 3 dòng khớp/)).toBeInTheDocument();
  });

  it('sap xep tang/giam theo cot khi bam header', async () => {
    render(<DataTable columns={COLS} rows={ROWS} keyOf={(r) => r.id} />);
    const amountBtn = screen.getByRole('button', { name: /Số tiền/ });
    await userEvent.click(amountBtn);
    let cells = screen.getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(cells[0]).toMatch(/ORD-002/); // 100 dau tien khi asc
    await userEvent.click(amountBtn);
    cells = screen.getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(cells[0]).toMatch(/ORD-001/); // 300 dau tien khi desc
  });

  it('an cot qua popover hien thi cot', async () => {
    render(<DataTable columns={COLS} rows={ROWS} keyOf={(r) => r.id} />);
    await userEvent.click(screen.getByRole('button', { name: /Cột/ }));
    const cb = screen.getByRole('checkbox', { name: 'Khách' });
    await userEvent.click(cb);
    expect(screen.queryByRole('columnheader', { name: /Khách/ })).toBeNull();
    expect(screen.getByRole('columnheader', { name: /Mã/ })).toBeInTheDocument();
  });

  it('rong -> EmptyState', () => {
    render(<DataTable columns={COLS} rows={[]} empty={{ title: 'Chưa có dữ liệu X' }} />);
    expect(screen.getByText('Chưa có dữ liệu X')).toBeInTheDocument();
  });
});

describe('CommandPalette', () => {
  const groups = [{ name: 'Nhóm A', items: [{ id: 'sales', label: 'Sales' }, { id: 'hr', label: 'Nhân sự' }] }];

  function Harness({ onNavigate, onClose }) {
    const [open, setOpen] = useState(true);
    return (
      <CommandPalette
        open={open}
        onClose={() => { setOpen(false); onClose?.(); }}
        groups={groups}
        onNavigate={onNavigate}
        actions={[{ id: 'act:x', kind: 'Hành động', label: 'Chạy thử', icon: 'refresh', run: () => onNavigate('ACTION') }]}
      />
    );
  }

  it('lien ke tab + hanh dong; tim khong dau van khop; Enter chay muc dang chon', async () => {
    let nav = null;
    render(<Harness onNavigate={(t) => { nav = t; }} />);
    const input = screen.getByRole('combobox', { name: 'Tìm lệnh' });
    expect(screen.getByRole('option', { name: /Sales/ })).toBeInTheDocument();
    await userEvent.type(input, 'nhan su');
    expect(screen.getByRole('option', { name: /Nhân sự/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Sales/ })).toBeNull();
    await userEvent.keyboard('{Enter}');
    expect(nav).toBe('hr');
  });

  it('khong co ket qua -> thong bao ro rang', async () => {
    render(<Harness onNavigate={() => {}} />);
    await userEvent.type(screen.getByRole('combobox', { name: 'Tìm lệnh' }), 'zzz');
    expect(screen.getByText(/Không có lệnh khớp/)).toBeInTheDocument();
  });
});
