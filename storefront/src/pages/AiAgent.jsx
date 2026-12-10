// pages/AiAgent.jsx — Gioi thieu AI Agent: nang luc, gioi han, vi du hoi thoai.
// Tat ca mo ta lay tu agent_svc/src (rule engine + RAG top-3 + 12 skills + brief),
// docs/07-ai-design.md va backend/src/public/chat.js. Khong quang cao nang luc chua co.
import { Link } from 'react-router-dom';
import usePageMeta from '../hooks/usePageMeta.js';
import Icon from '../components/ui/Icon.jsx';
import { Reveal, SectionHead, FeatureCard, CtaBand } from '../components/marketing.jsx';

const SKILLS = [
  'CEO', 'Bán hàng', 'Marketing', 'CSKH', 'Vận hành', 'Mua hàng & kho',
  'Tài chính', 'Nhân sự', 'IT', 'Pháp chế', 'QA', 'Product',
];

const CAPS = [
  { icon: 'book', t: 'Trả lời có nguồn', d: 'RAG trích top-3 đoạn tài liệu liên quan và hiển thị nguồn để đối chiếu.' },
  { icon: 'search', t: 'Chuẩn hóa tiếng Việt', d: 'Khớp từ có dấu trước, hỗ trợ gõ không dấu.' },
  { icon: 'chart', t: 'Đọc số liệu tổng hợp', d: 'Skill phòng ban đọc KPI tổng hợp như DSO, win rate, retention, SLA.' },
  { icon: 'shield', t: 'Che số ngoài ngữ cảnh', d: 'Con số không kiểm chứng được bị che kèm cờ [CẦN-DUYỆT].' },
  { icon: 'lock', t: 'Không lộ dữ liệu nhạy cảm', d: 'Không đưa cost hay lương của nhân viên vào ngữ cảnh trả lời.' },
  { icon: 'chat', t: 'Giới hạn lượt', d: 'Chat công khai giới hạn số lượt, key agent giữ ở server.' },
];

const LIMITS = [
  'Không phải hệ multi-agent tự hành: agent không tự tạo đơn, không tự duyệt, không tự chuyển tiền.',
  'Chat công khai không bao giờ trả số tiền công nợ hay dữ liệu cá nhân của khách khác.',
  'Không có quyền truy cập vượt phạm vi phòng ban của người đang hỏi.',
];

const CHAT = [
  { me: true, text: 'Công nợ phải thu hiện tại thế nào?' },
  { me: false, text: 'Tổng công nợ phải thu và DSO đang ở mức đáng chú ý. DSO tính bằng AR_total chia doanh thu 30 ngày trên 30. Con số chi tiết chỉ hiển thị khi anh/chị có quyền xem mảng tài chính.', src: 'Nguồn: finance skill · tổng hợp 30 ngày' },
  { me: true, text: 'Đơn nào cần tôi duyệt hôm nay?' },
  { me: false, text: 'Các yêu cầu đang chờ duyệt được liệt kê theo cấp của anh/chị. Tôi có thể tóm tắt lý do đề xuất, nhưng quyết định duyệt luôn do anh/chị thực hiện trong ERP.', src: 'Nguồn: ceo skill · phê duyệt' },
];

export default function AiAgent() {
  usePageMeta(
    'AI Agent của BizOps AI',
    'AI Agent trong BizOps AI: rule engine, RAG có nguồn, 12 skill theo phòng ban, brief sáng và giới hạn rõ ràng.'
  );

  return (
    <>
      <section className="m-pagehero" aria-labelledby="ai-h">
        <div className="container">
          <p className="crumb"><Link to="/">BizOps AI</Link> / AI Agent</p>
          <span className="m-eyebrow">AI Agent</span>
          <h1 className="m-h1" id="ai-h">Trợ lý AI giúp bạn hiểu số liệu, không thay bạn quyết định</h1>
          <p className="m-lead">
            Agent trong BizOps AI là rule engine kết hợp RAG, 12 skill theo phòng ban và bản brief mỗi sáng.
            Mọi hành động nghiệp vụ vẫn do con người thực hiện trong ERP.
          </p>
          <div className="m-pagehero-cta">
            <Link className="ui-btn btn-primary" to="/demo-fb">Thử chat trong demo <Icon name="arrowRight" size={15} /></Link>
            <Link className="ui-btn btn-ghost" to="/nen-tang">Xem nền tảng</Link>
          </div>
        </div>
      </section>

      <Reveal className="lz-sec">
        <div className="container">
          <SectionHead eyebrow="Năng lực" title="Những gì agent thực sự làm được" desc="Mô tả theo source của agent service, không phải danh sách tính năng mong muốn." />
          <div className="m-grid m-grid-3">
            {CAPS.map((c) => <FeatureCard key={c.t} icon={c.icon} title={c.t} desc={c.d} />)}
          </div>
        </div>
      </Reveal>

      <Reveal className="lz-sec alt">
        <div className="container m-split">
          <div>
            <SectionHead eyebrow="Ví dụ" title="Hội thoại minh họa" desc="Đoạn hội thoại mẫu (không phải log thật) để thấy cách agent trả lời kèm nguồn và giới hạn phạm vi." />
            <div className="m-chat">
              <div className="m-chat-head">
                <span className="m-chat-dot" aria-hidden="true" />
                Trợ lý BizOps AI
                <span>Minh họa</span>
              </div>
              <div className="m-chat-log">
                {CHAT.map((m, i) => (
                  <div key={i}>
                    <div className={'m-bubble ' + (m.me ? 'me' : 'bot')}>{m.text}</div>
                    {m.src ? <span className="m-chat-src"><Icon name="book" size={11} />{m.src}</span> : null}
                  </div>
                ))}
              </div>
              <div className="m-chat-prompts" aria-hidden="true">
                <span>Công nợ?</span><span>Duyệt hôm nay?</span><span>Tồn kho thấp?</span>
              </div>
              <div className="m-chat-foot"><Icon name="info" size={12} /> Hội thoại minh họa · dữ liệu demo, không phải số liệu doanh nghiệp thật</div>
            </div>
          </div>

          <div>
            <SectionHead eyebrow="Phạm vi" title="Giới hạn được nói rõ" />
            <ul className="m-inline-list">
              {LIMITS.map((l) => <li key={l}><Icon name="shield" size={16} />{l}</li>)}
            </ul>
            <div className="m-fcard" style={{ marginTop: 'var(--s-5)' }}>
              <span className="m-fcard-ico m-tone-indigo" aria-hidden="true"><Icon name="users" size={20} /></span>
              <h3>12 skill theo phòng ban</h3>
              <p>Mỗi skill đọc số liệu tổng hợp của một khối nghiệp vụ và bản brief sáng.</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 'var(--s-3)' }}>
                {SKILLS.map((s) => <span className="pill" key={s}>{s}</span>)}
              </div>
            </div>
          </div>
        </div>
      </Reveal>

      <Reveal className="lz-sec">
        <div className="container">
          <SectionHead eyebrow="Cách hoạt động" title="Luồng xử lý một câu hỏi" />
          <div className="m-aiflow">
            {[
              { ico: 'user', b: 'Câu hỏi', s: 'Từ web công khai hoặc nội bộ', cls: '' },
              { ico: 'bot', b: 'Rule engine', s: 'Chuẩn hóa, khớp từ có dấu', cls: '' },
              { ico: 'book', b: 'RAG', s: 'Trích top-3 đoạn + nguồn', cls: '' },
              { ico: 'chart', b: 'Skill', s: 'Số liệu tổng hợp theo khối', cls: '' },
              { ico: 'shield', b: 'Kiểm soát', s: 'Che số lạ, gắn cờ duyệt', cls: 'is-human' },
              { ico: 'check', b: 'Trả lời', s: 'Kèm nguồn, có giới hạn', cls: 'is-result' },
            ].map((n) => (
              <div key={n.b} className={'m-aiflow-node ' + n.cls}>
                <span className="m-aiflow-ico"><Icon name={n.ico} size={16} /></span>
                <b>{n.b}</b>
                <small>{n.s}</small>
              </div>
            ))}
          </div>
        </div>
      </Reveal>

      <div className="container">
        <CtaBand
          title="Xem agent trả lời trong bản demo"
          desc="Nút chat ở góc phải website dùng agent công khai với giới hạn lượt. Dữ liệu trả lời là dữ liệu demo."
          primary={{ label: 'Đọc về nền tảng', to: '/nen-tang' }}
          secondary={{ label: 'Trang hỗ trợ', to: '/ho-tro' }}
        />
      </div>
    </>
  );
}
