// pages/account/Account.jsx — tai khoan khach: sidebar dieu huong + noi dung theo tab.
//
// Truoc day: 4 card trai ngang het man hinh (ho so / xac minh / dia chi / mat khau).
// Nay: sidebar co dinh ben trai, noi dung ben phai, tab duoc giu trong URL (?tab=)
// de reload / back / chia se deu dung trang thai. Mobile: sidebar tro thanh
// thanh cuon ngang (khong dung drawer vi chi 5 muc).
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { customerApi } from '../../services/customer.js';
import { logoutCustomer, logoutAllDevices, updateAccount, useAuth, invalidateAuth } from '../../store/auth.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Field, { Input, Textarea } from '../../components/ui/Field.jsx';
import Button from '../../components/ui/Button.jsx';
import Badge from '../../components/ui/Badge.jsx';
import Icon from '../../components/ui/Icon.jsx';
import PasswordInput from './PasswordInput.jsx';
import { Skeleton } from '../../components/ui/Skeleton.jsx';
import { ErrorState } from '../../components/ui/States.jsx';
import { isPhoneVN } from '../../utils/format.js';
import '../../styles/checkout-account.css';

const EMPTY_ADDR = { label: '', recipient_name: '', phone: '', address: '', ward: '', district: '', city: '', is_default: false };

const TABS = [
  { id: 'profile', label: 'Hồ sơ', icon: 'user' },
  { id: 'addresses', label: 'Địa chỉ nhận hàng', icon: 'pin' },
  { id: 'security', label: 'Mật khẩu & bảo mật', icon: 'shield' },
];

export default function Account({ toast }) {
  const { account } = useAuth();
  return <AccountForm key={account?.id} account={account} toast={toast}/>;
}

function AccountForm({ account, toast }) {
  const [sp, setSp] = useSearchParams();
  const tab = TABS.some((t) => t.id === sp.get('tab')) ? sp.get('tab') : 'profile';
  const setTab = (id) => {
    const n = new URLSearchParams(sp);
    if (id === 'profile') n.delete('tab'); else n.set('tab', id);
    setSp(n, { replace: true });
  };

  const [profileDraft, setProfile] = useState({});
  const profile = {
    name: account?.name || '',
    phone: account?.phone || '',
    marketing_opt_in: account?.marketing_opt_in === true,
    ...profileDraft,
  };
  const [addressLoad, setAddressLoad] = useState(0);
  const [addressResult, setAddressResult] = useState({});
  const addrLoading = addressResult.load !== addressLoad;
  const addr = addressResult.items || [];
  const addrErr = addrLoading ? '' : addressResult.error;
  const [editing, setEditing] = useState(null); // null | { id?, ...fields }
  const [pw, setPw] = useState({ old_password: '', new_password: '', confirm: '' });
  const [errors,setErrors] = useState({});
  const [busy, setBusy] = useState('');
  const [feedback, setFeedback] = useState(null);
  const addressForm = useRef(null);

  usePageMeta('Tài khoản của tôi', 'Hồ sơ, địa chỉ nhận hàng và bảo mật tài khoản khách hàng.');

  const loadAddresses = () => setAddressLoad(n => n + 1);
  useEffect(() => {
    let active = true;
    customerApi.addresses().then(d => {
      if (active) setAddressResult({ load: addressLoad, items: d.items || [] });
    }).catch(e => {
      if (active) setAddressResult(previous => ({ ...previous, load: addressLoad, error: e.message || 'Không tải được địa chỉ' }));
    });
    return () => { active = false; };
  }, [addressLoad]);

  function validate(form, issues) {
    setErrors(issues);
    if (!Object.values(issues).some(Boolean)) return true;
    requestAnimationFrame(() => form.querySelector('[aria-invalid="true"]')?.focus());
    return false;
  }

  function changeField(setValues, name, error = name) {
    return event => {
      const value = event.target.value;
      setValues(current => ({...current, [name]: value}));
      setErrors(current => ({...current, [error]: undefined, ...(name === 'new_password' ? {confirm: undefined} : {})}));
    };
  }

  function showFeedback(section, message, error = false) {
    setFeedback({section, message, error});
  }

  function notice(section) {
    if (feedback?.section !== section) return null;
    return <p className={'alert' + (feedback.error ? ' err' : '')} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>;
  }

  function editAddress(address) {
    setErrors({});
    setFeedback(null);
    setEditing({...address});
    requestAnimationFrame(() => addressForm.current?.querySelector('input')?.focus());
  }

  async function saveProfile(e) {
    e.preventDefault();
    if (busy || !validate(e.currentTarget, {
      name: !profile.name.trim() && 'Nhập họ tên.',
      profilePhone: profile.phone.trim() && !isPhoneVN(profile.phone) && 'Nhập số điện thoại Việt Nam hợp lệ.',
    })) return;
    setBusy('profile');
    setFeedback(null);
    try {
      const d = await customerApi.updateProfile({ name: profile.name.trim(), phone: profile.phone.trim() || null, marketing_opt_in: profile.marketing_opt_in });
      updateAccount(d.account);
      setProfile({});
      showFeedback('profile', 'Đã lưu hồ sơ.');
    } catch (ex) { showFeedback('profile', ex?.message || 'Chưa lưu được hồ sơ.', true); }
    finally { setBusy(''); }
  }

  async function saveAddress(e) {
    e.preventDefault();
    if (busy || !validate(e.currentTarget, {
      recipient: !editing.recipient_name.trim() && 'Nhập tên người nhận.',
      phone: !isPhoneVN(editing.phone) && 'Nhập số điện thoại Việt Nam hợp lệ.',
      address: !editing.address.trim() && 'Nhập địa chỉ nhận hàng.',
    })) return;
    setBusy('addr');
    setFeedback(null);
    try {
      const body = { ...editing };
      delete body.id;
      if (editing.id) await customerApi.updateAddress(editing.id, body);
      else await customerApi.addAddress(body);
      setEditing(null);
      loadAddresses();
      showFeedback('addresses', 'Đã lưu địa chỉ.');
    } catch (ex) { showFeedback('addresses', ex?.message || 'Chưa lưu được địa chỉ.', true); }
    finally { setBusy(''); }
  }

  async function removeAddress(id) {
    if (busy) return;
    setBusy('addr-' + id);
    setFeedback(null);
    try {
      await customerApi.deleteAddress(id);
      if (editing?.id === id) setEditing(null);
      loadAddresses();
      showFeedback('addresses', 'Đã xóa địa chỉ.');
    } catch (ex) { showFeedback('addresses', ex?.message || 'Chưa xóa được địa chỉ.', true); }
    finally { setBusy(''); }
  }

  async function changePassword(e) {
    e.preventDefault();
    if (busy || !validate(e.currentTarget, {
      oldPassword: !pw.old_password && 'Nhập mật khẩu hiện tại.',
      password: pw.new_password.length < 8 ? 'Mật khẩu cần ít nhất 8 ký tự.' :
        (!/[A-Za-z]/.test(pw.new_password) || !/[0-9]/.test(pw.new_password)) && 'Mật khẩu cần cả chữ và số.',
      confirm: (!pw.confirm || pw.new_password !== pw.confirm) && 'Nhập lại đúng mật khẩu mới.',
    })) return;
    setBusy('pw');
    setFeedback(null);
    try {
      await customerApi.changePassword(pw.old_password, pw.new_password);
      setPw({ old_password: '', new_password: '', confirm: '' });
      // Doi mat khau => backend thu hoi moi phien => phai dang nhap lai.
      invalidateAuth();
      toast && toast.success('Đã đổi mật khẩu — đăng nhập lại');
    } catch (ex) { showFeedback('security', ex?.message || 'Chưa đổi được mật khẩu.', true); }
    finally { setBusy(''); }
  }

  async function doLogout() {
    try { await logoutCustomer(); } catch (e) { toast?.error(e.message); return; }
    toast && toast.success('Đã đăng xuất');
  }

  async function doLogoutAll() {
    try { await logoutAllDevices(); } catch (e) { toast?.error(e.message); return; }
    toast && toast.success('Đã đăng xuất khỏi mọi thiết bị');
  }

  // Gui lien ket xac minh email/SDT. Khong bao gio bao "da gui" khi backend
  // khong xac nhan (thieu provider => delivered=false, ly do that).
  async function requestVerify(type) {
    if (busy) return;
    setBusy('verify-' + type);
    setFeedback(null);
    try {
      const d = await customerApi.requestVerification(type);
      if (d.already_verified) showFeedback('verify', 'Thông tin liên hệ này đã được xác minh.');
      else if (d.delivered) showFeedback('verify', 'Đã gửi liên kết xác minh.');
      else showFeedback('verify', d.reason === 'not_configured'
        ? 'Cửa hàng chưa cấu hình kênh gửi. Vui lòng liên hệ hỗ trợ.'
        : 'Chưa gửi được liên kết xác minh. Vui lòng thử lại sau.', true);
    } catch (ex) { showFeedback('verify', ex?.message || 'Chưa gửi được liên kết xác minh.', true); }
    finally { setBusy(''); }
  }

  if (!account) return <div className="cf-page cafe-scope"><Skeleton h={200} /></div>;

  const initial = String(account.name || account.email || '?').trim().charAt(0).toUpperCase();

  return (
    <div className="cf-page cafe-scope purchase-account-page">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / Tài khoản</nav>
      <header className="cat-head shop-page-head">
        <div className="cat-head-copy">
          <h1 className="page-h1">Tài khoản của tôi</h1>
          <p>Quản lý hồ sơ, địa chỉ nhận hàng và mật khẩu.</p>
        </div>
        <Link className="ui-btn btn-ghost ui-btn-sm" to="/tai-khoan/don-hang">Đơn hàng của tôi</Link>
      </header>

      <div className="account-shell">
        {/* ---------------- Sidebar ---------------- */}
        <aside className="account-side" aria-label="Điều hướng tài khoản">
          <div className="account-id">
            <span className="account-avatar" aria-hidden="true">{initial}</span>
            <span style={{ minWidth: 0 }}>
              <strong>{account.name || 'Khách hàng'}</strong>
              <small>{account.email}</small>
            </span>
          </div>

          <nav className="account-nav" aria-label="Các mục tài khoản">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-current={tab === t.id ? 'page' : undefined}
                className={tab === t.id ? 'is-active' : ''}
                onClick={() => {setErrors({}); setTab(t.id);}}
              >
                <Icon name={t.icon} size={16} /> {t.label}
              </button>
            ))}
            <div className="account-nav-sep" />
            <Link to="/tai-khoan/don-hang"><Icon name="receipt" size={16} /> Đơn hàng của tôi</Link>
            <div className="account-nav-sep" />
            <button type="button" onClick={doLogout}><Icon name="logout" size={16} /> Đăng xuất</button>
          </nav>
        </aside>

        {/* ---------------- Noi dung ---------------- */}
        <div className="account-main">
          {tab === 'profile' ? (
            <>
              <form className="acc-card" onSubmit={saveProfile} noValidate>
                <div className="acc-card-h">
                  <div>
                    <h2>Thông tin cá nhân</h2>
                    <p>Tên và số điện thoại dùng khi giao hàng.</p>
                  </div>
                </div>
                <Field label="Họ tên" required error={errors.name}>
                  <Input name="name" value={profile.name} onChange={changeField(setProfile, 'name')} maxLength={120} autoComplete="name" readOnly={busy === 'profile'} />
                </Field>
                <Field label="Số điện thoại" error={errors.profilePhone} hint="Dùng để liên hệ giao hàng">
                  <Input type="tel" name="phone" value={profile.phone} onChange={changeField(setProfile, 'phone', 'profilePhone')} inputMode="tel" autoComplete="tel" maxLength={20} readOnly={busy === 'profile'} />
                </Field>
                <Field label="Email" hint="Email đăng nhập không đổi được tại đây">
                  <Input type="email" name="email" autoComplete="email" value={account.email} readOnly />
                </Field>
                <label className="auth-check">
                  <input type="checkbox" checked={profile.marketing_opt_in} disabled={busy === 'profile'} onChange={event => {
                    const checked = event.target.checked;
                    setProfile(current => ({...current, marketing_opt_in: checked}));
                  }} />
                  <span>Nhận thông tin khuyến mãi</span>
                </label>
                {notice('profile')}
                <Button type="submit" loading={busy === 'profile'} disabled={Boolean(busy)}>Lưu hồ sơ</Button>
              </form>

              <div className="acc-card">
                <div className="acc-card-h">
                  <div>
                    <h2>Xác minh liên hệ</h2>
                    <p>Xác minh giúp bảo vệ tài khoản và là điều kiện để đổi số điện thoại.</p>
                  </div>
                </div>
                <div className="acc-row">
                  <span><Icon name="mail" size={15} /> Email · {account.email}</span>
                  {account.email_verified
                    ? <Badge tone="ok">Đã xác minh</Badge>
                    : <Button size="sm" variant="subtle" disabled={Boolean(busy)} loading={busy === 'verify-email'} onClick={() => requestVerify('email')}>Xác minh email</Button>}
                </div>
                <div className="acc-row">
                  <span><Icon name="phone" size={15} /> Điện thoại · {account.phone || 'Chưa có'}</span>
                  {account.phone_verified
                    ? <Badge tone="ok">Đã xác minh</Badge>
                    : <Button size="sm" variant="subtle" disabled={!account.phone || Boolean(busy)} loading={busy === 'verify-phone'} onClick={() => requestVerify('phone')}>Xác minh điện thoại</Button>}
                </div>
                {notice('verify')}
              </div>
            </>
          ) : null}

          {tab === 'addresses' ? (
            <div className="acc-card">
              <div className="acc-card-h">
                <div>
                  <h2>Địa chỉ nhận hàng</h2>
                  <p>Chọn địa chỉ đã lưu khi thanh toán.</p>
                </div>
                {!editing ? <Button size="sm" variant="subtle" icon="plus" disabled={Boolean(busy)} onClick={() => editAddress(EMPTY_ADDR)}>Thêm địa chỉ</Button> : null}
              </div>

              {addrErr ? <ErrorState title="Không tải được địa chỉ" description={addrErr} onRetry={loadAddresses} /> : null}
              {addrLoading && <p role="status">Đang tải địa chỉ…</p>}
              {!addrLoading && !addrErr && !addr.length ? <p>Chưa có địa chỉ nào.</p> : null}

              <div className="addr-list">
                {addr.map((a) => (
                  <div className={'acc-addr' + (a.is_default ? ' is-default' : '')} key={a.id}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{a.recipient_name}</strong> · {a.phone}
                      {a.is_default ? <Badge tone="ok" style={{ marginLeft: 6 }}>Mặc định</Badge> : null}
                      <small style={{ display: 'block', color: 'var(--ink-400)' }}>
                        {[a.address, a.ward, a.district, a.city].filter(Boolean).join(', ')}
                      </small>
                    </div>
                    <div className="row">
                      <Button size="sm" variant="ghost" icon="settings" disabled={Boolean(busy)} onClick={() => editAddress(a)} aria-label={`Sửa địa chỉ của ${a.recipient_name}`}>Sửa</Button>
                      <Button size="sm" variant="ghost" icon="trash" disabled={Boolean(busy)} loading={busy === 'addr-' + a.id} onClick={() => removeAddress(a.id)} aria-label={`Xóa địa chỉ của ${a.recipient_name}`}>Xóa</Button>
                    </div>
                  </div>
                ))}
              </div>

              {editing ? (
                <form ref={addressForm} className="addr-form" onSubmit={saveAddress} noValidate>
                  <h3 className="purchase-summary-heading">{editing.id ? 'Sửa địa chỉ' : 'Thêm địa chỉ'}</h3>
                  <Field label="Tên người nhận" required error={errors.recipient}>
                    <Input name="recipient_name" autoComplete="shipping name" value={editing.recipient_name} onChange={changeField(setEditing, 'recipient_name', 'recipient')} maxLength={120} />
                  </Field>
                  <Field label="Số điện thoại" required error={errors.phone}>
                    <Input type="tel" name="phone" autoComplete="shipping tel" value={editing.phone} onChange={changeField(setEditing, 'phone')} inputMode="tel" maxLength={20} />
                  </Field>
                  <Field label="Địa chỉ" required error={errors.address}>
                    <Textarea name="address" autoComplete="shipping street-address" rows={3} value={editing.address} onChange={changeField(setEditing, 'address')} maxLength={300} />
                  </Field>
                  <div className="addr-form-2">
                    <Field label="Phường/Xã"><Input name="ward" autoComplete="shipping address-level3" value={editing.ward || ''} onChange={changeField(setEditing, 'ward')} maxLength={80} /></Field>
                    <Field label="Quận/Huyện"><Input name="district" autoComplete="shipping address-level2" value={editing.district || ''} onChange={changeField(setEditing, 'district')} maxLength={80} /></Field>
                  </div>
                  <Field label="Tỉnh/Thành"><Input name="city" autoComplete="shipping address-level1" value={editing.city || ''} onChange={changeField(setEditing, 'city')} maxLength={80} /></Field>
                  <label className="auth-check">
                    <input type="checkbox" checked={editing.is_default === true} onChange={(e) => setEditing({ ...editing, is_default: e.target.checked })} />
                    <span>Đặt làm địa chỉ mặc định</span>
                  </label>
                  <div className="row">
                    <Button type="submit" loading={busy === 'addr'} disabled={Boolean(busy)}>Lưu địa chỉ</Button>
                    <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => setEditing(null)}>Huỷ</Button>
                  </div>
                </form>
              ) : null}
              {notice('addresses')}
            </div>
          ) : null}

          {tab === 'security' ? (
            <>
              <form className="acc-card" onSubmit={changePassword} noValidate>
                <div className="acc-card-h">
                  <div>
                    <h2>Đổi mật khẩu</h2>
                    <p>Đổi mật khẩu sẽ đăng xuất mọi phiên đang mở.</p>
                  </div>
                </div>
                <Field label="Mật khẩu hiện tại" required error={errors.oldPassword}>
                  <PasswordInput visibilityLabel="Hiện mật khẩu hiện tại" name="old_password" value={pw.old_password} onChange={changeField(setPw, 'old_password', 'oldPassword')} autoComplete="current-password" maxLength={128} />
                </Field>
                <Field label="Mật khẩu mới" required error={errors.password} hint="Ít nhất 8 ký tự, có chữ và số">
                  <PasswordInput visibilityLabel="Hiện mật khẩu mới" name="new_password" value={pw.new_password} onChange={changeField(setPw, 'new_password', 'password')} autoComplete="new-password" maxLength={128} />
                </Field>
                <Field label="Nhập lại mật khẩu mới" required error={errors.confirm}>
                  <PasswordInput visibilityLabel="Hiện mật khẩu nhập lại" name="confirm" value={pw.confirm} onChange={changeField(setPw, 'confirm')} autoComplete="new-password" maxLength={128} />
                </Field>
                {notice('security')}
                <Button type="submit" loading={busy === 'pw'} disabled={Boolean(busy)}>Đổi mật khẩu</Button>
              </form>

              <div className="acc-card">
                <div className="acc-card-h">
                  <div>
                    <h2>Phiên đăng nhập</h2>
                    <p>Đăng xuất khỏi thiết bị này hoặc tất cả thiết bị.</p>
                  </div>
                </div>
                <div className="acc-row">
                  <span>Thiết bị hiện tại</span>
                  <Button size="sm" variant="subtle" icon="logout" onClick={doLogout}>Đăng xuất</Button>
                </div>
                <div className="acc-row">
                  <span>Mọi thiết bị</span>
                  <Button size="sm" variant="ghost" onClick={doLogoutAll}>Đăng xuất tất cả</Button>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
