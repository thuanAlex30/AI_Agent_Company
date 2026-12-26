import { useState } from 'react';
import { api, fmtVND } from '../api.js';
import { useQuery, friendlyErr } from '../hooks/useApi.js';
import { DataTable, ErrorState, FormField, LoadingState, PageHeader, SectionCard, StatusBadge, useMutation } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';

export default function HrTab({ toast }) {
  const { data: emps, loading, error, reload } = useQuery(async () => api('/api/employees'), []);
  const [code, setCode] = useState('');
  const [today, setToday] = useState(null);
  const [month, setMonth] = useState('');
  const [pay, setPay] = useState(null);
  const m = useMutation(async (kind, payload) => {
    if (kind === 'checkin') {
      const r = await api('/api/attendance/checkin', { method: 'POST', body: JSON.stringify({ employee_code: payload.trim() }) });
      toast('Checkin OK: ' + r.status, 'ok');
    } else if (kind === 'checkout') {
      await api('/api/attendance/checkout', { method: 'POST', body: JSON.stringify({ employee_code: payload.trim() }) });
      toast('Checkout OK', 'ok');
    } else if (kind === 'today') {
      setToday(await api('/api/hr/today'));
    } else if (kind === 'payroll') {
      setPay(await api('/api/hr/payroll-preview' + (payload.trim() ? '?month=' + encodeURIComponent(payload.trim()) : '')));
    }
  });

  function attend(kind) {
    if (!code.trim()) { toast('Nhập mã nhân viên', 'err'); return; }
    m.run(kind, code).catch((e) => toast(friendlyErr(e), 'err'));
  }

  if (loading) return (<><PageHeader title="Nhân sự" desc="Đang tải danh sách nhân sự…" /><LoadingState /></>);
  if (error) return (<><PageHeader title="Nhân sự" actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Thử lại</button>} /><ErrorState error={error} onRetry={reload} /></>);

  const list = emps || [];
  const presentToday = (today || []).filter((r) => r.status === 'present' || r.status === 'late').length;
  const withSalary = list.filter((e) => e.salary_base != null).length;

  return (
    <>
      <PageHeader
        title="Nhân sự"
        eyebrow="People Operations"
        desc="Chấm công, danh sách nhân sự và payroll preview. Lương do backend lọc theo quyền — giao diện không suy đoán."
        actions={<button type="button" className="btn small ghost" onClick={reload}><Icon name="refresh" size={14} />Tải lại</button>}
      />

      <div className="stat-strip" aria-label="Tóm tắt nhân sự">
        <div className="stat-box"><span>Nhân sự</span><b>{list.length}</b><em>từ /api/employees</em></div>
        <div className="stat-box"><span>Có mặt hôm nay</span><b>{today ? presentToday : '—'}</b><em>{today ? today.length + ' bản ghi chấm công' : 'bấm “Hôm nay” để tải'}</em></div>
        <div className="stat-box"><span>Cột lương hiển thị</span><b>{withSalary}</b><em>đã lọc theo quyền</em></div>
      </div>

      <div className="split-main-side">
        <SectionCard title="Danh sách nhân sự" desc="GET /api/employees — lương đã lọc ở backend (sales không thấy).">
          <DataTable
            columns={[
              { key: 'code', head: 'Mã', render: (e) => <code>{e.code}</code> },
              { key: 'name', head: 'Tên', render: (e) => <b>{e.name}</b> },
              { key: 'dept_code', head: 'Phòng' },
              { key: 'salary', head: 'Lương', align: 'right', render: (e) => e.salary_base != null ? fmtVND(e.salary_base) : <span className="muted">(ẩn theo quyền)</span> },
            ]}
            rows={list} pageSize={40} keyOf={(e) => e.code}
            empty={{ title: 'Chưa có nhân sự', icon: 'hr' }} />
        </SectionCard>

        <div className="stack">
          <SectionCard title="Chấm công" desc="Mã NV phải khớp user đăng nhập (trừ hr/manager+ chấm hộ).">
            <div className="row">
              <FormField label="Mã nhân viên" htmlFor="hr-code"><input id="hr-code" className="input" value={code} onChange={(e) => setCode(e.target.value)} placeholder="vd NV101" autoComplete="off" /></FormField>
            </div>
            <div className="btn-row">
              <button type="button" className="btn" disabled={m.busy} onClick={() => attend('checkin')}><Icon name="check" size={14} />Checkin</button>
              <button type="button" className="btn ghost" disabled={m.busy} onClick={() => attend('checkout')}>Checkout</button>
              <button type="button" className="btn ghost" disabled={m.busy} onClick={() => m.run('today').catch((e) => toast(friendlyErr(e), 'err'))}>Hôm nay</button>
            </div>
            {today && (
              <div style={{ marginTop: 12 }}>
                <DataTable columns={[{ key: 'employee_code', head: 'Mã' }, { key: 'name', head: 'Tên' }, { key: 'status', head: 'Trạng thái', render: (r) => <StatusBadge value={r.status} /> }]}
                  rows={today} pageSize={30} keyOf={(r, i) => (r.employee_code || '') + i} empty={{ title: 'Hôm nay chưa có chấm công' }} sticky={false} />
              </div>
            )}
          </SectionCard>

          <SectionCard title="Payroll preview" desc="salary/26 × ngày present. Chỉ là preview, không phải bảng lương chính thức.">
            <form className="row" onSubmit={(e) => { e.preventDefault(); m.run('payroll', month).catch((e2) => toast(friendlyErr(e2), 'err')); }}>
              <FormField label="Tháng" hint="YYYY-MM, để trống = tháng hiện tại"><input className="input" value={month} onChange={(e) => setMonth(e.target.value)} placeholder="YYYY-MM" /></FormField>
              <button className="btn" type="submit" disabled={m.busy} style={{ marginBottom: 8 }}>Xem</button>
            </form>
            {pay && <DataTable columns={[{ key: 'code', head: 'Mã', render: (p) => p.employee_code || p.code }, { key: 'days', head: 'Ngày công', align: 'right', render: (p) => p.present_days ?? p.days ?? '' }, { key: 'pay', head: 'Lương', align: 'right', render: (p) => fmtVND(p.pay ?? p.amount) }]} rows={pay} pageSize={30} keyOf={(p, i) => (p.employee_code || p.code || '') + i} empty={{ title: 'Không có dữ liệu payroll tháng này' }} sticky={false} />}
          </SectionCard>
        </div>
      </div>
    </>
  );
}
