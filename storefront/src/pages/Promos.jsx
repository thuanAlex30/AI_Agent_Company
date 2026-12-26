import {useEffect, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {getPromos} from '../services/api.js';
import {getCoupon, setCoupon, getCart} from '../store/cart.js';
import usePageMeta from '../hooks/usePageMeta.js';
import {ErrorState} from '../components/ui/States.jsx';

function date(value) {
  return new Date(String(value).slice(0,10) + 'T00:00:00').toLocaleDateString('vi-VN');
}
export function Offers({compact = false, toast}) {
  const [items,setItems] = useState(null);
  const [retry, reload] = useState(0);
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState('');
  const navigate = useNavigate();
  useEffect(() => {
    let live = true;
    setFailed(false);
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
    const old = getCoupon();
    if (old && old !== code && !window.confirm('Thay mã ' + old + ' bằng ' + code + '?')) return;
    setCoupon(code);
    toast.info('Đã chọn ' + code + '. Mã sẽ được kiểm tra trong giỏ hàng.');
    navigate(getCart().length ? '/gio' : '/san-pham');
  }
  async function copy(code) {
    try {await navigator.clipboard.writeText(code); toast.success('Đã sao chép mã');}
    catch {setManual(code);}
  }
  if (failed) return compact ? null : <ErrorState title="Không tải được ưu đãi" onRetry={() => reload(n => n + 1)}/>;
  if (!items) return compact ? null : <p role="status">Đang tải ưu đãi…</p>;
  if (!items.length) return compact ? null : <p>Chưa có chương trình khuyến mãi.</p>;
  return <section className="offer-section">
    {compact && <div className="sechd"><h2>Ưu đãi</h2><Link to="/khuyen-mai">Xem tất cả →</Link></div>}
    <div className="cafe-promo-list">{items.slice(0, compact ? 3 : items.length).map(p => <article key={p.code}>
      <strong>{p.code}</strong><h3>{p.title}</h3><p>{p.description}</p>
      <small>{p.start_date && 'Từ ' + date(p.start_date)} {p.end_date && 'đến ' + date(p.end_date)}</small>
      <div><button className="ui-btn btn-primary" onClick={() => select(p.code)}>Dùng ngay</button>
        <button className="ui-btn btn-ghost" onClick={() => copy(p.code)}>Sao chép</button></div>
      {manual === p.code && <input className="ui-input" aria-label="Sao chép mã thủ công" readOnly autoFocus onFocus={e => e.target.select()} value={p.code}/>}
    </article>)}</div>
  </section>;
}
export default function Promos({toast}) {
  usePageMeta('Khuyến mãi');
  return <div className="cf-page"><h1>Khuyến mãi</h1><Offers toast={toast}/></div>;
}
