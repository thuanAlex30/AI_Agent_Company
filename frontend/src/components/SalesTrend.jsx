import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery } from '../hooks/useApi.js';
import { useWorkspaceValue } from '../hooks/useWorkspaceValue.js';
import { AnalyticsChart } from './AnalyticsChart.jsx';
import { DataTable, Drawer, ErrorState, LoadingState, Pager, SectionCard, StatusBadge } from './ui.jsx';

const topics = ['order', 'approval', 'payment'];
const dayMs = 86400000;
const zone = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
const dateOf = n => new Date(n).toISOString().slice(0, 10);
const label = day => day.split('-').reverse().join('/');
const periods = { today: 'Hôm nay', yesterday: 'Hôm qua', week: '7 ngày', month: '30 ngày', quarter: '90 ngày', mtd: 'Tháng này', last: 'Tháng trước', qtd: 'Quý này', ytd: 'Năm nay', custom: 'Tùy chỉnh' };

export function salesPeriod(key, today) {
  const end = Date.parse(today);
  const [year, month] = today.split('-').map(Number);
  let from = end, to = end;
  if (key === 'yesterday') from = to = end - dayMs;
  if (key === 'week') from -= 6 * dayMs;
  if (key === 'month') from -= 29 * dayMs;
  if (key === 'quarter') from -= 89 * dayMs;
  if (key === 'mtd') from = Date.UTC(year, month - 1, 1);
  if (key === 'last') {
    from = Date.UTC(year, month - 2, 1);
    to = Date.UTC(year, month - 1, 0);
  }
  if (key === 'qtd') from = Date.UTC(year, Math.floor((month - 1) / 3) * 3, 1);
  if (key === 'ytd') from = Date.UTC(year, 0, 1);
  return { from: dateOf(from), to: dateOf(to) };
}

function DayOrders({ day, onClose }) {
  const [page, setPage] = useState(1);
  const { data, loading, error, reload, stale } = useQuery(({ signal }) =>
    api('/api/sales/trend/orders?day=' + day + '&limit=50&offset=' + (page - 1) * 50, { signal }), [day, page], { topics });
  return <Drawer open title={'Đơn ghi nhận ngày ' + label(day)} onClose={onClose}>
    {error && <ErrorState error={error} onRetry={reload} />}
    {loading && <LoadingState />}
    {data && <>
      <p className="muted">{data.total} đơn theo phạm vi được cấp{stale ? ' · Dữ liệu cũ' : ''}</p>
      <DataTable rows={data.rows} keyOf={r => r.id} detailTitle="Chi tiết đơn hàng" searchable={false}
        pageSize={0} pageInfo={'Trang ' + page} columns={[
          { key: 'code', head: 'Mã đơn' },
          { key: 'amount', head: 'Giá trị', align: 'right', render: r => fmtVND(r.amount) },
          { key: 'payment_status', head: 'Thanh toán', render: r => <StatusBadge value={r.payment_status} /> },
          { key: 'fulfillment_status', head: 'Thực hiện', render: r => <StatusBadge value={r.fulfillment_status} /> },
        ]} renderDetail={r => <p>Ngày ghi nhận · {label(r.order_date)}</p>} />
      <Pager page={page} total={data.total} pageSize={50} onPage={setPage} />
      {page > 1 && !data.rows.length && <button className="btn ghost" onClick={() => setPage(1)}>Về trang đầu</button>}
    </>}
  </Drawer>;
}

export default function SalesTrend({ canReadOrders }) {
  const today = zone.format(new Date());
  const [period, setPeriod] = useWorkspaceValue('sales-period', { key: 'month' });
  const [draft, setDraft] = useState(null);
  const [selected, select] = useWorkspaceValue('sales-day', null);
  const [open, setOpen] = useState(false);
  const { from, to } = period.key === 'custom' ? period : salesPeriod(period.key, today);
  const valid = draft?.from && draft?.to && draft.to <= today && draft.from <= draft.to &&
    Date.parse(draft.to) - Date.parse(draft.from) <= 365 * dayMs;
  const { data, error, loading, refreshing, reload, lastUpdated, stale } = useQuery(({ signal }) =>
    api('/api/sales/trend?from=' + from + '&to=' + to, { signal }), [from, to], { topics });
  const currentPeriod = data?.from === from && data?.to === to;
  const series = currentPeriod && Array.isArray(data.days) ? data.days : [];
  const days = series.filter(d => {
    if (typeof d?.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.day)) return false;
    const time = Date.parse(d.day);
    return Number.isFinite(time) && dateOf(time) === d.day;
  });
  const selectedDay = days.find(d => d.day === selected);
  function apply(next) {
    setPeriod(next); setDraft(null); select(null); setOpen(false);
  }
  function choose(item) {
    select(item.id);
    setOpen(canReadOrders && Number(days.find(d => d.day === item.id)?.orders) > 0);
  }
  if (error?.status === 403) return null;
  return <SectionCard title="Doanh thu và số đơn" desc={label(from) + ' – ' + label(to) + ' · Ngày đặt đơn, giờ Việt Nam'}
    actions={<div className="btn-row">
      <select className="record-select" aria-label="Kỳ doanh thu" value={draft ? 'custom' : period.key}
        onChange={e => e.target.value === 'custom' ? setDraft({ from, to }) : apply({ key: e.target.value })}>
        {Object.entries(periods).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <button type="button" className="btn ghost small" disabled={refreshing || loading} onClick={reload}>{refreshing ? 'Đang tải…' : 'Cập nhật'}</button>
    </div>}>
    {(draft || period.key === 'custom') && <form className="row" onSubmit={e => { e.preventDefault(); if (valid) apply({ ...draft, key: 'custom' }); }}>
      {['from', 'to'].map(k => <label key={k}>{k === 'from' ? 'Từ ngày' : 'Đến ngày'}
        <input type="date" className="input" max={today} required value={(draft || period)[k]}
          onChange={e => setDraft({ ...(draft || period), [k]: e.target.value })} /></label>)}
      <button className="btn small" disabled={!valid}>Áp dụng</button>
      {draft && <button className="btn small ghost" type="button" onClick={() => setDraft(null)}>Hủy</button>}
      {draft && !valid && <span role="alert">Chọn khoảng ngày hợp lệ, tối đa 366 ngày đến hôm nay.</span>}
    </form>}
    {loading && <LoadingState label="Đang tải doanh thu…" />}
    {error && <ErrorState error={error} onRetry={reload} />}
    {days.length !== series.length && <p className="alert warn" role="status">Một số bản ghi thiếu ngày hợp lệ nên chưa thể hiển thị trên biểu đồ.</p>}
    {currentPeriod && data.grossRevenue != null && data.refundedRevenue != null && <div className="trend-summary">
      <span>Doanh thu gộp <b>{fmtVND(data.grossRevenue)}</b></span>
      <span>Giá trị đơn hoàn <b>{fmtVND(data.refundedRevenue)}</b></span>
      <span>Doanh thu ròng <b>{fmtVND(data.netRevenue ?? data.revenue)}</b></span>
    </div>}
    {currentPeriod && <div className="trend-pair">
      <AnalyticsChart title={'Doanh thu ròng · ' + fmtVND(data.revenue)} type={days.length > 1 ? 'line' : 'column'}
        items={days.map(d => ({ id: d.day, label: label(d.day), value: d.revenue }))}
        unit="VND" format={fmtVND} selected={selected} onSelect={choose} updatedAt={lastUpdated} stale={stale} />
      <AnalyticsChart title={'Số đơn · ' + (data.orders ?? '—')} type="column" unit="đơn"
        items={days.map(d => ({ id: d.day, label: label(d.day), value: d.orders }))}
        selected={selected} onSelect={choose} updatedAt={lastUpdated} stale={stale} />
    </div>}
    {selectedDay && <div className="tbl-tools">
      <strong>{label(selectedDay.day)} · {fmtVND(selectedDay.revenue)} · {selectedDay.orders} đơn</strong>
      {canReadOrders && selectedDay.orders > 0 && <button className="btn small" onClick={() => setOpen(true)}>Xem đơn trong ngày</button>}
      <button className="btn small ghost" onClick={() => select(null)}>Bỏ chọn ngày</button>
    </div>}
    {open && selectedDay && canReadOrders && <DayOrders key={selected} day={selected} onClose={() => setOpen(false)} />}
  </SectionCard>;
}
