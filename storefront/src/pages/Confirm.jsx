import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { lookupByToken } from '../services/api.js';
import { fmtVND, statusVN, payMethodVN, deliveryTypeVN } from '../utils/format.js';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import VietQrBox from '../components/VietQrBox.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

/** Tick SVG ve bang stroke-dashoffset (600ms, mot lan) */
function SuccessTick() {
  const [draw, setDraw] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDraw(true), 80);
    return () => clearTimeout(t);
  }, []);
  return (
    <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true" className="success-tick">
      <circle cx="36" cy="36" r="33" fill="none" stroke="var(--ok)" strokeWidth="3" opacity=".25" />
      <path
        d="M22 37 L32 47 L51 27"
        fill="none"
        stroke="var(--ok)"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          strokeDasharray: 60,
          strokeDashoffset: draw ? 0 : 60,
          transition: 'stroke-dashoffset 600ms var(--ease)',
        }}
      />
    </svg>
  );
}

export default function Confirm({ toast }) {
  const [sp] = useSearchParams();
  const code = sp.get('code') || '';
  const amount = Number(sp.get('amount') || 0);
  const pay = sp.get('pay') || '';
  const delivery = sp.get('delivery') || '';
  const awaiting = sp.get('awaiting') === '1';
  const [copied, setCopied] = useState('');
  const [checking, setChecking] = useState('');
  const [checkBusy, setCheckBusy] = useState(false);
  const checkSeqRef = useRef(0);
  const [token, setToken] = useState('');
  const [vietqr, setVietqr] = useState(null);
  const [liveAwaiting, setLiveAwaiting] = useState(awaiting);

  usePageMeta('Đặt hàng thành công', 'Đơn hàng của bạn đã được tiếp nhận.');

  useEffect(() => {
    if (!code) return;
    try {
      setToken(sessionStorage.getItem('bizops-lookup:' + code) || '');
      const raw = sessionStorage.getItem('bizops-vietqr:' + code);
      if (raw) setVietqr(JSON.parse(raw));
    } catch { setToken(''); }
  }, [code]);

  async function copy(t, label) {
    try {
      await navigator.clipboard.writeText(t);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      toast && toast.success('Không copy được — bạn ghi tay mã nhé');
    }
  }

  async function checkPaid() {
    if (checkBusy) return; // chong double-click gui 2 request
    if (!token) { setChecking('Nhập SĐT/email ở trang Tra cứu để xem trạng thái thanh toán.'); return; }
    const seq = ++checkSeqRef.current;
    setCheckBusy(true);
    setChecking('Đang kiểm tra…');
    try {
      const d = await lookupByToken(code, token);
      if (seq !== checkSeqRef.current) return; // response cu khong ghi de ket qua moi
      if (d.vietqr) setVietqr(d.vietqr);
      if (typeof d.awaiting_approval === 'boolean') setLiveAwaiting(d.awaiting_approval);
      if (d.awaiting_approval) setChecking('Đơn hàng đang chờ duyệt. Bạn chưa cần thanh toán lúc này — shop sẽ thông báo khi đơn được duyệt.');
      else setChecking(d.remain === 0
        ? `Đã thanh toán đủ ${fmtVND(d.paid)} — đơn đang được xử lý.`
        : `Còn lại ${fmtVND(d.remain)} (đã trả ${fmtVND(d.paid)}). Quét VietQR ở trên với nội dung = ${code} để thanh toán.`);
    } catch {
      if (seq === checkSeqRef.current) setChecking('Chưa ghi nhận thanh toán — hệ thống có thể mất ~1 phút, bấm lại sau nhé.');
    } finally {
      if (seq === checkSeqRef.current) setCheckBusy(false);
    }
  }

  return (
    <div className="cf-page cafe-scope">
    <div className="confirm-plane">
      <SuccessTick />
      {/* SPEC §8/§10: moi route phai co DUNG MOT <h1> (ke ca trang xac nhan).
          h2 cu giong hien thi, nhung dung <h1> de bao dam "page-has-heading-one". */}
      <h1 className="confirm-h">Đặt hàng thành công</h1>

      <div className="confirm-code">
        <span className="confirm-code-label">Mã đơn</span>
        <strong className="code">{code}</strong>
        <Button size="sm" variant="ghost" icon="copy" onClick={() => copy(code, 'code')}>
          {copied === 'code' ? 'Đã sao chép' : 'Sao chép'}
        </Button>
      </div>

      {amount ? <p>Tổng đơn: <strong>{fmtVND(amount)}</strong> (giá server lúc checkout)</p> : null}
      {pay || delivery ? <p>{pay ? <>Thanh toán: <strong>{payMethodVN(pay)}</strong></> : null}{pay && delivery ? ' · ' : ''}{delivery ? <>Nhận hàng: <strong>{deliveryTypeVN(delivery)}</strong></> : null}</p> : null}

      {liveAwaiting ? (
        <div className="alert" role="status">
          <strong>Đơn hàng đang chờ duyệt, chưa cần thanh toán.</strong> Cửa hàng sẽ liên hệ khi đơn được duyệt; lúc đó bạn mới cần chuyển khoản/COD theo phương thức đã chọn.
        </div>
      ) : pay === 'bank' ? (
        <VietQrBox vietqr={vietqr} code={code} amount={amount} copied={copied === 'qr'} onCopy={(t) => copy(t, 'qr')} />
      ) : pay === 'cash' ? (
        <div className="paybox"><p><strong>COD:</strong> đơn vị giao hàng thu tiền mặt khi giao — chuẩn bị giúp cửa hàng tổng đơn {amount ? fmtVND(amount) : ''} nhé.</p></div>
      ) : pay === 'ewallet' ? (
        <div className="paybox"><p><strong>Ví điện tử:</strong> bộ phận CSKH sẽ hướng dẫn cụ thể cho đơn {code}.</p></div>
      ) : null}

      {pay === 'bank' && !liveAwaiting ? (
      <div className="row">
        <Button size="sm" icon="refresh" onClick={checkPaid} loading={checkBusy} disabled={checkBusy}>Kiểm tra thanh toán</Button>
      </div>) : null}
      {checking ? <div className="alert" role="status">{checking}</div> : null}

      <div className="alert">
        <Icon name="shield" size={18} />
        {token
          ? 'Trong phiên này bạn tra cứu được đơn mà không cần nhập SĐT/email (mã riêng chỉ lưu trên thiết bị này). Đừng chia sẻ công khai.'
          : 'Muốn xem lại đơn? Vào mục Tra cứu đơn và nhập mã đơn kèm SĐT/email đã dùng khi đặt.'}
      </div>
      <div className="row">
        <Button size="sm" variant="ghost" icon="copy" onClick={() => copy(window.location.origin + '/tra-cuu?code=' + encodeURIComponent(code), 'link')}>
          {copied === 'link' ? 'Đã sao chép link' : 'Sao chép link tra cứu'}
        </Button>
      </div>

      <div className="row">
        <Link className="ui-btn btn-primary" to={`/tra-cuu?code=${encodeURIComponent(code)}`}>Tra cứu đơn</Link>
        <Link className="ui-btn btn-ghost" to="/san-pham">Mua tiếp</Link>
      </div>

      <p style={{ color: 'var(--ink-400)', fontSize: 'var(--fs-sm)' }}>
        Đơn đã tạo trong khu bán hàng mẫu (dữ liệu minh họa) — giữ mã đơn để tra cứu lại.
      </p>
    </div>
    </div>
  );
}
