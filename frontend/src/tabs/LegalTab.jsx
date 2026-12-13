import { useState } from 'react';
import { api } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, Pager, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// [U1] Legal chỉ còn rủi ro + nhật ký kiểm tra (phê duyệt đã tách sang tab riêng).
const PAGE_SIZE = 20;
const fmtDate = (v) => (v ? String(v).replace('T', ' ').slice(0, 16) : '—');
const fmtDiff = (row) => {
  const parts = [];
  if (row.old_json) parts.push('Trước: ' + (typeof row.old_json === 'string' ? row.old_json : JSON.stringify(row.old_json)));
  if (row.new_json) parts.push('Sau: ' + (typeof row.new_json === 'string' ? row.new_json : JSON.stringify(row.new_json)));
  return parts.join(' · ') || '—';
};

async function loadLegal() {
  const settled = await Promise.allSettled([api('/api/risks'), api('/api/audit?limit=500')]);
  const val = (i, fb) => (settled[i].status === 'fulfilled' ? (settled[i].value ?? fb) : fb);
  const firstErr = settled.find((s) => s.status === 'rejected');
  return { risks: val(0, []), audit: val(1, []), risksOk: settled[0].status === 'fulfilled', auditOk: settled[1].status === 'fulfilled', firstErr: firstErr ? firstErr.reason : null };
}

export default function LegalTab({ toast }) {
  const { data, loading, refreshing, error, reload } = useQuery(loadLegal, []);
  const [rkTitle, setRkTitle] = useState('');
  const [rkLevel, setRkLevel] = useState('medium');
  const [page, setPage] = useState(1);

  const m = useMutation(async (kind, payload) => {
    await api('/api/risks', { method: 'POST', body: JSON.stringify({ title: payload.title, level: payload.level }) });
    toast('Đã tạo rủi ro', 'ok'); setRkTitle(''); reload();
  });

  if (loading && !data) return (<><PageHeader title="Pháp chế & Kiểm soát" desc="Đang tải rủi ro và nhật ký kiểm tra…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Pháp chế & Kiểm soát" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const { risks, audit, risksOk, auditOk } = data || { risks: [], audit: [] };
  const forbidden = data && data.firstErr && data.firstErr.status === 403;
  const pageRows = (audit || []).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const openRisks = (risks || []).filter((r) => r.status === 'open').length;

  return (
    <>
      <PageHeader
        title="Pháp chế & Kiểm soát"
        eyebrow="Legal & Compliance"
        desc="Rủi ro và nhật ký kiểm tra (chỉ đọc). Phê duyệt nằm ở tab Phê duyệt riêng."
        actions={<button type="button" className="btn small ghost" onClick={reload} disabled={refreshing}><Icon name="refresh" size={14} />{refreshing ? 'Đang tải…' : 'Tải lại'}</button>}
      />

      {forbidden && (
        <div className="alert info" role="status">
          <span className="alert-icon"><Icon name="lock" size={18} /></span>
          <div className="alert-body">Nhật ký kiểm tra chỉ dành cho vai trò được cấp quyền — từ chối truy cập là đúng quyền, không phải lỗi hệ thống.</div>
        </div>
      )}

      <div className="stat-strip" aria-label="Tóm tắt pháp chế">
        <div className="stat-box"><span>Rủi ro</span><b>{risksOk ? (risks || []).length : '—'}</b><em>{risksOk ? openRisks + ' đang mở' : 'không có quyền'}</em></div>
        <div className="stat-box"><span>Sự kiện kiểm tra</span><b>{auditOk ? (audit || []).length : '—'}</b><em>{auditOk ? 'read-only audit log' : 'không có quyền'}</em></div>
      </div>

      <div className="split-main-side">
        {risksOk && (
          <SectionCard title="Sổ rủi ro" desc="Thêm rủi ro mới và chọn mức độ nghiêm trọng.">
            <form className="row" onSubmit={(e) => { e.preventDefault(); if (!rkTitle.trim()) { toast('Nhập tiêu đề rủi ro', 'err'); return; } m.run('risk', { title: rkTitle.trim(), level: rkLevel }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tiêu đề rủi ro" htmlFor="risk-title"><input id="risk-title" className="input" style={{ minWidth: 220 }} value={rkTitle} onChange={(e) => setRkTitle(e.target.value)} placeholder="Tiêu đề rủi ro" /></FormField>
              <FormField label="Mức độ" htmlFor="risk-level"><select id="risk-level" className="input" value={rkLevel} onChange={(e) => setRkLevel(e.target.value)}><option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option><option value="critical">Nghiêm trọng</option></select></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Tạo rủi ro</button>
            </form>
            <DataTable columns={[{ key: 'title', head: 'Tiêu đề' }, { key: 'level', head: 'Mức độ', render: (r) => <StatusBadge value={r.level} /> }, { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> }]}
              rows={risks.slice(0, 20)} keyOf={(r, i) => (r.id ?? '') + i} empty={{ title: 'Chưa có rủi ro', icon: 'legal' }} />
          </SectionCard>
        )}

        {auditOk && (
          <SectionCard title="Nhật ký kiểm tra" desc="Chỉ đọc — mỗi dòng ghi thời gian và thay đổi trước/sau.">
            <DataTable columns={[
              { key: 'created_at', head: 'Thời gian', render: (r) => <span className="num-tight">{fmtDate(r.created_at)}</span> },
              { key: 'actor', head: 'Người thực hiện' },
              { key: 'action', head: 'Thao tác', render: (r) => <StatusBadge value={r.action} dot={false} /> },
              { key: 'table_name', head: 'Bảng', render: (r) => <code>{r.table_name}</code> },
              { key: 'record_id', head: 'Bản ghi', align: 'right' },
              { key: 'diff', head: 'Thay đổi', render: (r) => <span className="muted" style={{ display: 'inline-block', maxWidth: 340, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', verticalAlign: 'middle' }} title={fmtDiff(r)}>{fmtDiff(r)}</span> },
            ]}
              rows={pageRows} keyOf={(r, i) => (r.id ?? i)} empty={{ title: 'Chưa có nhật ký kiểm tra', icon: 'clock' }} />
            <Pager page={page} pageSize={PAGE_SIZE} total={(audit || []).length} onPage={setPage} />
          </SectionCard>
        )}
      </div>
    </>
  );
}
