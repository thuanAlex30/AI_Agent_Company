// pages/NenTang.jsx — Tong quan nen tang: kien truc, module, quy trinh, ky thuat.
// Moi tuyen bo deu lay tu contract/source (docs/contract, backend/src, frontend/src).
import { Link } from 'react-router-dom';
import usePageMeta from '../hooks/usePageMeta.js';
import Icon from '../components/ui/Icon.jsx';
import { Reveal, SectionHead, FeatureCard, Stat, FlowStep, CtaBand } from '../components/marketing.jsx';

const ANCHORS = [
  { id: 'kien-truc', label: 'Kiến trúc' },
  { id: 'module', label: 'Module' },
  { id: 'quy-trinh', label: 'Quy trình' },
  { id: 'ky-thuat', label: 'Kỹ thuật' },
  { id: 'bao-mat', label: 'Bảo mật' },
];

export default function NenTang() {
  usePageMeta(
    'Nền tảng BizOps AI',
    'Kiến trúc, module nghiệp vụ, quy trình và nguyên tắc kỹ thuật của nền tảng vận hành BizOps AI.'
  );

  return (
    <>
      <section className="m-pagehero" aria-labelledby="nen-tang-h">
        <div className="container">
          <p className="crumb"><Link to="/">BizOps AI</Link> / Nền tảng</p>
          <span className="m-eyebrow">Platform overview</span>
          <h1 className="m-h1" id="nen-tang-h">Một nền tảng cho toàn bộ vận hành doanh nghiệp</h1>
          <p className="m-lead">
            BizOps AI gom nhiều khối nghiệp vụ rời rạc về một hệ thống: dữ liệu chung, quyền hạn theo vai,
            quy trình có trạng thái rõ ràng và một lớp AI hỗ trợ tra cứu.
          </p>
          <div className="m-pagehero-cta">
            <Link className="ui-btn btn-primary" to="/demo-fb">Thử demo F&B <Icon name="arrowRight" size={15} /></Link>
            <Link className="ui-btn btn-ghost" to="/ai-agent">Xem AI Agent</Link>
          </div>
        </div>
      </section>

      <nav className="m-anchors" aria-label="Mục lục nền tảng">
        <div className="container" style={{ display: 'flex', gap: 'var(--s-1)', overflowX: 'auto' }}>
          {ANCHORS.map((a) => <a key={a.id} href={'#' + a.id}>{a.label}</a>)}
        </div>
      </nav>

      <Reveal className="lz-sec" id="kien-truc">
        <div className="container">
          <SectionHead
            eyebrow="Kiến trúc"
            title="Web công khai và ERP nội bộ, cùng một backend"
            desc="Hai giao diện độc lập dùng chung API Express và PostgreSQL. Khu public không có quyền của nhân viên."
          />
          <div className="m-grid m-grid-3">
            <FeatureCard icon="grid" title="Public Storefront" desc="Website giới thiệu sản phẩm và khu demo F&B, chạy cổng 5174. Khách không cần đăng nhập." points={['Chỉ gọi /api/public/*', 'Không dùng cookie phiên nhân viên']} />
            <FeatureCard icon="building" title="Internal ERP" desc="Ứng dụng nội bộ 11+ tab theo quyền, chạy cổng 5173. Mỗi vai thấy đúng phòng ban của mình." points={['Đăng nhập + CSRF', 'Phạm vi theo 12 phòng ban']} tone="indigo" />
            <FeatureCard icon="database" title="Backend + PostgreSQL" desc="Express API trên một database duy nhất. Tiền là BIGINT đồng, thời gian lưu UTC và hiển thị theo giờ Việt Nam." points={['Không database tách rời', 'Không thập phân cho tiền']} tone="ok" />
          </div>
        </div>
      </Reveal>

      <Reveal className="lz-sec alt" id="module">
        <div className="container">
          <SectionHead
            eyebrow="Module"
            title="Các khối nghiệp vụ đã triển khai"
            desc="Danh sách theo module backend thực tế (openapi.yaml + table-ownership), không phải danh mục dự kiến."
          />
          <div className="m-grid m-grid-3">
            <FeatureCard icon="tag" title="Bán hàng (O2C)" desc="Lead, báo giá, hợp đồng, đơn hàng; chống trùng đơn bằng Idempotency-Key." />
            <FeatureCard icon="wallet" title="Tài chính & công nợ" desc="Phải thu/phải trả, ghi thanh toán từng lần có khóa chống double-credit, import sao kê + đối soát." />
            <FeatureCard icon="truck" title="Mua hàng & kho" desc="PO qua duyệt, nhập/xuất kho khóa theo SKU, không tạo đơn mồ côi." />
            <FeatureCard icon="users" title="Nhân sự" desc="Hồ sơ, chấm công gắn JWT, tuyển dụng, đào tạo, lương tạm tính (chỉ vai được phép)." />
            <FeatureCard icon="chat" title="CSKH & Helpdesk" desc="Ticket theo quy trình, SLA theo giờ lịch, chat web qua AI Agent, đánh giá sau hỗ trợ." />
            <FeatureCard icon="shield" title="Phê duyệt & kiểm soát" desc="Ma trận duyệt theo ngưỡng tiền, không tự duyệt, audit append-only cùng transaction." />
            <FeatureCard icon="target" title="Marketing" desc="Chiến dịch, chi phí, lead và đơn quy về từng campaign." />
            <FeatureCard icon="settings" title="IT Operations" desc="Sự cố theo IT_FLOW, mức ưu tiên, thời gian khắc phục." />
            <FeatureCard icon="scale" title="Pháp chế & QA & Product" desc="Sổ rủi ro, nhật ký audit, kiểm lỗi theo ref_type, tính năng theo giai đoạn." />
          </div>
        </div>
      </Reveal>

      <Reveal className="lz-sec" id="quy-trinh">
        <div className="container">
          <SectionHead
            eyebrow="Quy trình"
            title="Luồng nghiệp vụ có trạng thái rõ ràng"
            desc="Các state machine được định nghĩa trong docs/contract/state-machines.md và thực thi ở server."
          />
          <ol className="m-flow">
            <FlowStep n="1" icon="receipt" title="Tiếp nhận" desc="Đơn/yêu cầu được tạo ở trạng thái đầu tiên, chưa có quyền thực thi." />
            <FlowStep n="2" icon="shield" title="Duyệt" desc="Cấp duyệt tính theo ma trận ngưỡng tiền; người đề xuất không tự duyệt." />
            <FlowStep n="3" icon="truck" title="Thực thi" desc="Trừ kho, giao nhận, ghi công nợ trong cùng transaction nghiệp vụ." />
            <FlowStep n="4" icon="wallet" title="Đối soát" desc="Thanh toán, sao kê, nhắc nợ và audit ghi lại toàn bộ thay đổi." />
          </ol>
        </div>
      </Reveal>

      <Reveal className="lz-sec alt" id="ky-thuat">
        <div className="container">
          <SectionHead
            eyebrow="Kỹ thuật"
            title="Nguyên tắc đã kiểm chứng trong source"
          />
          <div className="m-stats">
            <Stat value="PostgreSQL" label="Cơ sở dữ liệu" hint="Duy nhất, không file DB tách rời" />
            <Stat value="BIGINT" label="Kiểu tiền" hint="Đồng, làm tròn đồng, cấm thập phân" />
            <Stat value="UTC" label="Lưu thời gian" hint="Hiển thị/cron/SLA theo giờ Việt Nam" />
            <Stat value="VNĐ" label="Hiển thị" hint="Intl.NumberFormat vi-VN" />
          </div>
          <ul className="m-inline-list" style={{ marginTop: 'var(--s-5)' }}>
            <li><Icon name="check" size={16} /> Money là BIGINT đồng ở mọi tầng; không dùng số thực cho tiền.</li>
            <li><Icon name="check" size={16} /> Upsert `ON CONFLICT DO NOTHING`; không dùng `INSERT OR IGNORE`.</li>
            <li><Icon name="check" size={16} /> Timezone Asia/Ho_Chi_Minh cho logic hiển thị, cron, SLA.</li>
            <li><Icon name="check" size={16} /> API công khai tách biệt và không đụng tới phiên nhân viên nội bộ.</li>
          </ul>
        </div>
      </Reveal>

      <Reveal className="lz-sec" id="bao-mat">
        <div className="container">
          <SectionHead
            eyebrow="Bảo mật"
            title="Quyền hạn kiểm soát ở server"
            desc="Mô tả năng lực hiện có trong source code, không phải chứng nhận tuân thủ."
          />
          <div className="m-sec-grid">
            <div className="m-sec-item"><span aria-hidden="true"><Icon name="shield" size={17} /></span><div><strong>RBAC</strong><p>Vai và quyền đọc từ cấu hình, kiểm tra ở server cho mọi request.</p></div></div>
            <div className="m-sec-item"><span aria-hidden="true"><Icon name="lock" size={17} /></span><div><strong>Phạm vi phòng ban</strong><p>Fail-closed: ngoài phạm vi bị từ chối, không trả dữ liệu một phần.</p></div></div>
            <div className="m-sec-item"><span aria-hidden="true"><Icon name="key" size={17} /></span><div><strong>Phiên</strong><p>Access ngắn hạn + refresh xoay vòng atomic; dùng lại token thì thu hồi toàn bộ.</p></div></div>
            <div className="m-sec-item"><span aria-hidden="true"><Icon name="file" size={17} /></span><div><strong>Audit</strong><p>Append-only, ghi cùng transaction với mutation, trigger chặn sửa/xóa.</p></div></div>
          </div>
        </div>
      </Reveal>

      <div className="container">
        <CtaBand
          title="Xem nền tảng trong hành động"
          desc="Khu demo F&B công khai đi qua đúng luồng đặt món, tồn kho, công nợ và tra cứu."
          primary={{ label: 'Khám phá AI Agent', to: '/ai-agent' }}
          secondary={{ label: 'Mở demo F&B', to: '/demo-fb' }}
        />
      </div>
    </>
  );
}
