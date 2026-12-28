import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getServices, postServiceReq } from '../services/api.js';
import Button from '../components/ui/Button.jsx';
import Field, { Input, Select, Textarea } from '../components/ui/Field.jsx';
import Icon from '../components/ui/Icon.jsx';
import { Skeleton } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import { fmtNumber, normalizePhoneVN, isPhoneVN, friendlyOrderError } from '../utils/format.js';
const MST_RE = /^\d{10}(-\d{3})?$/;

// Khung gio (chip) — chi kiem tra o client, server van la nguon quyet dinh
const SLOTS = ['08:00', '09:30', '11:00', '13:30', '15:00', '16:30'];

export default function Services({ toast }) {
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [f, setF] = useState({
    service_id: '', name: '', phone: '', email: '', slot_date: '', slot_time: '',
    party_size: 30, location: '', tax_code: '', note: '',
  });
  const [ferr, setFerr] = useState({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  // Khóa đồng bộ chống gửi lặp: `busy` là state nên hai cú click trong cùng một
  // tick đều đọc giá trị cũ (false) và sẽ gửi hai yêu cầu báo giá trùng.
  const sendingRef = useRef(false);

  usePageMeta('Teabreak văn phòng', 'Xem các gói teabreak và gửi yêu cầu báo giá tại BizOps Café.');
  useEffect(() => {
    if (!done) return;
    done.acknowledge();
    document.getElementById('service-receipt')?.focus();
  }, [done]);

  useEffect(() => {
    let live = true;
    getServices()
      .then((d) => {
        if (!live) return;
        const arr = (Array.isArray(d) ? d : d.items || []).filter(s => !['vat','delivery'].includes(s.type));
        setItems(arr);
        setF((v) => (v.service_id || !arr.length ? v : { ...v, service_id: arr[0].code }));
      })
      .catch(e => {if (live) setErr(e.message);});
    return () => {live = false;};
  }, [reloadKey]);

  function validate() {
    const e = {};
    if (!f.service_id) e.service_id = 'Chọn dịch vụ';
    if (!f.name.trim()) e.name = 'Nhập tên người đặt';
    if (!isPhoneVN(f.phone)) e.phone = 'SĐT chưa đúng. Ví dụ: 0901234567';
    if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = 'Email chưa đúng';
    if (Boolean(f.slot_date) !== Boolean(f.slot_time)) e.slot_time = 'Vui lòng chọn cả ngày và giờ tổ chức.';
    if (f.slot_date && f.slot_time) {
      const t = new Date(f.slot_date + 'T' + f.slot_time + ':00+07:00');
      if (isNaN(t.getTime()) || t.getTime() <= Date.now()) e.slot_time = 'Giờ phải trong tương lai';
    }
    const ps = Number(f.party_size);
    if (!Number.isInteger(ps) || ps < 1 || ps > 1000) e.party_size = 'Số người 1–1000';
    if (f.tax_code.trim() && !MST_RE.test(f.tax_code.trim())) e.tax_code = 'MST 10 hoặc 13 số';
    setFerr(e);
    return Object.keys(e).length === 0;
  }

  async function submit(ev) {
    ev.preventDefault();
    if (sendingRef.current || done) return;
    if (!validate()) {
      requestAnimationFrame(() => document.querySelector('.svc-form [aria-invalid=true]')?.focus());
      return;
    }
    sendingRef.current = true;
    setBusy(true);
    try {
      const slot = f.slot_date && f.slot_time ? `${f.slot_date}T${f.slot_time}:00+07:00` : '';
      const d = await postServiceReq({
        ...f,
        slot_time: slot,
        name: f.name.trim(),
        phone: normalizePhoneVN(f.phone),
        party_size: Number(f.party_size) || undefined,
      });
      setDone(d);
      toast && toast.success('Đã nhận yêu cầu ' + d.code);
    } catch (ex) {
      setFerr({submit: !ex.status || ex.status >= 500
        ? 'Chưa xác nhận được kết quả. Hãy giữ nguyên thông tin và gửi lại để nhận mã của cùng yêu cầu.'
        : friendlyOrderError(ex)});
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="cf-page cafe-scope cafe-services-page">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / <span aria-current="page">Dịch vụ teabreak</span></nav>

      <header className="shop-page-head cafe-page-head">
        <h1>Teabreak văn phòng</h1>
        <p>Chọn gói bánh và đồ uống, sau đó gửi thời gian và số người tham dự để yêu cầu báo giá.</p>
      </header>

      {err ? (
        <ErrorState title="Không tải được danh sách dịch vụ" description={err} onRetry={() => {setErr(''); setReloadKey(k => k + 1);}} />
      ) : null}

      <div className="svc-list">
        {!items && !err ? [1, 2, 3].map((i) => (
          <div className="svc-item" key={i}>
            <Skeleton h={20} w="60%" />
            <Skeleton h={14} style={{ marginTop: 10 }} />
            <Skeleton h={40} style={{ marginTop: 10 }} />
          </div>
        )) : null}

        {(items || []).map(s => (
          <article className="svc-item" key={s.code || s.id}>
            <div className="svc-body">
              {/* heading-order (WCAG): trang co <h1> nen tieu de the goi phai la <h2> */}
              <h2 className="svc-h">{s.name}</h2>
              {s.description && <p className="svc-desc">{s.description}</p>}
              <div className="svc-meta">
                <span className="svc-code">{s.code}</span>
                {s.price ? <span className="svc-price">{fmtNumber(s.price)}đ<span>/{s.unit || 'gói'}</span></span> : null}
              </div>
            </div>
            <button
              type="button"
              className="ui-btn btn-ghost svc-pick"
              disabled={busy}
              aria-label={`Chọn gói ${s.name}`}
              onClick={() => {
                setDone(null);
                setF((v) => ({ ...v, service_id: s.code }));
                requestAnimationFrame(() => {
                  document.querySelector('.svc-form input')?.focus({preventScroll:true});
                  document.querySelector('.svc-form')?.scrollIntoView({block:'start'});
                });
              }}
            >
              Chọn gói này
              <Icon name="chevronRight" size={16} />
            </button>
          </article>
        ))}

        {items && items.length === 0 ? (
          <EmptyState icon="gift" title="Chưa có gói dịch vụ" description="Vui lòng quay lại sau." />
        ) : null}
      </div>

      {!!items?.length && <div className="svc-book" id="bookform">
        <div className="svc-book-intro">
          <h2 className="section-h2">Gửi yêu cầu báo giá</h2>
          <p>Điền thông tin liên hệ và thời gian dự kiến. Sau khi gửi, bạn sẽ nhận được mã yêu cầu.</p>
        </div>

        {done ? <div id="service-receipt" className="svc-receipt" role="status" tabIndex={-1}>
          <h3>Đã nhận yêu cầu <strong>{done.code}</strong></h3>
          <p>Phiếu hỗ trợ <strong>{done.ticket}</strong>. Hãy giữ hai mã này để liên hệ khi cần.</p>
          <Button variant="ghost" onClick={() => {
            setDone(null);
            requestAnimationFrame(() => document.querySelector('.svc-form input')?.focus());
          }}>Tạo yêu cầu mới</Button>
        </div> :
        <form className="svc-form" onSubmit={submit} noValidate aria-busy={busy}>
        <fieldset disabled={busy} className="svc-fields">
        <Field label="Tên người đặt" required error={ferr.name}>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoComplete="name" />
        </Field>

        <Field label="SĐT" required error={ferr.phone}>
          <Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="09xxxxxxxx" inputMode="tel" autoComplete="tel" />
        </Field>

        <Field label="Email" error={ferr.email} hint="Nhận báo giá qua mail">
          <Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} inputMode="email" autoComplete="email" />
        </Field>

        <Field label="Dịch vụ" required error={ferr.service_id}>
          <Select value={f.service_id} onChange={(e) => setF({ ...f, service_id: e.target.value })}>
            {(items || []).map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </Select>
        </Field>

        <Field label="Ngày tổ chức" error={ferr.slot_time}>
          <Input
            type="date"
            value={f.slot_date}
            min={new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date())}
            onChange={(e) => setF({ ...f, slot_date: e.target.value })}
          />
        </Field>

        <Field label="Khung giờ" hint="Giờ Việt Nam">
          <div className="chip-row" style={{ flexWrap: 'wrap' }} role="group" aria-label="Khung giờ">
            {SLOTS.map((s) => (
              <button
                key={s}
                type="button"
                className={'chip' + (f.slot_time === s ? ' is-active' : '')}
                aria-pressed={f.slot_time === s}
                onClick={() => setF({ ...f, slot_time: f.slot_time === s ? '' : s })}
              >
                {s}
              </button>
            ))}
          </div>
        </Field>

        <Field label="Số người" required error={ferr.party_size}>
          <Input
            type="number"
            min={1}
            max={1000}
            value={f.party_size}
            onChange={(e) => setF({ ...f, party_size: e.target.value })}
          />
        </Field>

        <Field label="Địa điểm giao/setup">
          <Input value={f.location} maxLength={300} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="tòa nhà, quận/huyện" />
        </Field>

        <Field label="MST (nếu cần VAT)" error={ferr.tax_code}>
          <Input value={f.tax_code} onChange={(e) => setF({ ...f, tax_code: e.target.value })} placeholder="10 hoặc 13 số" inputMode="numeric" />
        </Field>

        <Field label="Ghi chú">
          <Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} rows={3} placeholder="khẩu vị, dị ứng, giờ setup…" maxLength={500} />
        </Field>

        </fieldset>
        <Button type="submit" loading={busy} disabled={busy} icon="check">
          {busy ? 'Đang gửi…' : 'Gửi yêu cầu báo giá'}
        </Button>
        {ferr.submit && <p role="alert" className="ui-error">{ferr.submit}</p>}
        </form>}
      </div>}
    </div>
  );
}
