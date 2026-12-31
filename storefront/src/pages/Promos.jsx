import {useEffect, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {getPromos} from '../services/api.js';
import {useCart, useCoupon, setCoupon, getCart, getCartGeneration, useCartGeneration} from '../store/cart.js';
import usePageMeta from '../hooks/usePageMeta.js';
import {ErrorState} from '../components/ui/States.jsx';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import Modal from '../components/ui/Modal.jsx';

function date(value) {
  return new Date(String(value).slice(0,10) + 'T00:00:00').toLocaleDateString('vi-VN');
}
export function Offers({compact = false, toast}) {
  const [items,setItems] = useState(null);
  const [retry, reload] = useState(0);
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState('');
  const [selection, setReplacement] = useState(null);
  const generation = useCartGeneration();
  const replacement = selection?.generation === generation ? selection.code : '';
  const current = useCoupon();
  const cartAction = useCart().length ? 'Xem giỏ hàng' : 'Xem thực đơn';
  const navigate = useNavigate();
  useEffect(() => {
    let live = true;
    getPromos().then(rows => {
      if (live) setItems(rows.filter(p => p.code?.trim() && p.title?.trim()));
    }).catch(() => {if (live) setFailed(true);});
    return () => {live = false;};
  }, [retry]);
  function select(code) {
    if (code.length > 40) {
      toast.info('Mã vượt giới hạn 40 ký tự. Vui lòng liên hệ cửa hàng để kiểm tra.');
      return;
    }
    if (current && current !== code) setReplacement({code, generation});
    else applyCode(code);
  }
  async function applyCode(code) {
    if (generation !== getCartGeneration() || !await setCoupon(code) || generation !== getCartGeneration()) return;
    setReplacement(null);
    if (current !== code) toast.info('Đã chọn ' + code + '. Mã sẽ được kiểm tra trong giỏ hàng.');
    navigate(getCart().length ? '/gio' : '/san-pham');
  }
  async function copy(code) {
    try {await navigator.clipboard.writeText(code); toast.success('Đã sao chép mã');}
    catch {setManual(code);}
  }
  if (failed) return compact ? null : <ErrorState title="Không tải được ưu đãi" onRetry={() => {setFailed(false); reload(n => n + 1);}}/>;
  if (!items) return compact ? null : <p role="status">Đang tải ưu đãi…</p>;
  if (!items.length) return compact ? null : <p>Chưa có chương trình khuyến mãi.</p>;
  const Heading = compact ? 'h3' : 'h2';
  return <section className={compact ? 'offer-section' : undefined} aria-label="Mã ưu đãi">
    {compact && <div className="sechd"><h2>Ưu đãi</h2><Link to="/khuyen-mai">Xem tất cả <Icon name="arrowRight" size={15}/></Link></div>}
    <div className="cafe-promo-list">{items.slice(0, compact ? 3 : items.length).map(p => <article key={p.code}>
      <Heading>{p.title}</Heading>
      <strong>{p.code}</strong>
      {p.description && <p>{p.description}</p>}
      {(p.start_date || p.end_date) && <small>{p.start_date && 'Từ ' + date(p.start_date)} {p.end_date && (p.start_date ? 'đến ' : 'Đến ') + date(p.end_date)}</small>}
      <div><Button aria-label={current === p.code ? `${cartAction} với mã ${p.code}` : `Chọn mã ${p.code}`} onClick={() => select(p.code)}>
        {current === p.code ? cartAction : 'Chọn mã'}
      </Button>
        <Button variant="ghost" icon="copy" aria-label={`Sao chép mã ${p.code}`} onClick={() => copy(p.code)}>Sao chép</Button></div>
      {manual === p.code && <input className="ui-input" aria-label="Sao chép mã thủ công" readOnly autoFocus onFocus={e => e.target.select()} value={p.code}/>}
    </article>)}</div>
    <Modal open={Boolean(replacement)} title="Đổi mã ưu đãi" onClose={() => setReplacement(null)}
      footer={<><Button variant="ghost" onClick={() => setReplacement(null)}>Giữ mã {current}</Button>
        <Button onClick={() => applyCode(replacement)}>Đổi mã</Button></>}>
      <p>Thay mã <strong>{current}</strong> bằng <strong>{replacement}</strong>? Giỏ hàng sẽ kiểm tra điều kiện của mã mới.</p>
    </Modal>
  </section>;
}
export default function Promos({toast}) {
  usePageMeta('Khuyến mãi');
  return <div className="cf-page">
    <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / <span aria-current="page">Khuyến mãi</span></nav>
    <header className="shop-page-head cafe-page-head">
      <h1>Khuyến mãi</h1>
      <p>Chọn mã ưu đãi. Điều kiện áp dụng được kiểm tra trong giỏ hàng.</p>
    </header>
    <Offers toast={toast}/>
  </div>;
}
