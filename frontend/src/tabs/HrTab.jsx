import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, RefreshButton, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

export default function HrTab({ toast, permissions }) {
  const canAttend = !permissions || permissions.includes('attendance.checkin');
  const { data: emps, loading, refreshing, error, reload, lastUpdated, stale } = useQuery(({ signal }) => api('/api/employees', { signal }), []);
  const [code, setCode] = useState('');
  const [today, setToday] = useState(null);
  const [month, setMonth] = useState('');
  const [pay, setPay] = useState(null);
  const m = useMutation(async (kind, payload) => {
    if (kind === 'checkin') {
      const r = await api('/api/attendance/checkin', { method: 'POST', body: JSON.stringify({ employee_code: payload.trim() }) });
      toast('Đã ghi nhận giờ vào' + (r.status === 'late' ? ' · Đi muộn' : ''), 'ok');
    } else if (kind === 'checkout') {
      await api('/api/attendance/checkout', { method: 'POST', body: JSON.stringify({ employee_code: payload.trim() }) });
      toast('Đã ghi nhận giờ ra', 'ok');
    } else if (kind === 'today') {
      setToday(await api('/api/hr/today'));
    } else if (kind === 'payroll') {
      setPay(null);
      setPay(await api('/api/hr/payroll-preview' + (payload.trim() ? '?month=' + encodeURIComponent(payload.trim()) : '')));
    }
    if (kind === 'checkin' || kind === 'checkout') {
      setPay(null);
      if (today) {
        setToday(null);
        try { setToday(await api('/api/hr/today')); }
        catch { toast('Đã chấm công. Chọn Hôm nay để tải lại danh sách.', 'warn'); }
      }
    }
  });

  function attend(kind) {
    if (!code.trim()) { toast('Nhập mã nhân viên', 'err'); return; }
    m.run(kind, code).catch((e) => toast(friendlyErr(e), 'err'));
  }

  if (loading) return (<><PageHeader title="Nhân sự" desc="Đang tải danh sách nhân sự…" /><LoadingState /></>);
  if (error && !emps) return (<><PageHeader title="Nhân sự" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const list = emps || [];
  const presentToday = (today || []).filter((r) => r.status === 'present' || r.status === 'late').length;
  const withSalary = list.filter((e) => e.salary_base != null).length;

  return (
    <>
      <PageHeader
        shortcuts={[
          ['hr-list', 'Hồ sơ'],
          ['hr-today', 'Ngày công'],
          ['hr-pay', 'Dự tính lương'],
        ]}
        updatedAt={lastUpdated} stale={stale}
        title="Nhân sự"
        eyebrow="Quản lý đội ngũ"
        desc="Quản lý hồ sơ, chấm công và xem lương dự kiến theo tháng."
        actions={<RefreshButton onRefresh={reload} busy={refreshing} />}
      />
      {error && <ErrorState error={error} onRetry={reload} />}

      <div className="stat-strip" role="group" aria-label="Tóm tắt nhân sự">
        <div className="stat-box"><span>Nhân sự</span><b>{list.length}</b><em>trong danh sách đã tải</em></div>
        <div className="stat-box"><span>Có mặt hôm nay</span><b>{today ? presentToday : '—'}</b><em>{today ? today.length + ' bản ghi chấm công' : 'bấm “Hôm nay” để tải'}</em></div>
        <div className="stat-box"><span>Hồ sơ có lương</span><b>{withSalary}</b><em>đã lọc theo quyền</em></div>
      </div>

      <div className="split-main-side">
        <SectionCard id="hr-list" command="Tìm nhân sự" title="Danh sách nhân sự" desc="Lọc theo phòng ban hoặc tìm theo mã và tên nhân viên.">
          <DataTable detailTitle="Hồ sơ nhân sự"
            columns={[
              { key: 'code', head: 'Mã', render: (e) => <code>{e.code}</code> },
              { key: 'name', head: 'Tên', render: (e) => <b>{e.name}</b> },
              { key: 'dept_code', head: 'Phòng' },
              { key: 'salary_base', head: 'Lương', align: 'right', render: (e) => e.salary_base != null ? fmtVND(e.salary_base) : <span className="muted">(ẩn theo quyền)</span> },
            ]}
            breakdown={{ key: 'dept_code', title: 'Nhân sự theo phòng ban', type: 'bar', unit: 'người', updatedAt: lastUpdated, stale }}
            rows={list} pageSize={40} keyOf={(e) => e.code}
            empty={{ title: 'Chưa có nhân sự', icon: 'hr' }} />
        </SectionCard>

        <div className="stack">
          <SectionCard id="hr-today" command="Xem chấm công" title="Chấm công" desc="Dùng mã nhân viên của bạn, trừ khi được phép chấm công hộ.">
            {canAttend && <div className="row">
              <FormField label="Mã nhân viên" htmlFor="hr-code"><input id="hr-code" className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="vd NV101" autoComplete="off" /></FormField>
            </div>}
            <div className="btn-row">
              {canAttend && <button type="button" className="btn" disabled={m.busy} onClick={() => attend('checkin')}><Icon name="check" size={14} />Checkin</button>}
              {canAttend && <button type="button" className="btn ghost" disabled={m.busy} onClick={() => attend('checkout')}>Checkout</button>}
              <button type="button" className="btn ghost" disabled={m.busy} onClick={() => m.run('today').catch((e) => toast(friendlyErr(e), 'err'))}>Hôm nay</button>
            </div>
            {today && (
              <div style={{ marginTop: 12 }}>
                <DataTable detailTitle="Chấm công hôm nay" columns={[{ key: 'employee_code', head: 'Mã' }, { key: 'name', head: 'Tên' }, { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> }]}
                  rows={today} pageSize={30} keyOf={r => r.id ?? r.employee_code} empty={{ title: 'Hôm nay chưa có chấm công' }} sticky={false} />
              </div>
            )}
          </SectionCard>

          <SectionCard id="hr-pay" command="Mở Lương dự kiến" title="Lương dự kiến" desc="Dựa trên số ngày công trong tháng. Bảng lương chính thức có thể thay đổi.">
            <form className="row" onSubmit={(e) => { e.preventDefault(); m.run('payroll', month).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tháng" hint="YYYY-MM, để trống = tháng hiện tại"><input className="input" type="month" disabled={m.busy} value={month} onChange={(e) => { setMonth(e.target.value); setPay(null); }} /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Xem</button>
            </form>
            {pay && <DataTable detailTitle="Lương dự kiến" columns={[{ key: 'employee_code', head: 'Mã', render: (p) => p.employee_code || p.code }, { key: 'present_days', head: 'Ngày công', align: 'right', render: (p) => p.present_days ?? p.days ?? '' }, { key: 'payroll_preview', head: 'Lương dự kiến', align: 'right', render: (p) => p.payroll_preview == null ? '—' : fmtVND(p.payroll_preview) }]} rows={pay} pageSize={30} keyOf={p => p.employee_code || p.code} empty={{ title: 'Chưa có bảng lương tháng này' }} sticky={false} />}
          </SectionCard>
        </div>
      </div>
    </>
  );
}
