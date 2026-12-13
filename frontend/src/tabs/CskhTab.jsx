import { useState } from 'react';
import { api, timeLeft } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

const CATS = ['easy', 'technical', 'legal', 'complaint', 'policy_inquiry'];

async function loadCskh() {
  const [tickets, csat] = await Promise.all([api('/api/cskh/tickets'), api('/api/cskh/csat')]);
  return { tickets: tickets || [], csat: csat || null };
}

export default function CskhTab({ toast }) {
  const { data, loading, error, reload } = useQuery(loadCskh, []);
  const [msg, setMsg] = useState('');
  const [outs, setOuts] = useState([]);
  const [content, setContent] = useState('');
  const [cat, setCat] = useState('easy');
  const [pri, setPri] = useState('normal');
  const [cust, setCust] = useState('');
  const [order, setOrder] = useState('');
  const [ticket, setTicket] = useState('');
  const [stars, setStars] = useState('');
  const [slaCount, setSlaCount] = useState(null);
  const m = useMutation(async (kind, payload) => {
    if (kind === 'chat') {
      const r = await api('/api/cskh/chat', { method: 'POST', body: JSON.stringify({ message: payload }) });
      setOuts((o) => [...o, 'Bot: ' + r.reply]);
      if (r.createTicket) reload();
    } else if (kind === 'ticket') {
      await api('/api/cskh/tickets', { method: 'POST', body: JSON.stringify({ content: payload.content, category: payload.cat, priority: payload.pri }) });
      toast('Đã tạo ticket', 'ok'); setContent(''); reload();
    } else if (kind === 'patch') {
      await api('/api/cskh/tickets/' + payload.id, { method: 'PATCH', body: JSON.stringify({ status: payload.status }) });
      toast('Ticket → ' + payload.status, 'ok'); reload();
    } else if (kind === 'rating') {
      // order_id va ticket_id la hai bang KHAC nhau: khong duoc gan cung mot so
      // cho ca hai (backend assert scope rieng tung bang => se ghi sai ban ghi
      // hoac bi 403 vi ID thuoc don chu khong thuoc ticket).
      await api('/api/ratings', { method: 'POST', body: JSON.stringify({ customer_id: Number(payload.cust), order_id: Number(payload.order) || null, ticket_id: Number(payload.ticket) || null, stars: Number(payload.stars) }) });
      toast('Đã đánh giá', 'ok'); reload();
    }
  });

  async function checkSla() {
    try { const rows = await api('/api/cskh/sla'); setSlaCount(rows.length); toast('Trễ SLA: ' + rows.length + ' ticket', rows.length ? 'err' : 'ok'); }
    catch (e) { toast(friendlyErr(e), 'err'); }
  }

  if (loading) return (<><PageHeader title="Chăm sóc khách hàng" desc="Đang tải ticket và CSAT…" /><LoadingState /></>);
  if (error) return (<><PageHeader title="Chăm sóc khách hàng" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const { tickets, csat } = data;
  const openTickets = tickets.filter((t) => t.status === 'open' || t.status === 'processing');
  const resolved = tickets.filter((t) => t.status === 'resolved' || t.status === 'closed');

  return (
    <>
      <PageHeader
        title="Chăm sóc khách hàng"
        eyebrow="Customer Experience Center"
        desc="Chat hỗ trợ, ticket theo SLA giờ lịch (urgent 2h / high 4h / normal 24h / low 72h) và CSAT."
        actions={(
          <span className="btn-row">
            <button type="button" className="btn small ghost" onClick={checkSla}>List trễ SLA{slaCount != null ? ` (${slaCount})` : ''}</button>
            <button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Tải lại</button>
          </span>
        )}
      />

      <div className="stat-strip" aria-label="Tóm tắt CSKH">
        <div className="stat-box"><span>Ticket đang mở</span><b>{openTickets.length}</b><em>{tickets.length} tổng ticket</em></div>
        <div className="stat-box"><span>Đã xử lý</span><b>{resolved.length}</b><em>resolved / closed</em></div>
        <div className="stat-box"><span>CSAT trung bình</span><b>{csat ? csat.avg : '—'}</b><em>{csat ? csat.count + ' lượt đánh giá' : 'chưa có đánh giá'}</em></div>
        <div className="stat-box"><span>Trễ SLA</span><b style={{ color: slaCount ? 'var(--err)' : undefined }}>{slaCount != null ? slaCount : '—'}</b><em>{slaCount != null ? 'tại thời điểm kiểm tra' : 'bấm để kiểm tra'}</em></div>
      </div>

      <div className="split-main-side">
        <div className="stack">
          <SectionCard title="Hàng đợi ticket" desc="Tiếp nhận chuyển sang processing; Resolve đóng ticket.">
            <DataTable
              columns={[
                { key: 'code', head: 'Mã', render: (k) => <b>{k.code}</b> },
                { key: 'category', head: 'Loại', render: (k) => <StatusBadge value={k.category} dot={false} /> },
                { key: 'priority', head: 'Ưu tiên', render: (k) => <StatusBadge value={k.priority} /> },
                { key: 'sla', head: 'SLA due', render: (k) => <span className="num-tight">{(k.sla_due || '—') + (k.sla_due ? ' · ' + timeLeft(k.sla_due) : '')}</span> },
                { key: 'status', head: 'Trạng thái', render: (k) => <StatusBadge value={k.status} /> },
                { key: 'act', head: '', render: (k) => (
                  <span className="btn-row">
                    <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('patch', { id: k.id, status: 'processing' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Tiếp nhận</button>
                    <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => m.run('patch', { id: k.id, status: 'resolved' }).catch((e2) => toast(friendlyErr(e2), 'err'))}>Resolve</button>
                  </span>
                ) },
              ]}
              rows={tickets.slice(0, 20)} keyOf={(k) => k.id}
              empty={{ title: 'Chưa có ticket', hint: 'Tạo ticket đầu tiên bằng form bên cạnh.', icon: 'cskh' }} />
          </SectionCard>

          <SectionCard title="Tạo ticket" desc="POST /api/cskh/tickets.">
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (!content.trim()) { toast('Nhập nội dung ticket', 'err'); return; } m.run('ticket', { content: content.trim(), cat, pri }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Nội dung"><input className="input" style={{ minWidth: 220 }} value={content} onChange={(e) => setContent(e.target.value)} placeholder="nội dung" /></FormField>
              <FormField label="Loại"><select className="input" value={cat} onChange={(e) => setCat(e.target.value)}>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}</select></FormField>
              <FormField label="Ưu tiên"><select className="input" value={pri} onChange={(e) => setPri(e.target.value)}><option value="low">low</option><option value="normal">normal</option><option value="high">high</option><option value="urgent">urgent</option></select></FormField>
              <button className="btn" type="submit" disabled={m.busy}>Tạo ticket</button>
            </form>
          </SectionCard>
        </div>

        <div className="stack">
          <SectionCard title="Chat CSKH" desc="Qua Agent service. Nội dung chat không được log ra console.">
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (!msg.trim()) return; const v = msg.trim(); setMsg(''); m.run('chat', v).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tin nhắn"><input className="input" style={{ minWidth: 200 }} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="nhập tin nhắn" aria-label="Tin nhắn chat CSKH" /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Gửi</button>
            </form>
            <div className="chat-out" aria-live="polite">{outs.map((o, i) => <p key={i}>{o}</p>)}</div>
          </SectionCard>

          <SectionCard title="CSAT + Rating" desc="stars 1–5 bắt buộc; order/ticket có thể để trống.">
            <p>CSAT trung bình: <strong>{csat ? `${csat.avg} (${csat.count} lượt)` : '—'}</strong></p>
            <form className="row" onSubmit={(e) => { e.preventDefault(); const s = Number(stars); if (!cust || !(s >= 1 && s <= 5)) { toast('Nhập customer_id và stars 1–5', 'err'); return; } m.run('rating', { cust, order, ticket, stars }).then(() => { setCust(''); setOrder(''); setTicket(''); setStars(''); }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Customer ID"><input className="input" style={{ width: 120 }} value={cust} onChange={(e) => setCust(e.target.value)} type="number" min="1" placeholder="customer_id" /></FormField>
              <FormField label="Order ID"><input className="input" style={{ width: 130 }} value={order} onChange={(e) => setOrder(e.target.value)} type="number" min="1" placeholder="order_id" /></FormField>
              <FormField label="Ticket ID"><input className="input" style={{ width: 130 }} value={ticket} onChange={(e) => setTicket(e.target.value)} type="number" min="1" placeholder="ticket_id" /></FormField>
              <FormField label="Stars 1–5"><input className="input" style={{ width: 100 }} value={stars} onChange={(e) => setStars(e.target.value)} type="number" min="1" max="5" placeholder="stars" /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Đánh giá</button>
            </form>
          </SectionCard>
        </div>
      </div>
    </>
  );
}
