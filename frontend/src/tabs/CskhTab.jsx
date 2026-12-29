import { useLinkedRows } from '../hooks/useLinkedRows.js';
import { useState } from 'react';
import { api, timeLeft } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import SupportChat from '../components/SupportChat.jsx';

const CATS = { easy: 'Thông thường', technical: 'Kỹ thuật', legal: 'Pháp lý', complaint: 'Khiếu nại', policy_inquiry: 'Chính sách' };

async function loadCskh({ signal } = {}) {
  const [tickets, csat] = await Promise.allSettled([api('/api/cskh/tickets', { signal }), api('/api/cskh/csat', { signal })]);
  if (tickets.status === 'rejected') throw tickets.reason;
  return { tickets: tickets.value || [], csat: csat.status === 'fulfilled' ? csat.value : null, csatError: csat.reason };
}

export default function CskhTab({ toast, permissions }) {
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(loadCskh, []);
  const [content, setContent] = useState('');
  const [cat, setCat] = useState('easy');
  const [pri, setPri] = useState('normal');
  const [cust, setCust] = useState('');
  const [order, setOrder] = useState('');
  const [ticket, setTicket] = useState('');
  const [stars, setStars] = useState('');
  const [slaOpen, setSlaOpen] = useState(false);
  const sla = useQuery(({ signal }) => slaOpen ? api('/api/cskh/sla', { signal }) : Promise.resolve(null), [slaOpen]);
  const canWrite = !permissions || permissions.includes('tickets.write');
  const canChat = !permissions || permissions.includes('chat.write');
  const canReadSla = !permissions || permissions.includes('cskh.sla.read');
  const m = useMutation(async (kind, payload) => {
    if (kind === 'ticket') {
      await api('/api/cskh/tickets', { method: 'POST', body: JSON.stringify({ content: payload.content, category: payload.cat, priority: payload.pri }) });
      toast('Đã tạo ticket', 'ok'); setContent(''); reload();
    } else if (kind === 'patch') {
      await api('/api/cskh/tickets/' + payload.id, { method: 'PATCH', body: JSON.stringify({ status: payload.status }) });
      toast(payload.status === 'processing' ? 'Đã tiếp nhận yêu cầu' : 'Đã xử lý yêu cầu', 'ok');
      reload();
      if (slaOpen) sla.reload();
    } else if (kind === 'rating') {
      // order_id va ticket_id la hai bang KHAC nhau: khong duoc gan cung mot so
      // cho ca hai (backend assert scope rieng tung bang => se ghi sai ban ghi
      // hoac bi 403 vi ID thuoc don chu khong thuoc ticket).
      await api('/api/ratings', { method: 'POST', body: JSON.stringify({ customer_id: Number(payload.cust), order_id: Number(payload.order) || null, ticket_id: Number(payload.ticket) || null, stars: Number(payload.stars) }) });
      toast('Đã đánh giá', 'ok'); setCust(''); setTicket(''); setOrder(''); setStars(''); reload();
    }
  });

  const tickets = useLinkedRows('tickets', data?.tickets, toast, lastUpdated);
  if (loading) return (<><PageHeader title="Chăm sóc khách hàng" desc="Đang tải ticket và CSAT…" /><LoadingState /></>);
  if (!data) return (<><PageHeader title="Chăm sóc khách hàng" /><ErrorState error={error} onRetry={reload} /></>);
  const { csat, csatError } = data;
  const slaCount = slaOpen && sla.data ? sla.data.length : null;
  const openTickets = tickets.filter((t) => t.status === 'open' || t.status === 'processing');
  const resolved = tickets.filter((t) => t.status === 'resolved' || t.status === 'closed');

  return (
    <>
      <PageHeader
        shortcuts={[
          ['support-tickets', 'Hàng đợi'],
          canWrite && ['support-create', 'Gửi yêu cầu'],
          canWrite && ['support-rating', 'Đánh giá'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Chăm sóc khách hàng"
        eyebrow="Trải nghiệm khách hàng"
        desc="Hạn xử lý theo giờ liên tục · Khẩn 2 giờ · Cao 4 giờ · Thường 24 giờ · Thấp 72 giờ."
        actions={(
          <span className="btn-row">
            {canReadSla && <button type="button" className="btn small ghost" aria-expanded={slaOpen} aria-controls={slaOpen ? 'cskh-sla-list' : undefined} onClick={() => setSlaOpen((open) => !open)}>{slaOpen ? 'Ẩn danh sách quá hạn' : 'Xem yêu cầu quá hạn'}</button>}
            <RefreshButton onRefresh={() => { reload(); if (slaOpen) sla.reload(); }} busy={refreshing || (slaOpen && sla.refreshing)} />
          </span>
        )}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="stat-strip" role="group" aria-label="Tóm tắt CSKH">
        <div className="stat-box"><span>Ticket đang mở</span><b>{openTickets.length}</b><em>{tickets.length} yêu cầu đã tải</em></div>
        <div className="stat-box"><span>Đã xử lý</span><b>{resolved.length}</b><em>đã giải quyết hoặc đóng</em></div>
        <div className="stat-box"><span>CSAT trung bình</span><b>{csat?.count ? csat.avg : '—'}</b><em>{csatError ? 'Chưa tải được CSAT' : `${csat?.count || 0} lượt đánh giá`}</em></div>
        {canReadSla && <button type="button" className="stat-box" aria-expanded={slaOpen}
          onClick={() => setSlaOpen(open => !open)}><span>Quá hạn SLA</span><b style={{ color: slaCount ? 'var(--err)' : undefined }}>{slaCount ?? '—'}</b><em>{slaCount != null ? 'Theo danh sách đã tải' : 'Mở danh sách để kiểm tra'}</em></button>}
      </div>

      {slaOpen && canReadSla && <div id="cskh-sla-list"><SectionCard title="Yêu cầu quá hạn SLA">
        {sla.error && <ErrorState error={sla.error} onRetry={sla.reload} />}
        {sla.loading ? <LoadingState /> : sla.data && <DataTable detailTitle="Yêu cầu quá hạn" caption="Yêu cầu quá hạn SLA" rows={sla.data}
          columns={[{ key: 'code', head: 'Mã yêu cầu' }, { key: 'priority', head: 'Ưu tiên', render: (row) => <StatusBadge value={row.priority} /> }, { key: 'sla_due', head: 'Hạn xử lý', render: (row) => `${row.sla_due} · ${timeLeft(row.sla_due)}` }]}
          empty="Không có yêu cầu quá hạn" />}
      </SectionCard></div>}

      <div className="split-main-side">
        <div className="stack">
          <SectionCard id="support-tickets" command="Xem hàng đợi hỗ trợ" title="Hàng đợi ticket" desc="Chọn một yêu cầu để xem nội dung và hạn xử lý.">
            <DataTable detailTitle="Chi tiết yêu cầu" renderDetail={k => k.content && <p className="record-content">{k.content}</p>}
              columns={[
                { key: 'code', head: 'Mã', render: (k) => <b>{k.code}</b> },
                { key: 'category', head: 'Loại', render: (k) => <StatusBadge value={k.category} dot={false} /> },
                { key: 'priority', head: 'Ưu tiên', render: (k) => <StatusBadge value={k.priority} /> },
                { key: 'sla_due', head: 'Hạn SLA', render: (k) => <span className="num-tight">{(k.sla_due || '—') + (k.sla_due ? ' · ' + timeLeft(k.sla_due) : '')}</span> },
                { key: 'status', head: 'Trạng thái', render: (k) => <StatusBadge value={k.status} /> },
                { key: 'act', head: '', render: (k) => !canWrite || !['open', 'processing'].includes(k.status) ? '—' : (
                  <span className="btn-row">
                    <button type="button" className="btn small ghost" disabled={m.busy || k.status !== 'open'} onClick={() => m.run('patch', { id: k.id, status: 'processing' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Tiếp nhận</button>
                    <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('patch', { id: k.id, status: 'resolved' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Đã xử lý</button>
                  </span>
                ) },
              ]}
              breakdown={{ key: 'priority', title: 'Mức ưu tiên hỗ trợ', type: 'distribution', unit: 'yêu cầu', updatedAt: lastUpdated, stale }}
            entity="tickets" rows={tickets} keyOf={(k) => k.id} pageSize={20}
              empty={{ title: 'Chưa có ticket', hint: 'Chưa có yêu cầu hỗ trợ trong phạm vi đang xem.', icon: 'cskh' }} />
          </SectionCard>

          {canWrite && <SectionCard id="support-create" command="Mở Tạo yêu cầu hỗ trợ" title="Tạo yêu cầu hỗ trợ">
            <form data-unsaved={!!(content) || undefined} className="row" onSubmit={(e) => { e.preventDefault(); if (!content.trim()) { toast('Nhập nội dung yêu cầu', 'err'); return; } m.run('ticket', { content: content.trim(), cat, pri }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Nội dung"><input className="input" value={content} onChange={(e) => setContent(e.target.value)} placeholder="Mô tả yêu cầu của khách hàng" /></FormField>
              <FormField label="Loại"><select className="input" value={cat} onChange={(e) => setCat(e.target.value)}>{Object.entries(CATS).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></FormField>
              <FormField label="Ưu tiên"><select className="input" value={pri} onChange={(e) => setPri(e.target.value)}><option value="low">Thấp</option><option value="normal">Bình thường</option><option value="high">Cao</option><option value="urgent">Khẩn cấp</option></select></FormField>
              <button className="btn" type="submit" disabled={m.busy}>Tạo ticket</button>
            </form>
          </SectionCard>}
        </div>

        <div className="stack">
          {canChat && <SupportChat onTicket={reload} />}

          {canWrite && <SectionCard id="support-rating" command="Mở Mức độ hài lòng" title="Mức độ hài lòng" desc="Chọn từ 1 đến 5 sao. Có thể bỏ qua mã đơn và mã yêu cầu.">
            <p>CSAT trung bình: <strong>{csat ? `${csat.avg} (${csat.count} lượt)` : '—'}</strong></p>
            <form data-unsaved={!!(cust || order || ticket || stars) || undefined} className="row" onSubmit={(e) => { e.preventDefault(); const s = Number(stars); if (!cust || !(s >= 1 && s <= 5)) { toast('Nhập mã khách hàng và số sao từ 1 đến 5', 'err'); return; } m.run('rating', { cust, order, ticket, stars }).then(() => { setCust(''); setOrder(''); setTicket(''); setStars(''); }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Mã khách hàng"><input className="input" value={cust} onChange={(e) => setCust(e.target.value)} type="number" min="1" /></FormField>
              <FormField label="Mã đơn hàng"><input className="input" value={order} onChange={(e) => setOrder(e.target.value)} type="number" min="1" /></FormField>
              <FormField label="Mã yêu cầu"><input className="input" value={ticket} onChange={(e) => setTicket(e.target.value)} type="number" min="1" /></FormField>
              <FormField label="Số sao (1–5)"><input className="input" value={stars} onChange={(e) => setStars(e.target.value)} type="number" min="1" max="5" /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Đánh giá</button>
            </form>
          </SectionCard>}
        </div>
      </div>
    </>
  );
}
