import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getPromos } from '../services/api.js';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import { SkeletonCard } from '../components/ui/Skeleton.jsx';
import { EmptyState, ErrorState } from '../components/ui/States.jsx';
import usePageMeta from '../hooks/usePageMeta.js';
import { todayISO } from '../utils/format.js';

function isActive(m) {
  const t = todayISO();
  // Chi so sanh ngay khi server tra dung dang YYYY-MM-DD; dang khac thi coi nhu
  // khong co gioi han ngay (khong tu y an chuong trinh con hieu luc).
  const start = String(m.start_date || '').slice(0, 10);
  const end = String(m.end_date || '').slice(0, 10);
  if (start && start > t) return false;
  if (end && end < t) return false;
  return true;
}

function PromoCard({ m, active }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(m.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }
  return (
    <article className="promo-item">
      <div className="promo-item-head">
        <span className="promo-item-code">{m.code}</span>
        <span className={'promo-item-state' + (active ? ' is-live' : '')}>{active ? 'Đang chạy' : 'Sắp tới / đã hết'}</span>
      </div>
      {/* heading-order (WCAG): trang co <h1> nen tieu de the goi phai la <h2> */}
      <h2 className="promo-item-h">{m.title}</h2>
      <p className="promo-item-desc">{m.description}</p>
      <p className="promo-dates">
        <Icon name="clock" size={14} /> {m.start_date || ''} → {m.end_date || 'khi có TB mới'}
      </p>
      <div className="promo-item-actions">
        <Button size="sm" variant="ghost" icon="copy" onClick={copy}>
          {copied ? 'Đã sao chép' : 'Sao chép mã'}
        </Button>
        {active ? <Link className="ui-btn btn-primary ui-btn-sm" to="/san-pham">Dùng ngay →</Link> : null}
      </div>
    </article>
  );
}

export default function Promos() {
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  usePageMeta('Khuyến mãi (demo F&B)', 'Ưu đãi mẫu trong khu demo F&B — dữ liệu minh họa.');

  useEffect(() => {
    setItems(null);
    setErr('');
    // Loi mang khong duoc hien thanh "chua co chuong trinh nao".
    getPromos().then(setItems).catch((e) => setErr((e && e.message) || 'Không tải được khuyến mãi.'));
  }, [reloadKey]);

  const act = (items || []).filter(isActive);
  const soon = (items || []).filter((m) => !isActive(m));

  return (
    <div className="cf-page cafe-scope">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/demo-fb">BizOps Café</Link> / Khuyến mãi</nav>
      <header className="cat-head">
        <div className="cat-head-copy">
          <h1 className="cat-head-h">Khuyến mãi</h1>
          <p className="cat-head-meta">{act.length} chương trình đang chạy</p>
          <p className="cat-head-desc">Mã áp dụng ở bước thanh toán. Hệ thống kiểm tra lại điều kiện và thời gian hiệu lực trước khi trừ tiền.</p>
        </div>
      </header>

      {!items ? <div className="promo-list">{[1, 2, 3].map((i) => <SkeletonCard key={i} />)}</div> : null}

      {err ? (
        <ErrorState
          title="Không tải được khuyến mãi"
          description={err}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      ) : null}

      {items && items.length === 0 && !err ? (
        <EmptyState
          icon="tag"
          title="Chưa có chương trình"
          description="Theo dõi fanpage/Zalo OA hoặc hỏi chat góc phải nhé."
          action={<Button variant="ghost" icon="refresh" onClick={() => setReloadKey((k) => k + 1)}>Tải lại</Button>}
        />
      ) : null}

      {act.length > 0 ? <div className="promo-list">{act.map((m) => <PromoCard key={m.code} m={m} active />)}</div> : null}

      {soon.length > 0 ? (
        <div className="promo-soon">
          <h2 className="section-h2">Sắp tới / vừa hết</h2>
          <div className="promo-list">{soon.map((m) => <PromoCard key={m.code} m={m} active={false} />)}</div>
        </div>
      ) : null}

      <div className="promo-note">
        <strong>Giá hiển thị có thể thay đổi theo giờ</strong>
        <p>
          BizOps AI áp bảng giá theo kênh và khung giờ ở phía hệ thống. Giá cuối cùng, khuyến mãi và phí
          giao được xác thực lại khi bạn thanh toán — giá trên trang sản phẩm chỉ là giá tham chiếu.
        </p>
      </div>
    </div>
  );
}
