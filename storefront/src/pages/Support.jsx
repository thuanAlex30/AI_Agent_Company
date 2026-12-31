import { useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL || '';

const CAFE_FAQS = [
  { q: 'Tôi đặt món như thế nào?', a: 'Mở thực đơn, chọn món và số lượng rồi thêm vào giỏ. Khi thanh toán, bạn chọn giao tận nơi hoặc nhận tại quán và điền thông tin liên hệ.' },
  { q: 'Làm thế nào để dùng mã ưu đãi?', a: 'Chọn mã trên trang Khuyến mãi hoặc nhập mã trực tiếp trong giỏ hàng. Giỏ hàng sẽ kiểm tra điều kiện của mã với các món đã chọn.' },
  { q: 'Tôi xem lại đơn đã đặt ở đâu?', a: 'Mở Tra cứu đơn và nhập mã đơn cùng số điện thoại hoặc email đã dùng khi đặt. Bạn cũng có thể xem lại đơn trong tài khoản nếu đã đăng nhập khi đặt.' },
  { q: 'Tôi có thể đặt teabreak cho văn phòng không?', a: 'Mở trang Teabreak, chọn một gói rồi gửi ngày, giờ, số người và thông tin liên hệ để yêu cầu báo giá.' },
  { q: 'Tôi xem món nào còn hàng ở đâu?', a: 'Trạng thái còn hàng hiển thị trên thực đơn và trang chi tiết. Món tạm hết vẫn có thể xem giá và thành phần.' },
];

export default function Support() {
  const [open, setOpen] = useState(0);
  const mailto = CONTACT_EMAIL ? 'mailto:' + CONTACT_EMAIL : null;
  const title = 'Hỗ trợ đặt món';
  const subtitle = 'Hỏi đáp về đặt món, ưu đãi và tra cứu đơn tại BizOps Café.';

  usePageMeta(title, subtitle);

  return (
    <div className="cf-page cafe-support-page support-page">
      <nav className="crumb" aria-label="Đường dẫn"><Link to="/">BizOps Café</Link> / <span aria-current="page">Hỗ trợ</span></nav>
      <header className="shop-page-head cafe-page-head">
        <h1 className="page-h1">{title}</h1>
        <p>{subtitle}</p>
      </header>

      <div className="faq-list">
        {CAFE_FAQS.map((f, i) => {
          const expanded = open === i;
          return (
            <div className="faq-item" key={i}>
              <h2 className="faq-h">
                <button
                  type="button"
                  className="faq-q"
                  aria-expanded={expanded}
                  aria-controls={'faq-panel-' + i}
                  id={'faq-btn-' + i}
                  onClick={() => setOpen(expanded ? -1 : i)}
                >
                  <span>{f.q}</span>
                  <Icon name={expanded ? 'chevronUp' : 'chevronDown'} size={18} />
                </button>
              </h2>
              <div className="faq-a" id={'faq-panel-' + i} role="region" aria-labelledby={'faq-btn-' + i} hidden={!expanded}>
                {f.a}
              </div>
            </div>
          );
        })}
      </div>

      <section className="support-contact" id="support-contact" aria-labelledby="support-contact-title">
        <h2 className="support-contact-h" id="support-contact-title">Liên hệ hỗ trợ</h2>
        <div className="support-contact-row">
          {mailto && <a className="ui-btn btn-ghost ui-btn-sm" href={mailto}>Gửi email hỗ trợ</a>}
          <Link className="ui-btn btn-ghost" to="/tra-cuu">Tra cứu đơn</Link>
          <Button icon="chat" onClick={() => window.dispatchEvent(new Event('bizops-open-chat'))}>
            Mở chat trợ lý
          </Button>
        </div>
      </section>
    </div>
  );
}
