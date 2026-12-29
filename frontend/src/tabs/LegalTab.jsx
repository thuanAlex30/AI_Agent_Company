import { useState } from 'react';
import { api } from '../api.js';
import { readSections, useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// [U1] Legal chỉ còn rủi ro + nhật ký kiểm tra (phê duyệt đã tách sang tab riêng).
const PAGE_SIZE = 20;
const fmtDate = (v) => (v ? String(v).replace('T', ' ').slice(0, 16) : '—');
const auditFields = {
  label: 'Nhãn', code: 'Mã', status: 'Trạng thái', level: 'Mức độ', priority: 'Ưu tiên',
  payment_status: 'Thanh toán', fulfillment_status: 'Thực hiện', stage: 'Giai đoạn', dept_code: 'Phòng ban',
};
function auditValues(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return ''; }
  }
  return Object.entries(auditFields).flatMap(([key, label]) => {
    const field = value?.[key];
    return ['number', 'boolean', 'string'].includes(typeof field) ? [label + ' · ' + field] : [];
  }).join(', ');
}
const fmtDiff = (row) => {
  const before = auditValues(row.old_json), after = auditValues(row.new_json);
  return [before && 'Trước · ' + before, after && 'Sau · ' + after].filter(Boolean).join(' → ') || 'Không có trường hiển thị';
};

async function loadLegal({ signal, previous } = {}) {
  const sections = await readSections({
    risks: api('/api/risks', { signal }),
    audit: api('/api/audit?limit=500', { signal }),
  }, previous);
  return {
    ...sections,
    risks: sections.risks ?? [],
    audit: sections.audit ?? [],
    risksOk: !!sections.risks, auditOk: !!sections.audit,
    riskError: sections.errors[0], auditError: sections.errors[1],
  };
}

export default function LegalTab({ toast, permissions }) {
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(loadLegal, []);
  const [rkTitle, setRkTitle] = useState('');
  const [rkLevel, setRkLevel] = useState('medium');


  const m = useMutation(async (kind, payload) => {
    await api('/api/risks', { method: 'POST', body: JSON.stringify({ title: payload.title, level: payload.level }) });
    toast('Đã tạo rủi ro', 'ok'); setRkTitle(''); reload();
  });

  if (loading && !data) return (<><PageHeader title="Pháp chế & Kiểm soát" desc="Đang tải rủi ro và nhật ký kiểm tra…" /><LoadingState /></>);
  if (error && !data) return (<><PageHeader title="Pháp chế & Kiểm soát" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  const { risks, audit, risksOk, auditOk } = data || { risks: [], audit: [] };
  const { riskError, auditError } = data || {};

  const openRisks = (risks || []).filter((r) => r.status === 'open').length;

  return (
    <>
      <PageHeader
        shortcuts={[
          risksOk && ['legal-risk', 'Rủi ro'],
          auditOk && ['legal-audit', 'Nhật ký'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Pháp chế & Kiểm soát"
        eyebrow="Quản trị tuân thủ"
        desc="Theo dõi rủi ro theo mức độ và tra cứu lịch sử thay đổi."
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />

      {riskError && <SectionCard title="Không tải được sổ rủi ro"><ErrorState error={riskError} onRetry={reload} /></SectionCard>}
      {auditError && <SectionCard title="Không tải được nhật ký kiểm tra"><ErrorState error={auditError} onRetry={reload} /></SectionCard>}

      <div className="stat-strip" role="group" aria-label="Tóm tắt pháp chế">
        <div className="stat-box"><span>Rủi ro</span><b>{risksOk ? (risks || []).length : '—'}</b><em>{risksOk ? openRisks + ' đang mở' : (riskError?.status === 403 ? 'không có quyền' : 'chưa tải được')}</em></div>
        <div className="stat-box"><span>Sự kiện kiểm tra</span><b>{auditOk ? (audit || []).length : '—'}</b><em>{auditOk ? 'chỉ xem' : (auditError?.status === 403 ? 'không có quyền' : 'chưa tải được')}</em></div>
      </div>

      <div className="split-main-side">
        {risksOk && (
          <SectionCard id="legal-risk" command="Mở Sổ rủi ro" title="Sổ rủi ro" desc="Xem mức độ nghiêm trọng và tình trạng xử lý từng rủi ro.">
            {(!permissions || permissions.includes('risks.write')) && <form data-unsaved={!!(rkTitle) || undefined} className="row" onSubmit={(e) => { e.preventDefault(); if (!rkTitle.trim()) { toast('Nhập tiêu đề rủi ro', 'err'); return; } m.run('risk', { title: rkTitle.trim(), level: rkLevel }).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tiêu đề rủi ro" htmlFor="risk-title"><input id="risk-title" className="input" value={rkTitle} onChange={(e) => setRkTitle(e.target.value)} placeholder="Tiêu đề rủi ro" /></FormField>
              <FormField label="Mức độ" htmlFor="risk-level"><select id="risk-level" className="input" value={rkLevel} onChange={(e) => setRkLevel(e.target.value)}><option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option><option value="critical">Nghiêm trọng</option></select></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Tạo rủi ro</button>
            </form>}
            <DataTable detailTitle="Chi tiết rủi ro" columns={[{ key: 'title', head: 'Tiêu đề' }, { key: 'level', head: 'Mức độ', render: (r) => <StatusBadge value={r.level} /> }, { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> }]}
              breakdown={{ key: 'level', title: 'Mức độ rủi ro', type: 'bar', unit: 'rủi ro', updatedAt: data.synced?.risks ?? lastUpdated, stale }}
            entity="risks" rows={risks} pageSize={20} keyOf={r => r.id ?? r.code ?? r.title} empty={{ title: 'Chưa có rủi ro', icon: 'legal' }} />
          </SectionCard>
        )}

        {auditOk && (
          <SectionCard id="legal-audit" command="Mở Nhật ký kiểm tra" title="Nhật ký kiểm tra" desc="Chỉ đọc — mỗi dòng ghi thời gian và thay đổi trước/sau.">
            <DataTable columns={[
              { key: 'created_at', head: 'Thời gian', render: (r) => <span className="num-tight">{fmtDate(r.created_at)}</span> },
              { key: 'actor', head: 'Người thực hiện' },
              { key: 'action', head: 'Thao tác', render: (r) => <StatusBadge value={r.action} dot={false} /> },
              { key: 'table_name', head: 'Bảng', render: (r) => <code>{r.table_name}</code> },
              { key: 'record_id', head: 'Bản ghi', align: 'right', render: row => row.record_key ?? row.record_id ?? '—', searchValue: row => row.record_key ?? row.record_id },
              { key: 'diff', head: 'Thay đổi', render: (r) => <details style={{ minWidth: 140, maxWidth: 340 }}><summary style={{ cursor: 'pointer' }}>Xem thay đổi</summary><div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{fmtDiff(r)}</div></details> },
            ]}
              rows={audit || []} pageSize={PAGE_SIZE} pageInfo="Tối đa 500 bản ghi từ API" keyOf={r => r.id} empty={{ title: 'Chưa có nhật ký kiểm tra', icon: 'clock' }} />

          </SectionCard>
        )}
      </div>
    </>
  );
}
