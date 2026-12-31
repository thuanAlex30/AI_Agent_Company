import {useCallback, useEffect, useRef, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import {useCreatePayos, usePayosMode} from '../hooks/usePayos.js';
import {PAYOS_PATH, payosCheckoutUrl, payosQuote, payosReconcile, payosSimulate, payosStatus, validPayosRef} from '../services/payos.js';
import {getCartGeneration, useCart, useCartGeneration} from '../store/cart.js';
import {fmtVND, wholeVND} from '../utils/format.js';
import '../styles/payos.css';

const statusDetails = {
  PENDING: ['clock', 'Chờ thanh toán'],
  PAID: ['check', 'Đã thanh toán'],
  CANCELLED: ['close', 'Giao dịch đã hủy'],
  EXPIRED: ['clock', 'Phiên đã hết hạn'],
  REVIEW: ['shield', 'Đang đối soát'],
};

function positiveAmount(value) {
  const amount = wholeVND(value);
  return amount != null && amount > 0n && amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

function expirationTime(value) {
  if (!value) return '';
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.valueOf()) ? '' : date.toLocaleString('vi-VN');
}

function PayosHeader({local, title, description}) {
  return <header className="payos-head">
    <div className="payos-brand"><Icon name="wallet" size={21}/> payOS</div>
    {local && <span className="payos-mode">Mô phỏng</span>}
    <h1>{title}</h1>
    {description && <p>{description}</p>}
  </header>;
}

function TrialQuote({items, generation}) {
  const [revision, retry] = useState(0);
  const [result, setResult] = useState(null);
  const {start, busy, error} = useCreatePayos({replace: true});
  const input = JSON.stringify(items.map(({sku, qty}) => ({sku, qty})));
  useEffect(() => {
    if (!items.length) return;
    const controller = new AbortController();
    const {signal} = controller;
    const lines = JSON.parse(input);
    payosQuote(lines, signal).then(data => {
      const total = positiveAmount(data?.total);
      const quoted = new Map(data?.items?.map(item => [item.sku, item]));
      if (total == null || quoted.size !== lines.length || data.items.length !== lines.length ||
          lines.some(item => Number(quoted.get(item.sku)?.qty) !== item.qty ||
            wholeVND(quoted.get(item.sku)?.line_total) == null)) throw Error();
      if (!signal.aborted) setResult({data, total, revision});
    }).catch(() => {
      if (!signal.aborted) setResult({error: true, revision});
    });
    return () => controller.abort();
  }, [input, items.length, revision]);

  const quote = result?.revision === revision ? result : null;
  return <>
    <PayosHeader local title="Thử thanh toán payOS"
      description="Xem quy trình với tiền món trong giỏ. Phiên thử không trừ tiền và không tạo đơn hàng."/>
    {!items.length ? <p>Giỏ hàng đang trống. Hãy chọn món để bắt đầu.</p> :
      !quote ? <p role="status">Đang tính tiền món…</p> :
      quote.error ? <p className="alert err" role="alert">Chưa tính được tiền món. Hãy thử lại hoặc kiểm tra giỏ hàng.</p> :
      <>
        <ul className="payos-lines" aria-label="Món trong giỏ">
          {quote.data.items.map(item => <li key={item.sku}>
            <span>{item.qty} × {item.name}</span><strong>{fmtVND(item.line_total)}</strong>
          </li>)}
        </ul>
        <div className="payos-amount"><span>Tổng tiền món thử</span><strong>{fmtVND(quote.total)}</strong></div>
        <p className="payos-muted">Số tiền thử chỉ gồm tiền món, chưa áp dụng ưu đãi và phí giao hàng.</p>
        {error && <p className="alert err" role="alert">{error}</p>}
        <Button iconRight="arrowRight" loading={busy} data-testid="payos-local-create"
          onClick={() => {
            if (getCartGeneration() === generation) start({items: JSON.parse(input), expectedTotal: quote.total});
          }}>Tạo phiên mô phỏng</Button>
      </>}
    {items.length > 0 && (quote?.error || error) && <Button variant="ghost" icon="refresh" disabled={busy}
      onClick={() => retry(value => value + 1)}>Cập nhật giá thử</Button>}
    <Link className="ui-btn btn-ghost" to={items.length ? '/gio' : '/san-pham'}>
      {items.length ? 'Quay lại giỏ hàng' : 'Xem thực đơn'}
    </Link>
  </>;
}

function StartPayos() {
  const mode = usePayosMode();
  const items = useCart();
  const generation = useCartGeneration();
  if (mode === 'local') return <TrialQuote key={generation} generation={generation} items={items}/>;
  return <>
    <PayosHeader title="Thanh toán payOS"/>
    {mode === null ? <p role="status">Đang kiểm tra phương thức thanh toán…</p> :
      <p>{mode === 'live' ? 'Xác minh đơn hàng để xem tùy chọn thanh toán qua payOS.' : 'payOS hiện chưa khả dụng.'}</p>}
    <Link className="ui-btn btn-ghost" to="/tra-cuu">Tra cứu đơn hàng</Link>
  </>;
}

function PayosSession({reference}) {
  const active = useRef(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const local = status?.mode === 'local';
  const pending = status?.state === 'PENDING';
  const review = status?.state === 'REVIEW';
  const canReconcile = status?.mode === 'live' && (pending || review);
  const checkoutUrl = canReconcile && pending ? payosCheckoutUrl(status.checkoutUrl) : null;

  const update = useCallback(async (action, silent = false) => {
    if (!validPayosRef(reference)) return;
    if (active.current) {
      if (silent || !active.current.silent) return;
      active.current.controller.abort();
    }
    const controller = new AbortController();
    const {signal} = controller;
    active.current = {controller, silent};
    if (!silent) {
      setBusy(true);
      setError('');
    }
    try {
      if (action) await action(signal);
      const data = await payosStatus(reference, signal);
      if (data?.ref !== reference || !Object.hasOwn(statusDetails, data.state) ||
          !['local', 'live'].includes(data.mode) || positiveAmount(data.amount) == null) throw Error();
      if (!signal.aborted) {
        setStatus(data);
        setError('');
      }
    } catch (err) {
      if (!signal.aborted && !silent) {
        setError(err.status === 404 ? 'Không tìm thấy phiên thanh toán.' :
          'Chưa cập nhật được trạng thái. Hãy kiểm tra lại sau ít phút.');
      }
    } finally {
      if (active.current?.controller === controller) active.current = null;
      if (!signal.aborted && !silent) setBusy(false);
    }
  }, [reference]);

  useEffect(() => {
    const timer = setTimeout(update, 0);
    return () => {
      clearTimeout(timer);
      active.current?.controller.abort();
      active.current = null;
    };
  }, [update]);
  useEffect(() => {
    if (!canReconcile) return;
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine !== false) update(null, true);
    }, 15000);
    return () => clearInterval(timer);
  }, [canReconcile, update]);

  const [statusIcon, statusLabel] = statusDetails[status?.state] ?? [];
  const expiry = pending && expirationTime(status.expires);
  return <>
    <PayosHeader local={local} title={local ? 'Kết quả thanh toán thử' : 'Thanh toán payOS'}
      description={local ? 'Phiên mô phỏng không trừ tiền và không tạo đơn hàng.' : undefined}/>
    {!validPayosRef(reference) && <p className="alert err" role="alert">Mã phiên thanh toán không hợp lệ.</p>}
    {validPayosRef(reference) && !status && !error && <p role="status">Đang xác minh phiên thanh toán…</p>}
    {error && <p className="alert err" role="alert">{error}</p>}
    {status && <>
      <div className="payos-state" data-testid="payos-state" data-state={status.state} role="status">
        <Icon name={statusIcon} size={20}/><strong>{statusLabel}</strong>
      </div>
      {status.orderCode && <div className="payos-detail"><span>Mã phiên payOS</span><strong>{status.orderCode}</strong></div>}
      <div className="payos-amount"><span>{local ? 'Số tiền thử' : 'Số tiền giao dịch'}</span><strong>{fmtVND(status.amount)}</strong></div>
      {expiry && <p className="payos-muted">Phiên hết hạn lúc {expiry}.</p>}
      {local && pending && <div className="payos-actions">
        <Button icon="check" disabled={busy} data-testid="payos-simulate-paid"
          onClick={() => update(signal => payosSimulate(reference, 'PAID', signal))}>Mô phỏng thành công</Button>
        <Button variant="ghost" disabled={busy} data-testid="payos-simulate-cancelled"
          onClick={() => update(signal => payosSimulate(reference, 'CANCELLED', signal))}>Mô phỏng hủy</Button>
      </div>}
      {!local && pending && <p className="payos-muted">Hoàn tất chuyển khoản trên payOS. Nếu bạn đã chuyển tiền, hãy cập nhật kết quả.</p>}
      {review && <p className="payos-muted">Hệ thống đang kiểm tra giao dịch. Vui lòng chờ kết quả trước khi chuyển thêm tiền.</p>}
      {checkoutUrl && <a className="ui-btn btn-primary" href={checkoutUrl} referrerPolicy="no-referrer"
        data-testid="payos-gateway-link">Mở cổng thanh toán payOS <Icon name="external" size={18}/></a>}
    </>}
    {validPayosRef(reference) && (status || error) && <Button variant="ghost" icon="refresh" loading={busy}
      data-testid="payos-refresh" onClick={() => update(canReconcile ? signal => payosReconcile(reference, signal) : null)}>
      Cập nhật kết quả
    </Button>}
    {local && !pending && <Link className="ui-btn btn-ghost" to={PAYOS_PATH}>Thử giao dịch mới</Link>}
    <Link className="ui-btn btn-ghost" to={local ? '/gio' : '/tra-cuu'}>{local ? 'Về giỏ hàng' : 'Về tra cứu đơn'}</Link>
  </>;
}

export default function Payos() {
  usePageMeta('Thanh toán payOS', '', {noIndex: true});
  const [params] = useSearchParams();
  const reference = params.get('ref');
  return <div className="cf-page payos-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / Thanh toán payOS</nav>
    <section className="payos-panel">
      {reference == null ? <StartPayos/> : <PayosSession key={reference} reference={reference}/>}
    </section>
  </div>;
}
