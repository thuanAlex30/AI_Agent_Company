import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProductTab from './ProductTab.jsx';
import ItTab from './ItTab.jsx';
import LegalTab from './LegalTab.jsx';
import { SearchContext } from '../hooks/useSearch.js';
import { mockFetch, okBody, errBody } from '../test/mockFetch.js';

const noop = () => {};
describe('Loaded data completeness', () => {
  it('finds an incident beyond the first page and only offers valid transitions', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1, code: 'INC-' + (i + 1), title: 'Incident ' + (i + 1),
      severity: 'p3', status: i === 24 ? 'fixing' : i === 0 ? 'open' : 'closed',
    }));
    mockFetch({
      '/api/it/health': () => ({ body: okBody({ open: 2 }) }),
      '/api/it-incidents': () => ({ body: okBody(rows) }),
    });
    const view = render(<SearchContext.Provider value=""><ItTab toast={noop} /></SearchContext.Provider>);
    const first = await screen.findByRole('row', { name: /INC-1 Incident 1 / });
    expect(within(first).getByRole('button', { name: 'Xử lý' })).toBeInTheDocument();
    expect(within(first).queryByRole('button', { name: 'Đã khắc phục' })).toBeNull();
    expect(screen.queryByText('INC-25')).toBeNull();
    view.rerender(<SearchContext.Provider value="INC-25"><ItTab toast={noop} /></SearchContext.Provider>);
    const last = await screen.findByRole('row', { name: /INC-25 Incident 25/ });
    expect(within(last).getByRole('button', { name: 'Đã khắc phục' })).toBeInTheDocument();
    expect(within(last).queryByRole('button', { name: 'Xử lý' })).toBeNull();
  });
  it('searches the entire loaded audit log and exposes change details', async () => {
    const audit = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1, actor: 'actor-' + (i + 1), action: 'update', table_name: 'orders',
      record_id: i + 1, new_json: { label: 'changed-' + (i + 1) },
    }));
    mockFetch({
      '/api/risks': () => ({ body: okBody([]) }),
      '/api/audit': () => ({ body: okBody(audit) }),
    });
    render(<SearchContext.Provider value="actor-25"><LegalTab toast={noop} /></SearchContext.Provider>);
    const row = await screen.findByRole('row', { name: /actor-25/ });
    const summary = within(row).getByText('Xem thay đổi');
    await userEvent.click(summary);
    expect(summary.closest('details')).toHaveAttribute('open');
    expect(within(row).getByText(/changed-25/)).toBeInTheDocument();
  });
  it('shows a source-specific load failure without hiding successful risk data', async () => {
    mockFetch({
      '/api/risks': () => ({ body: okBody([{ id: 1, title: 'Risk A', level: 'medium', status: 'open' }]) }),
      '/api/audit': () => ({ status: 500, body: errBody('INTERNAL', 'db down') }),
    });
    render(<LegalTab toast={noop} />);
    expect(await screen.findByText('Risk A')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('INTERNAL');
    expect(screen.getByText('Không tải được nhật ký kiểm tra')).toBeInTheDocument();
  });
  it('allows viewing feature cards beyond twelve and preserves unknown stages', async () => {
    const rows = Array.from({ length: 13 }, (_, i) => ({ id: i + 1, title: 'Feature ' + (i + 1), stage: 'idea' }));
    rows.push({ id: 14, title: 'Feature unexpected', stage: 'custom' });
    mockFetch({ '/api/product-features': () => ({ body: okBody(rows) }) });
    render(<ProductTab toast={noop} />);
    expect(await screen.findByText('Feature 1')).toBeInTheDocument();
    expect(screen.queryByText('Feature 13')).toBeNull();
    expect(screen.getByText('Feature unexpected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Xem thêm/ }));
    expect(screen.getByText('Feature 13')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Thu gọn' }));
    expect(screen.queryByText('Feature 13')).toBeNull();
  });
});
