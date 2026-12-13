import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { ConfirmDialog, DataTable, ErrorState, FormField, LoadingState, PageHeader, Pager, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// [U2] Tab Phê duyệt riêng: mã chứng từ, số tiền, người đề xuất, ngày; xác nhận + lý do trước khi quyết định.
const PAGE_SIZE = 20;
const fmtDate = (v) => (v ? String(v).replace('T', ' ').slice(0, 16) : '—');

export default function ApprovalsTab({ toast, canDecide }) {
  const { data, loading, refreshing, error, reload } = useQuery(async () => {
    const rows = await api('/api/approvals?limit=500');
    return rows || [];
  }, []);
  const [confirm, setConfirm] = useState(null); // {approval, decision}
  const [note, setNote] = useState('');
  const [page, setPage] = useState(1);

  const m = useMutation(async (payload) => {
    await api('/api/approvals/' + payload.id + '/decide', {
      method: 'POST',
      body: JSON.stringify({ decision: payload.decision, decision_note: payload.decision_note || null }),
    });
    toast(payload.decision === 'approved' ? 'Đã duyệt ' + (payload.ref_code || ('#' + payload.id)) : 'Đã từ chối ' + (payload.ref_code || ('#' + payload.id)), 'ok');
    reload();
  });

  if (loading && !data) return (<><PageHeader title="Phê duyệt" desc="Đang tải hàng chờ phê duyệt…" /><LoadingState /></>);
  if (error && !data) {
    return (<><PageHeader title="Phê duyệt" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  }
  const pending = (data || []).filter((x) => x.status === 'pending');
  const decided = (data || []).filter((x) => x.status !== 'pending');
  const pageRows = pending.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const openDecision = (a, decision) => { setNote(''); setConfirm({ approval: a, decision }); };
  const pendingValue = pending.reduce((s, a) => s + Number(a.ref_amount || 0), 0);
  // Tổng giá trị hiển thị dạng rút gọn để không trùng chuỗi với số tiền từng dòng trong bảng.
  const compactVND = (v) => (v >= 1e9 ? (v / 1e9).toFixed(1).replace('.', ',') + ' tỷ' : v >= 1e6 ? (v / 1e6).toFixed(1).replace('.', ',') + ' tr' : v.toLocaleString('vi-VN') + 'đ');

  return (
    <>
      <PageHeader
        title="Phê duyệt"
        eyebrow="Approval Workspace"
        desc="Các đề xuất đang chờ quyết định. Người đề xuất không tự duyệt — hệ thống kiểm tra ở máy chủ."
        actions={<button type="button" className="btn small ghost" onClick={reload} disabled={refreshing}><Icon name="refresh" size={14} />{refreshing ? 'Đang tải…' : 'Tải lại'}</button>}
      />

      <div className="stat-strip" aria-label="Tóm tắt phê duyệt">
        <div className="stat-box"><span>Chờ quyết định</span><b>{pending.length}</b><em>trên {data ? data.length : 0} chứng từ</em></div>
        <div className="stat-box"><span>Giá trị chờ duyệt</span><b>{compactVND(pendingValue)}</b><em>tổng ref_amount</em></div>
        <div className="stat-box"><span>Đã xử lý</span><b>{decided.length}</b><em>approved / rejected</em></div>
        <div className="stat-box"><span>Quyền quyết định</span><b>{canDecide ? 'Có' : 'Chỉ xem'}</b><em>backend enforce</em></div>
      </div>

      {error && data && (
        <div className="alert err" role="alert">
          <span className="alert-icon"><Icon name="alert" size={18} /></span>
          <div className="alert-body">{friendlyErr(error)}</div>
          <button type="button" className="btn small ghost" onClick={reload}>Thử lại</button>
        </div>
      )}

      <SectionCard title="Đang chờ phê duyệt" desc="Xem mã chứng từ và số tiền trước khi duyệt hoặc từ chối.">
        <DataTable caption="Danh sách phê duyệt đang chờ"
          columns={[
            { key: 'ref_code', head: 'Mã chứng từ', render: (a) => <b>{a.ref_code || ('#' + a.ref_id)}</b> },
            { key: 'ref_type', head: 'Loại chứng từ', render: (a) => a.ref_type },
            { key: 'ref_amount', head: 'Số tiền', align: 'right', render: (a) => a.ref_amount != null ? <b>{fmtVND(a.ref_amount)}</b> : '—' },
            { key: 'requester', head: 'Người đề xuất', render: (a) => a.requester_username || (a.requester != null ? 'Người dùng #' + a.requester : 'Hệ thống') },
            { key: 'created_at', head: 'Ngày đề xuất', render: (a) => fmtDate(a.created_at) },
            { key: 'level', head: 'Cấp duyệt', render: (a) => <StatusBadge value={a.level} dot={false} /> },
            ...(canDecide ? [{
              key: 'act', head: 'Thao tác', render: (a) => (
                <span className="btn-row">
                  <button type="button" className="btn small" disabled={m.busy} onClick={() => openDecision(a, 'approved')}><Icon name="check" size={13} />Duyệt</button>
                  <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => openDecision(a, 'rejected')}>Từ chối</button>
                </span>
              ),
            }] : []),
          ]}
          rows={pageRows} keyOf={(a) => a.id}
          empty={{ title: 'Không có phê duyệt tồn', hint: 'Mọi đề xuất đã được xử lý.', icon: 'approvals' }} />
        <Pager page={page} pageSize={PAGE_SIZE} total={pending.length} onPage={setPage} />
      </SectionCard>

      <ConfirmDialog
        open={!!confirm}
        danger={confirm?.decision === 'rejected'}
        title={confirm?.decision === 'approved' ? 'Xác nhận duyệt chứng từ?' : 'Xác nhận từ chối chứng từ?'}
        body={confirm ? (
          <form onSubmit={(e) => e.preventDefault()}>
            <p>
              <b>{confirm.approval.ref_code || ('#' + confirm.approval.ref_id)}</b>
              {confirm.approval.ref_amount != null ? ' — ' + fmtVND(confirm.approval.ref_amount) : ''}
              {confirm.approval.note ? ' · Lý do đề xuất: ' + confirm.approval.note : ''}
            </p>
            <FormField label="Lý do quyết định">
              <textarea id="decision-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Nhập lý do (không bắt buộc)" rows={3} />
            </FormField>
          </form>
        ) : ''}
        confirmLabel={confirm?.decision === 'approved' ? 'Xác nhận duyệt' : 'Xác nhận từ chối'}
        busy={m.busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const a = confirm.approval;
          m.run({ id: a.id, decision: confirm.decision, ref_code: a.ref_code, decision_note: note.trim() || null })
            .then(() => setConfirm(null))
            .catch((e) => toast(friendlyErr(e), 'err'));
        }} />
    </>
  );
}
