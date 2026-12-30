import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';
import { useQuery, RefreshContext, readSections } from './useApi.js';
import { affectsWorkspace } from '../App.jsx';
import { DataTable } from '../components/ui.jsx';
import { filterRows } from './useSearch.js';

function Workspace({loader}) {
  const {data, reload, stale} = useQuery(loader);
  return <><input aria-label="Bản nháp"/><button onClick={reload}>Nạp</button>
    {stale && <span>Dữ liệu cũ</span>}
    {data && <DataTable rows={data} detailTitle="Chi tiết" columns={[{key:'code',head:'Mã'}]}/>}</>;
}
describe('Workspace refresh', () => {
  it('refresh preserves draft and drawer for the same business key, then removes a revoked record', async () => {
    const loader = vi.fn().mockResolvedValueOnce([{id:1,code:'A'}])
      .mockResolvedValueOnce([{id:2,code:'B'},{id:1,code:'A2'}])
      .mockRejectedValueOnce({status:503}).mockRejectedValueOnce({status:403});
    const tree = n => <RefreshContext.Provider value={n}><Workspace loader={loader}/></RefreshContext.Provider>;
    const view = render(tree(0));
    await userEvent.type(screen.getByLabelText('Bản nháp'), 'giữ lại');
    await userEvent.click(await screen.findByRole('button',{name:/Chi tiết/}));
    const panel = screen.getByRole('dialog');
    view.rerender(tree(1));
    await waitFor(() => expect(panel).toHaveTextContent('A2'));
    expect(screen.getByRole('dialog')).toBe(panel);
    expect(screen.getByLabelText('Bản nháp')).toHaveValue('giữ lại');
    view.rerender(tree(2));
    expect(await screen.findByText('Dữ liệu cũ')).toBeInTheDocument();
    expect(panel).toHaveTextContent('A2');
    view.rerender(tree(3));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('A2')).toBeNull();
  });
  it('aborts superseded reads and ignores late completions', async () => {
    const pending = [];
    const loader = ({signal}) => new Promise(resolve => pending.push({signal,resolve}));
    render(<Workspace loader={loader}/>);
    await userEvent.click(screen.getByText('Nạp'));
    expect(pending[0].signal.aborted).toBe(true);
    await act(async () => { pending[1].resolve([{id:2,code:'LATEST'}]); pending[0].resolve([{id:1,code:'OLD'}]); });
    expect(screen.queryByText('OLD')).toBeNull();
    expect(screen.getByText('LATEST')).toBeInTheDocument();
  });
  it('replays the affected domains when a scoped reload interrupts an invalidation', async () => {
    const pending = [];
    const loader = vi.fn(args => new Promise(resolve => pending.push({ ...args, resolve })));
    function ScopedWorkspace() {
      const { reload } = useQuery(loader);
      return <button onClick={() => reload('stock')}>Tải tồn kho</button>;
    }
    const tree = revision => <RefreshContext.Provider value={revision}><ScopedWorkspace /></RefreshContext.Provider>;
    const view = render(tree(0));
    await act(async () => pending[0].resolve({}));
    view.rerender(tree({ background: true, events: new Set(['order.paid']) }));
    await waitFor(() => expect(pending[1]?.events).toEqual(new Set(['order.paid'])));
    view.rerender(tree({ background: true, events: new Set(['approval.updated']) }));
    await userEvent.click(screen.getByRole('button', { name: 'Tải tồn kho' }));
    expect(pending[1].signal.aborted).toBe(true);
    expect(pending[2].source).toBe('stock');
    await act(async () => pending[2].resolve({}));
    await waitFor(() => expect(pending[3]?.events).toEqual(new Set(['order.paid', 'approval.updated'])));
    await act(async () => pending[3].resolve({}));
  });
  it('retries a failed live invalidation after backoff without periodic polling', async () => {
    vi.useFakeTimers();
    try {
      const loader = vi.fn().mockResolvedValueOnce([{id:1,code:'A'}])
        .mockRejectedValueOnce({status:429,retryAfter:5})
        .mockResolvedValueOnce([{id:1,code:'B'}]);
      const tree = revision => <RefreshContext.Provider value={revision}><Workspace loader={loader}/></RefreshContext.Provider>;
      const view = render(tree(0));
      await act(async () => {});
      view.rerender(tree({background:true,events:new Set(['order.paid'])}));
      await act(async () => {});
      expect(screen.getByText('Dữ liệu cũ')).toBeInTheDocument();
      await act(async () => vi.advanceTimersByTimeAsync(4999));
      expect(loader).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByText('B')).toBeInTheDocument();
      expect(screen.queryByText('Dữ liệu cũ')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(10000));
      expect(loader).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it('retains only transient failures and ignores unrelated events and hidden values', async () => {
    const result = await readSections({a:Promise.reject({status:503}), b:Promise.reject({status:403})},{a:1,b:2});
    expect(result.a).toBe(1);
    expect(result.b).toBeUndefined();
    expect(affectsWorkspace('sales',{event_type:'order.paid'})).toBe(true);
    expect(affectsWorkspace('hr',{event_type:'order.paid'})).toBe(false);
    expect(affectsWorkspace('sales',{category:'order'})).toBe(false);
    expect(filterRows([{name:'A',secret:'private',extra:{title:'private'}}], 'private', [{key:'name'},{key:'extra'}])).toEqual([]);
  });
});
