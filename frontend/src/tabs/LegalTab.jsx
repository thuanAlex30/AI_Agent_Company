import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, Pager, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';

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

  if (loading && !data) return (<><PageHeader title="Pháp chế & Kiểm soát" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Pháp chế & Kiểm soát" actions={<button className="btn small ghost" onClick={reload}>Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const { risks, audit, risksOk, auditOk } = data || { risks: [], audit: [] };
  const forbidden = data && data.firstErr && data.firstErr.status === 403;
  const pageRows = (audit || []).slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <>
      <PageHeader title="Pháp chế & Kiểm soát" desc="Rủi ro và nhật ký kiểm tra (chỉ đọc). Phê duyệt nằm ở tab Phê duyệt riêng."
        actions={<button className="btn small ghost" onClick={reload} disabled={refreshing}>{refreshing ? 'Đang tải lại…' : 'Tải lại'}</button>} />
      {forbidden && <p style={{ color: 'var(--ink-400)', fontSize: '.9rem' }}>Nhật ký kiểm tra chỉ dành cho vai trò được cấp quyền — từ chối truy cập là đúng quyền, không phải lỗi hệ thống.</p>}

      {risksOk && (
        <SectionCard title="Rủi ro" desc="Thêm rủi ro mới, chọn mức độ nghiêm trọng.">
          <form className="row" onSubmit={(e) => { e.preventDefault(); if (!rkTitle.trim()) { toast('Nhập tiêu đề rủi ro', 'err'); return; } m.run('risk', { title: rkTitle.trim(), level: rkLevel }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
            <FormField label="Tiêu đề rủi ro" htmlFor="risk-title"><input id="risk-title" className="input" style={{ minWidth: 220 }} value={rkTitle} onChange={(e) => setRkTitle(e.target.value)} placeholder="Tiêu đề rủi ro" /></FormField>
            <FormField label="Mức độ" htmlFor="risk-level"><select id="risk-level" className="input" value={rkLevel} onChange={(e) => setRkLevel(e.target.value)}><option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option><option value="critical">Nghiêm trọng</option></select></FormField>
            <button className="btn" type="submit" disabled={m.busy}>Tạo rủi ro</button>
          </form>
          <DataTable columns={[{ key: 'title', head: 'Tiêu đề' }, { key: 'level', head: 'Mức độ', render: (r) => <StatusBadge value={r.level} /> }, { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> }]}
            rows={risks.slice(0, 20)} keyOf={(r, i) => (r.id ?? '') + i} empty={{ title: 'Chưa có rủi ro' }} />
        </SectionCard>
      )}

      {auditOk && (
        <SectionCard title="Nhật ký kiểm tra" desc="Chỉ đọc — mỗi dòng ghi thời gian và thay đổi trước/sau.">
          <DataTable columns={[
            { key: 'created_at', head: 'Thời gian', render: (r) => fmtDate(r.created_at) },
            { key: 'actor', head: 'Người thực hiện' },
            { key: 'action', head: 'Thao tác' },
            { key: 'table_name', head: 'Bảng' },
            { key: 'record_id', head: 'Bản ghi', align: 'right' },
            { key: 'diff', head: 'Thay đổi', render: (r) => fmtDiff(r) },
          ]}
            rows={pageRows} keyOf={(r, i) => (r.id ?? i)} empty={{ title: 'Chưa có nhật ký kiểm tra' }} />
          <Pager page={page} pageSize={PAGE_SIZE} total={(audit || []).length} onPage={setPage} />
        </SectionCard>
      )}
    </>
  );
}
