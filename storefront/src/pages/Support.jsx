import { useState } from 'react';
import { Link } from 'react-router-dom';
import Button from '../components/ui/Button.jsx';
import Icon from '../components/ui/Icon.jsx';
import usePageMeta from '../hooks/usePageMeta.js';

const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL || '';

// FAQ trung thuc: chi neu nhung gi code/contract xac nhan, khong bia chinh sach.
const FAQS = [
  { q: 'BizOps AI gồm những gì?', a: 'ERP nhiều phòng ban (bán hàng, tài chính, mua/kho, nhân sự, CSKH, phê duyệt…) + AI Agent (rule engine + RAG top-3 kèm nguồn + 12 skill + brief sáng). Chi tiết module xem tại trang chủ mục Tính năng.' },
  { q: 'Website này khác gì ứng dụng ERP nội bộ?', a: 'Đây là website giới thiệu sản phẩm (bản demo, không cần đăng nhập). Ứng dụng ERP nội bộ chạy riêng, có đăng nhập + phân quyền theo 12 phòng ban, mỗi vai chỉ thấy đúng phạm vi của mình.' },
  { q: 'Khu Demo F&B là gì?', a: 'Là khu bán hàng mẫu giữ lại từ tên demo cũ (thực đơn, giỏ, thanh toán, tra cứu 2 yếu tố) để thử luồng đơn → kho → nợ → tiền. Dữ liệu minh họa, không phải cửa hàng thật. Mở tại /demo-fb.' },
  { q: 'Tra cứu đơn demo ở đâu?', a: 'Trong khu demo F&B: nhập mã DHW + SĐT/email đã đặt (2 yếu tố), hoặc dùng link 30 ngày ở trang xác nhận. Kênh chat công khai không bao giờ trả số tiền công nợ.' },
  { q: 'Đăng ký demo thế nào?', a: 'Website chưa có form nhận lead public nên không có nút gửi form giả. Gửi email kèm tên công ty, quy mô và module quan tâm — xem mục Liên hệ nhanh bên dưới.' },
  { q: 'AI Agent có phải multi-agent tự hành?', a: 'Không. Agent hiện tại là trợ lý hỗ trợ: rule engine + RAG trích tài liệu kèm nguồn + skill theo dõi theo phòng ban. Số lạ ngoài ngữ cảnh bị che kèm cờ [CẦN-DUYỆT].' },
];

const CAFE_FAQS = [
  { q: 'Tôi đặt món như thế nào?', a: 'Mở thực đơn, chọn món và số lượng rồi thêm vào giỏ. Khi thanh toán, bạn chọn giao tận nơi hoặc nhận tại quán và điền thông tin liên hệ.' },
  { q: 'Làm thế nào để dùng mã ưu đãi?', a: 'Chọn mã trên trang Khuyến mãi hoặc nhập mã trực tiếp trong giỏ hàng. Giỏ hàng sẽ kiểm tra điều kiện của mã với các món đã chọn.' },
  { q: 'Tôi xem lại đơn đã đặt ở đâu?', a: 'Mở Tra cứu đơn và nhập mã đơn cùng số điện thoại hoặc email đã dùng khi đặt. Bạn cũng có thể xem lại đơn trong tài khoản nếu đã đăng nhập khi đặt.' },
  { q: 'Tôi có thể đặt teabreak cho văn phòng không?', a: 'Mở trang Teabreak, chọn một gói rồi gửi ngày, giờ, số người và thông tin liên hệ để yêu cầu báo giá.' },
  { q: 'BizOps Café có phải cửa hàng đang hoạt động?', a: 'BizOps Café là khu mô phỏng luồng đặt món của BizOps AI. Thực đơn, ưu đãi và đơn hàng dùng dữ liệu minh họa.' },
];

export default function Support({cafe = false}) {
  const [open, setOpen] = useState(0);
  const mailto = !cafe && CONTACT_EMAIL
    ? `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Đăng ký demo BizOps AI')}`
    : null;
  const title = cafe ? 'Hỗ trợ đặt món' : 'Hỗ trợ & FAQ';
  const subtitle = cafe ? 'Hỏi đáp về đặt món, ưu đãi và tra cứu đơn tại BizOps Café.' : 'Câu hỏi về BizOps AI, AI Agent và cách sử dụng demo BizOps Café.';

  usePageMeta(title, subtitle);

  return (
    <div className={cafe ? 'cf-page cafe-support-page support-page' : 'page-shell page-shell-narrow support-page'}>
      <nav className="crumb" aria-label="Đường dẫn"><Link to={cafe ? '/demo-fb' : '/'}>{cafe ? 'BizOps Café' : 'BizOps AI'}</Link> / <span aria-current="page">Hỗ trợ</span></nav>
      <header className={cafe ? 'shop-page-head cafe-page-head' : 'support-head'}>
        <h1 className="page-h1">{title}</h1>
        <p>{subtitle}</p>
      </header>

      <div className="faq-list">
        {(cafe ? CAFE_FAQS : FAQS).map((f, i) => {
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
          {mailto && <a className="ui-btn btn-ghost ui-btn-sm" href={mailto}>Gửi email tư vấn</a>}
          {cafe && <Link className="ui-btn btn-ghost" to="/tra-cuu">Tra cứu đơn</Link>}
          <Button icon="chat" onClick={() => window.dispatchEvent(new Event('bizops-open-chat'))}>
            Mở chat trợ lý
          </Button>
        </div>
      </section>
    </div>
  );
}
