import { useLinkedRows } from '../hooks/useLinkedRows.js';
import { RecordIntent } from '../hooks/useWorkspaceValue.js';
import { useContext, useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { ConfirmDialog, DataTable, ErrorState, FormField, LoadingState, jumpToSection, PageHeader, RefreshButton, SectionCard, StatusBadge, Tabs, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

// [U2] Tab Phê duyệt riêng: mã chứng từ, số tiền, người đề xuất, ngày; xác nhận + lý do trước khi quyết định.
const PAGE_SIZE = 20;
const APPROVAL_LIMIT = 100;
const dateFormat = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh',
});
function fmtDate(value) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? dateFormat.format(time) : '—';
}

function waitingTime(createdAt, updatedAt) {
  const minutes = Math.floor((new Date(updatedAt).getTime() - Date.parse(createdAt)) / 60000);
  if (!updatedAt || !Number.isFinite(minutes) || minutes < 0) return '—';
  if (minutes < 60) return minutes + ' phút';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' giờ';
  return Math.floor(minutes / 1440) + ' ngày';
}
const requesterName = (a) => a.requester_username || (a.requester != null ? 'Người dùng #' + a.requester : 'Hệ thống');
const summaryColumns = [
  { key: 'ref_code', head: 'Mã chứng từ', render: (a) => <>
    <b>{a.ref_code || ('#' + a.ref_id)}</b>
    {a.ref_type === 'contract' && a.contract_revision != null && <small> · Phiên bản {a.contract_revision}</small>}
  </> },
  { key: 'ref_type', head: 'Loại chứng từ' },
  { key: 'ref_amount', head: 'Số tiền', align: 'right', render: (a) => a.ref_amount != null ? <b>{fmtVND(a.ref_amount)}</b> : '—' },
  { key: 'requester', searchValue: requesterName, head: 'Người đề xuất', sortValue: requesterName, render: requesterName },
  { key: 'created_at', head: 'Ngày đề xuất', render: (a) => fmtDate(a.created_at) },
  { key: 'level', head: 'Cấp duyệt', render: (a) => <StatusBadge value={a.level} dot={false} /> },
];

export default function ApprovalsTab({ toast, canDecide, user }) {
  const [tab, changeTab] = useState('pending');
  const [page, setPage] = useState(0);
  function setTab(next) { setPage(0); changeTab(next); }
  const { data, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal }) =>
    api('/api/approvals?status=' + tab + '&summary=1&limit=' + APPROVAL_LIMIT + '&offset=' + page * APPROVAL_LIMIT, { signal }),
    [tab, page]);
  const rows = useLinkedRows('approvals', data?.items, toast, lastUpdated);
  const [confirm, setConfirm] = useState(null); // {approval, decision}
  const [note, setNote] = useState('');

  const intent = useContext(RecordIntent);
  const [opened, setOpened] = useState(null);

  const m = useMutation(async (payload) => {
    await api('/api/approvals/' + payload.id + '/decide', {
      method: 'POST',
      body: JSON.stringify({ decision: payload.decision, decision_note: payload.decision_note || null,
        contract_revision: payload.contract_revision }),
    });
    toast(payload.decision === 'approved' ? 'Đã duyệt ' + (payload.ref_code || ('#' + payload.id)) : 'Đã từ chối ' + (payload.ref_code || ('#' + payload.id)), 'ok');
    reload();
  });

  if (loading && !data) return (<><PageHeader title="Phê duyệt" desc="Đang tải hàng chờ phê duyệt…" /><LoadingState /></>);
  if (error && !data) {
    return (<><PageHeader title="Phê duyệt" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);
  }
  const pending = (rows || []).filter(x => x.status === 'pending');
  const decided = (rows || []).filter(x => x.status !== 'pending');
  const totals = data?.totals || {};
  const waiting = Number(totals.pending || 0), history = Number(totals.history || 0);
  const total = tab === 'pending' ? waiting : history;
  const lastPage = Math.max(0, Math.ceil(total / APPROVAL_LIMIT) - 1);
  if (data && page > lastPage) setPage(lastPage);
  if (intent?.entity === 'approvals' && intent !== opened && rows?.some(a => String(a.id) === intent.id)) {
    const next = decided.some(a => String(a.id) === intent.id) ? 'history' : 'pending';
    if (next !== tab) setTab(next);
    setOpened(intent);
  }
  const current = confirm && pending.find(a => a.id === confirm.approval.id);
  const outdated = !!confirm && (!canDecide || !current || m.error?.status === 409 ||
    ['ref_type', 'ref_id', 'ref_amount', 'level', 'requester', 'ref_code', 'note', 'contract_revision']
      .some(k => current[k] !== confirm.approval[k]));
  const openDecision = (a, decision) => { m.setError(null); setNote(''); setConfirm({ approval: a, decision }); };
  const pendingValue = totals.pending_amount;

  return (
    <>
      <PageHeader
        eyebrow="Luồng quyết định"
        updatedAt={lastUpdated} stale={stale}
        title="Phê duyệt"
        desc="Ưu tiên các đề xuất đang chờ trong phạm vi của bạn."
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />

      <div className="stat-strip" role="group" aria-label="Tóm tắt phê duyệt">
        <button type="button" className="stat-box" aria-controls="approvals-list"
          onClick={() => { setTab('pending'); jumpToSection('approvals-list'); }}><span>Chờ quyết định</span><b>{waiting}</b><em>trên {waiting + history} bước duyệt</em></button>
        <div className="stat-box stat-amount"><span>Giá trị chờ duyệt</span><b>{pendingValue == null ? '—' : fmtVND(pendingValue)}</b><em>mỗi chứng từ tính một lần</em></div>
        <button type="button" className="stat-box" aria-controls="approvals-list"
          onClick={() => { setTab('history'); jumpToSection('approvals-list'); }}><span>Đã xử lý</span><b>{history}</b><em>bước duyệt</em></button>
        <div className="stat-box"><span>Quyền quyết định</span><b>{canDecide ? 'Có' : 'Chỉ xem'}</b></div>
      </div>

      {error && data && (
        <div className="alert err" role="alert">
          <span className="alert-icon"><Icon name="alert" size={18} /></span>
          <div className="alert-body">{friendlyErr(error)}</div>
          <button type="button" className="btn small ghost" onClick={reload}>Thử lại</button>
        </div>
      )}

      <SectionCard id="approvals-list" command="Xem chứng từ phê duyệt" title="Chứng từ phê duyệt">
        <Tabs items={[{ id: 'pending', label: 'Đang chờ', count: waiting }, { id: 'history', label: 'Đã xử lý', count: history }]}
          value={tab} onChange={setTab} ariaLabel="Trạng thái phê duyệt" panelId="approval-list" />
        <div id="approval-list" role="tabpanel" aria-labelledby={`approval-list-tab-${tab}`} className="workspace-tab-panel">
        {lastPage > 0 && <div className="tbl-tools" aria-label="Nhóm hồ sơ">
          <button className="btn small ghost" disabled={page === 0 || refreshing} onClick={() => setPage(page - 1)}>Nhóm trước</button>
          <span role="status">{page * APPROVAL_LIMIT + 1}–{Math.min((page + 1) * APPROVAL_LIMIT, total)} / {total} bước duyệt</span>
          <button className="btn small ghost" disabled={page >= lastPage || refreshing} onClick={() => setPage(page + 1)}>Nhóm sau</button>
        </div>}
        {tab === 'pending' ? <DataTable detailTitle="Chi tiết đề xuất" caption="Danh sách phê duyệt đang chờ"
          columns={[
            ...summaryColumns,
            { key: 'waiting', head: 'Đã chờ lúc tải', sortValue: a => -Date.parse(a.created_at),
              render: a => waitingTime(a.created_at, lastUpdated) },
            ...(canDecide ? [{
              key: 'act', head: 'Thao tác', render: (a) => user?.id != null && String(a.requester) === String(user.id) ? <span>Do bạn đề xuất</span> : (
                <span className="btn-row">
                  <button type="button" className="btn small" disabled={m.busy} onClick={() => openDecision(a, 'approved')}><Icon name="check" size={13} />Duyệt</button>
                  <button type="button" className="btn small ghost" disabled={m.busy} onClick={() => openDecision(a, 'rejected')}>Từ chối</button>
                </span>
              ),
            }] : []),
          ]}
          key="pending" breakdown={{ key: 'level', title: 'Hồ sơ theo cấp phê duyệt', type: 'bar', unit: 'hồ sơ', updatedAt: lastUpdated, stale }}
            entity="approvals" rows={pending} keyOf={(a) => a.id} pageSize={PAGE_SIZE}
          empty={{ title: 'Không có phê duyệt tồn', hint: 'Chưa có chứng từ chờ duyệt trong danh sách đã tải.', icon: 'approvals' }} />
          : <DataTable detailTitle="Chi tiết phê duyệt" caption="Lịch sử phê duyệt" key="history" breakdown={{ key: 'status', title: 'Kết quả phê duyệt', type: 'distribution', unit: 'hồ sơ', updatedAt: lastUpdated, stale }}
            entity="approvals" rows={decided} pageSize={PAGE_SIZE}
            columns={[
              ...summaryColumns,
              { key: 'status', head: 'Quyết định', render: (a) => <StatusBadge value={a.status} /> },
              { key: 'decision_note', head: 'Lý do quyết định', render: (a) => a.decision_note || '—' },
            ]} empty={{ title: 'Chưa có phê duyệt đã xử lý', icon: 'approvals' }} />}
        </div>
      </SectionCard>

      <ConfirmDialog
        open={!!confirm}
        disabled={outdated || refreshing || !!error}
        danger={confirm?.decision === 'rejected'}
        title={confirm?.decision === 'approved' ? 'Xác nhận duyệt chứng từ?' : 'Xác nhận từ chối chứng từ?'}
        body={confirm ? (
          <>
            {outdated && <p role="alert">Chứng từ đã thay đổi. Đóng hộp thoại và kiểm tra lại trước khi quyết định.</p>}
            <dl className="decision-details">
              <div><dt>Chứng từ</dt><dd>{confirm.approval.ref_code || ('#' + confirm.approval.ref_id)}</dd></div>
              {confirm.approval.ref_type === 'contract' && <div><dt>Phiên bản hợp đồng</dt><dd>{confirm.approval.contract_revision ?? '—'}</dd></div>}
              {confirm.approval.ref_amount != null && <div><dt>Số tiền</dt><dd>{fmtVND(confirm.approval.ref_amount)}</dd></div>}
              <div><dt>Người đề xuất</dt><dd>{requesterName(confirm.approval)}</dd></div>
              <div><dt>Đã chờ lúc tải</dt><dd>{waitingTime(confirm.approval.created_at, lastUpdated)}</dd></div>
              <div><dt>Thời điểm đề xuất</dt><dd>{fmtDate(confirm.approval.created_at)}</dd></div>
              {confirm.approval.note && <div><dt>Lý do đề xuất</dt><dd>{confirm.approval.note}</dd></div>}
            </dl>
            <FormField label="Lý do quyết định" hint="Không bắt buộc" error={m.error ? friendlyErr(m.error) : undefined}>
              <textarea id="decision-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Nhập lý do (không bắt buộc)" rows={3} />
            </FormField>
          </>
        ) : ''}
        confirmLabel={confirm?.decision === 'approved' ? 'Xác nhận duyệt' : 'Xác nhận từ chối'}
        busy={m.busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (outdated || refreshing || error) return;
          const a = confirm.approval;
          m.run({ id: a.id, decision: confirm.decision, ref_code: a.ref_code, decision_note: note.trim() || null,
            contract_revision: a.ref_type === 'contract' ? a.contract_revision : undefined })
            .then(() => setConfirm(null))
            .catch(err => { if ([400, 403, 409].includes(err.status)) reload(); });
        }} />
    </>
  );
}
