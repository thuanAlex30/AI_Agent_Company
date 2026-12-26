// pages/account/Account.jsx — tai khoan khach: sidebar dieu huong + noi dung theo tab.
//
// Truoc day: 4 card trai ngang het man hinh (ho so / xac minh / dia chi / mat khau).
// Nay: sidebar co dinh ben trai, noi dung ben phai, tab duoc giu trong URL (?tab=)
// de reload / back / chia se deu dung trang thai. Mobile: sidebar tro thanh
// thanh cuon ngang (khong dung drawer vi chi 5 muc).
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { customerApi } from '../../services/customer.js';
import { logoutCustomer, logoutAllDevices, updateAccount, useAuth, invalidateAuth } from '../../store/auth.js';
import usePageMeta from '../../hooks/usePageMeta.js';
import Field, { Input, Textarea } from '../../components/ui/Field.jsx';
import Button from '../../components/ui/Button.jsx';
import Badge from '../../components/ui/Badge.jsx';
import Icon from '../../components/ui/Icon.jsx';
import { Skeleton } from '../../components/ui/Skeleton.jsx';
import { ErrorState } from '../../components/ui/States.jsx';

const EMPTY_ADDR = { label: '', recipient_name: '', phone: '', address: '', ward: '', district: '', city: '', is_default: false };

const TABS = [
  { id: 'profile', label: 'Hồ sơ', icon: 'user' },
  { id: 'addresses', label: 'Địa chỉ nhận hàng', icon: 'pin' },
  { id: 'security', label: 'Mật khẩu & bảo mật', icon: 'shield' },
];

export default function Account({ toast }) {
  const { account } = useAuth();
  const [sp, setSp] = useSearchParams();
  const tab = TABS.some((t) => t.id === sp.get('tab')) ? sp.get('tab') : 'profile';
  const setTab = (id) => {
    const n = new URLSearchParams(sp);
    if (id === 'profile') n.delete('tab'); else n.set('tab', id);
    setSp(n, { replace: true });
  };

  const [profile, setProfile] = useState({ name: '', phone: '', marketing_opt_in: false });
  const [addressLoad, setAddressLoad] = useState(0);
  const [addressResult, setAddressResult] = useState({});
  const addrLoading = addressResult.load !== addressLoad;
  const addr = addressResult.items || [];
  const addrErr = addrLoading ? '' : addressResult.error;
  const [editing, setEditing] = useState(null); // null | { id?, ...fields }
  const [pw, setPw] = useState({ old_password: '', new_password: '', confirm: '' });
  const [errors,setErrors] = useState({});
  const [busy, setBusy] = useState('');

  usePageMeta('Tài khoản của tôi', 'Hồ sơ, địa chỉ nhận hàng và bảo mật tài khoản khách hàng.');

  useEffect(() => {
    if (account) setProfile({ name: account.name || '', phone: account.phone || '', marketing_opt_in: account.marketing_opt_in === true });
  }, [account]);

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

  async function saveProfile(e) {
    e.preventDefault();
    setErrors(profile.name.trim() ? {} : {name:'Nhập họ tên'});
    if (!profile.name.trim()) { toast && toast.error('Vui lòng nhập họ tên'); return; }
    setBusy('profile');
    try {
      const d = await customerApi.updateProfile({ name: profile.name.trim(), phone: profile.phone.trim() || null, marketing_opt_in: profile.marketing_opt_in });
      updateAccount(d.account);
      toast && toast.success('Đã lưu hồ sơ');
    } catch (ex) { toast && toast.error((ex && ex.message) || 'Chưa lưu được'); }
    finally { setBusy(''); }
  }

  async function saveAddress(e) {
    e.preventDefault();
    setErrors({
      recipient: !editing.recipient_name.trim() && 'Nhập tên người nhận',
      phone: !editing.phone.trim() && 'Nhập số điện thoại',
      address: !editing.address.trim() && 'Nhập địa chỉ',
    });
    if (!editing.recipient_name.trim() || !editing.phone.trim() || !editing.address.trim()) {
      toast && toast.error('Nhập tên người nhận, SĐT và địa chỉ');
      return;
    }
    setBusy('addr');
    try {
      const body = { ...editing };
      delete body.id;
      if (editing.id) await customerApi.updateAddress(editing.id, body);
      else await customerApi.addAddress(body);
      setEditing(null);
      loadAddresses();
      toast && toast.success('Đã lưu địa chỉ');
    } catch (ex) { toast && toast.error((ex && ex.message) || 'Chưa lưu được địa chỉ'); }
    finally { setBusy(''); }
  }

  async function removeAddress(id) {
    setBusy('addr-' + id);
    try { await customerApi.deleteAddress(id); loadAddresses(); toast && toast.success('Đã xoá địa chỉ'); }
    catch (ex) { toast && toast.error((ex && ex.message) || 'Chưa xoá được'); }
    finally { setBusy(''); }
  }

  async function changePassword(e) {
    e.preventDefault();
    setErrors({password:pw.new_password.length < 8 && 'Mật khẩu cần ít nhất 8 ký tự',confirm:pw.new_password !== pw.confirm && 'Mật khẩu nhập lại không khớp'});
    if (pw.new_password.length < 8) { toast && toast.error('Mật khẩu mới cần ít nhất 8 ký tự'); return; }
    if (pw.new_password !== pw.confirm) { toast && toast.error('Mật khẩu nhập lại không khớp'); return; }
    setBusy('pw');
    try {
      await customerApi.changePassword(pw.old_password, pw.new_password);
      setPw({ old_password: '', new_password: '', confirm: '' });
      // Doi mat khau => backend thu hoi moi phien => phai dang nhap lai.
      invalidateAuth();
      toast && toast.success('Đã đổi mật khẩu — đăng nhập lại');
    } catch (ex) { toast && toast.error((ex && ex.message) || 'Chưa đổi được mật khẩu'); }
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
    setBusy('verify-' + type);
    try {
      const d = await customerApi.requestVerification(type);
      if (d.already_verified) toast && toast.success('Đã xác minh trước đó');
      else if (d.delivered) toast && toast.success('Đã gửi liên kết xác minh');
      else toast && toast.info(d.reason === 'not_configured'
        ? 'Cửa hàng chưa cấu hình kênh gửi. Vui lòng liên hệ hỗ trợ.'
        : 'Chưa gửi được liên kết xác minh. Vui lòng thử lại sau.');
    } catch (ex) { toast && toast.error((ex && ex.message) || 'Chưa gửi được liên kết xác minh'); }
    finally { setBusy(''); }
  }

  if (!account) return <div className="cf-page cafe-scope"><Skeleton h={200} /></div>;

  const initial = String(account.name || account.email || '?').trim().charAt(0).toUpperCase();

  return (
    <div className="cf-page cafe-scope">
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

          <nav className="account-nav">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-current={tab === t.id ? 'page' : undefined}
                className={tab === t.id ? 'is-active' : ''}
                onClick={e => {setTab(t.id); e.currentTarget.scrollIntoView({block:'nearest',inline:'nearest'});}}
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
              <form className="acc-card" onSubmit={saveProfile}>
                <div className="acc-card-h">
                  <div>
                    <h2>Thông tin cá nhân</h2>
                    <p>Tên và số điện thoại dùng khi giao hàng.</p>
                  </div>
                </div>
                <Field label="Họ tên" required error={errors.name}>
                  <Input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} maxLength={120} autoComplete="name" />
                </Field>
                <Field label="Số điện thoại" hint="Dùng để liên hệ giao hàng">
                  <Input value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} inputMode="tel" autoComplete="tel" maxLength={20} />
                </Field>
                <Field label="Email" hint="Email đăng nhập không đổi được tại đây">
                  <Input value={account.email} readOnly disabled />
                </Field>
                <label className="auth-check">
                  <input type="checkbox" checked={profile.marketing_opt_in} onChange={(e) => setProfile({ ...profile, marketing_opt_in: e.target.checked })} />
                  <span>Nhận thông tin khuyến mãi</span>
                </label>
                <Button type="submit" loading={busy === 'profile'}>Lưu hồ sơ</Button>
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
                    : <Button size="sm" variant="subtle" loading={busy === 'verify-email'} onClick={() => requestVerify('email')}>Gửi xác minh</Button>}
                </div>
                <div className="acc-row">
                  <span><Icon name="phone" size={15} /> Điện thoại · {account.phone || 'Chưa có'}</span>
                  {account.phone_verified
                    ? <Badge tone="ok">Đã xác minh</Badge>
                    : <Button size="sm" variant="subtle" disabled={!account.phone} loading={busy === 'verify-phone'} onClick={() => requestVerify('phone')}>Gửi xác minh</Button>}
                </div>
              </div>
            </>
          ) : null}

          {tab === 'addresses' ? (
            <div className="acc-card">
              <div className="acc-card-h">
                <div>
                  <h2>Địa chỉ nhận hàng</h2>
                  <p>Địa chỉ mặc định được điền sẵn khi thanh toán.</p>
                </div>
                {!editing ? <Button size="sm" variant="subtle" icon="plus" onClick={() => setEditing({ ...EMPTY_ADDR })}>Thêm địa chỉ</Button> : null}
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
                      <Button size="sm" variant="ghost" icon="settings" onClick={() => setEditing({ ...a })}>Sửa</Button>
                      <Button size="sm" variant="ghost" icon="trash" loading={busy === 'addr-' + a.id} onClick={() => removeAddress(a.id)}>Xoá</Button>
                    </div>
                  </div>
                ))}
              </div>

              {editing ? (
                <form className="addr-form" onSubmit={saveAddress} style={{ marginTop: 'var(--s-4)' }}>
                  <Field label="Tên người nhận" required error={errors.recipient}>
                    <Input autoComplete="shipping name" value={editing.recipient_name} onChange={(e) => setEditing({ ...editing, recipient_name: e.target.value })} maxLength={120} />
                  </Field>
                  <Field label="SĐT" required error={errors.phone}>
                    <Input autoComplete="shipping tel" value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} inputMode="tel" maxLength={20} />
                  </Field>
                  <Field label="Địa chỉ" required error={errors.address}>
                    <Textarea autoComplete="shipping street-address" rows={3} value={editing.address} onChange={(e) => setEditing({ ...editing, address: e.target.value })} maxLength={300} />
                  </Field>
                  <div className="addr-form-2">
                    <Field label="Phường/Xã"><Input value={editing.ward || ''} onChange={(e) => setEditing({ ...editing, ward: e.target.value })} maxLength={80} /></Field>
                    <Field label="Quận/Huyện"><Input value={editing.district || ''} onChange={(e) => setEditing({ ...editing, district: e.target.value })} maxLength={80} /></Field>
                  </div>
                  <Field label="Tỉnh/Thành"><Input value={editing.city || ''} onChange={(e) => setEditing({ ...editing, city: e.target.value })} maxLength={80} /></Field>
                  <label className="auth-check">
                    <input type="checkbox" checked={editing.is_default === true} onChange={(e) => setEditing({ ...editing, is_default: e.target.checked })} />
                    <span>Đặt làm địa chỉ mặc định</span>
                  </label>
                  <div className="row">
                    <Button type="submit" loading={busy === 'addr'}>Lưu địa chỉ</Button>
                    <Button type="button" variant="ghost" onClick={() => setEditing(null)}>Huỷ</Button>
                  </div>
                </form>
              ) : null}
            </div>
          ) : null}

          {tab === 'security' ? (
            <>
              <form className="acc-card" onSubmit={changePassword}>
                <div className="acc-card-h">
                  <div>
                    <h2>Đổi mật khẩu</h2>
                    <p>Đổi mật khẩu sẽ đăng xuất mọi phiên đang mở.</p>
                  </div>
                </div>
                <Field label="Mật khẩu hiện tại" required>
                  <Input type="password" value={pw.old_password} onChange={(e) => setPw({ ...pw, old_password: e.target.value })} autoComplete="current-password" />
                </Field>
                <Field label="Mật khẩu mới" required error={errors.password} hint="Ít nhất 8 ký tự, có chữ và số">
                  <Input type="password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} autoComplete="new-password" />
                </Field>
                <Field label="Nhập lại mật khẩu mới" required error={errors.confirm}>
                  <Input type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" />
                </Field>
                <Button type="submit" loading={busy === 'pw'}>Đổi mật khẩu</Button>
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
                  <span>Mọi thiết bị khác</span>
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
