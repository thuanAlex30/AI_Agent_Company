// pages/Landing.jsx — Trang chu gioi thieu san pham BizOps AI (ERP + AI Agent).
//
// NOI DUNG CHI NEU NHUNG GI CODE/CONTRACT XAC NHAN:
// - 12 phong ban (docs/contract/manifest.json -> departments12)
// - Module: sales/finance/supply/HR/helpdesk/governance/marketing/IT/QA/product (openapi.yaml + table-ownership)
// - Luong O2C: order -> ton kho (moveStock) -> cong no -> thanh toan (state-machines.md ORDER_FLOW)
// - AI Agent: rule engine + RAG top-3 + 12 skills + brief (agent_svc/src/*, docs/07-ai-design.md)
// - Quan tri: RBAC roles-permissions.json + scope fail-closed + audit append-only + refresh xoay vong + CSRF
// KHONG quang cao tinh nang chua xac minh; KHONG bia khach hang/SLA/gia/tich hop.
import { Link } from 'react-router-dom';
import usePageMeta from '../hooks/usePageMeta.js';
import Icon from '../components/ui/Icon.jsx';
import { Reveal, SectionHead, FeatureCard, Stat, FlowStep, ProblemRow, CtaBand } from '../components/marketing.jsx';
import { WorkflowStrip } from '../components/motion.jsx';
import AiCoreVisual from '../components/AiCoreVisual.jsx';
import Workflow3D from '../components/Workflow3D.jsx';

const CONTACT_EMAIL = import.meta.env.VITE_CONTACT_EMAIL || '';
const ERP_URL = import.meta.env.VITE_ERP_URL || 'http://127.0.0.1:5173';

// 12 khoi nghiep vu theo contract (departments12) + mo ta trich tu contract/module that.
const DEPARTMENTS = [
  { key: 'sales', name: 'Bán hàng & CRM', icon: 'tag', desc: 'Lead → báo giá → hợp đồng → đơn hàng. Đơn qua cổng duyệt khi đạt ngưỡng.' },
  { key: 'finance', name: 'Tài chính & công nợ', icon: 'wallet', desc: 'Công nợ phải thu/phải trả, ghi thanh toán có khóa chống double-credit, đối soát sao kê.' },
  { key: 'supply', name: 'Mua hàng & kho', icon: 'truck', desc: 'PO qua duyệt mới được nhập kho. Xuất kho khóa theo SKU, thiếu hàng trả 409.' },
  { key: 'ops', name: 'Vận hành', icon: 'workflow', desc: 'Tồn kho, vận đơn, điều phối giao nhận trong cùng một luồng.' },
  { key: 'hr', name: 'Nhân sự', icon: 'users', desc: 'Hồ sơ, chấm công gắn JWT, tuyển dụng, đào tạo, bảng lương tạm tính theo ngày present.' },
  { key: 'cskh', name: 'CSKH & Helpdesk', icon: 'chat', desc: 'Ticket open → processing → resolved → closed, SLA theo giờ lịch, đánh giá sau hỗ trợ.' },
  { key: 'marketing', name: 'Marketing', icon: 'target', desc: 'Chiến dịch, chi phí, lead và đơn quy về từng campaign.' },
  { key: 'it', name: 'IT Operations', icon: 'settings', desc: 'Sự cố theo IT_FLOW, mức ưu tiên P1..P3, theo dõi thời gian khắc phục.' },
  { key: 'legal', name: 'Pháp chế & tuân thủ', icon: 'scale', desc: 'Sổ rủi ro và nhật ký audit append-only cho mọi thay đổi.' },
  { key: 'qa', name: 'Quality Assurance', icon: 'shield', desc: 'Kiểm tra chất lượng gắn theo ref_type (đơn, sản phẩm, lô).' },
  { key: 'product', name: 'Product', icon: 'layers', desc: 'Tính năng theo giai đoạn: idea → spec → building → testing → released.' },
  { key: 'ceo', name: 'CEO Command Center', icon: 'chart', desc: 'Tổng hợp toàn doanh nghiệp: KPI, phê duyệt, cảnh báo, gợi ý hành động.' },
];

const SECURITY = [
  { icon: 'shield', t: 'RBAC server-side', d: 'Quyền theo vai đọc từ roles-permissions.json; client không tự nâng quyền.' },
  { icon: 'lock', t: 'Phân quyền theo phòng ban', d: 'Phạm vi dữ liệu chặn ở server, fail-closed: sai phạm vi bị từ chối, không lộ dữ liệu.' },
  { icon: 'key', t: 'Quản lý phiên', d: 'Access token 30 phút + refresh xoay vòng atomic; phát hiện dùng lại thì thu hồi toàn bộ phiên.' },
  { icon: 'file', t: 'Audit append-only', d: 'Audit ghi trong cùng transaction với mutation; bảng audit bị trigger chặn sửa/xóa.' },
  { icon: 'database', t: 'API công khai tách biệt', d: 'Khu public chỉ đọc dữ liệu catalog/đơn của chính khách; không dùng cookie phiên nhân viên.' },
  { icon: 'check', t: 'CSRF double-submit', d: 'Mọi mutation nội bộ cần CSRF token; khu public không dùng cookie session.' },
];

const INDUSTRIES = [
  { icon: 'service', t: 'F&B' },
  { icon: 'tag', t: 'Bán lẻ' },
  { icon: 'truck', t: 'Phân phối' },
  { icon: 'building', t: 'Sản xuất' },
  { icon: 'users', t: 'Dịch vụ chuyên môn' },
];

const FAQS = [
  { q: 'BizOps AI là gì?', a: 'BizOps AI là nền tảng ERP + AI Agent cho doanh nghiệp vừa và nhỏ: quản lý bán hàng, tài chính, kho, nhân sự, CSKH, phê duyệt trên một database, kèm trợ lý chat chạy bằng rule engine + RAG. Trang này là website giới thiệu sản phẩm, khác với ứng dụng ERP nội bộ.' },
  { q: 'Ai nên dùng BizOps AI?', a: 'Chủ doanh nghiệp và quản lý cần một hệ thống quản trị chung thay cho file rời rạc. ERP nội bộ phân quyền theo 12 phòng ban (sales, finance, supply, HR, CSKH…) nên mỗi vai chỉ thấy đúng phạm vi của mình.' },
  { q: 'AI Agent làm được gì?', a: 'Agent hiện tại là rule engine + RAG (trích top-3 đoạn tài liệu kèm nguồn) + 12 skill theo dõi theo phòng ban + bản brief mỗi sáng. Nó hỗ trợ tra cứu và CSKH, không phải hệ multi-agent tự hành.' },
  { q: 'Dữ liệu trên trang này có thật không?', a: 'Đây là bản demo: số liệu, sản phẩm mẫu và đoạn chat minh họa chỉ phục vụ demo. Khu demo bán hàng F&B được tách riêng tại /demo-fb và gắn nhãn dữ liệu minh họa.' },
  { q: 'Xem demo bằng cách nào?', a: 'Mở khu demo F&B tại /demo-fb để thấy luồng đặt món → tồn kho → công nợ → tra cứu. Ứng dụng ERP nội bộ chạy riêng (mặc định http://127.0.0.1:5173) và cần tài khoản demo do quản trị viên cấp.' },
  { q: 'Đăng ký demo thế nào?', a: 'Hiện website chưa có form nhận lead public. Để đăng ký demo, gửi email cho chúng tôi (xem mục Liên hệ) kèm tên công ty, quy mô và module quan tâm.' },
];

export default function Landing() {
  usePageMeta(
    'BizOps AI — ERP và AI Agent cho doanh nghiệp vừa và nhỏ',
    'BizOps AI — ERP và AI Agent hỗ trợ doanh nghiệp quản lý bán hàng, tài chính, kho, nhân sự, CSKH và phê duyệt trên một nền tảng. Xem luồng mẫu và demo F&B.'
  );
  const mailto = CONTACT_EMAIL
    ? `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Đăng ký demo BizOps AI')}`
    : null;

  return (
    <>
      {/* ================= HERO =================
          Nền tối sâu (Deep Midnight) + aurora + mockup sản phẩm "phát sáng".
          Thứ tự vào: eyebrow -> headline -> lead -> CTA -> proof -> visual
          (class hero-seq/hero-visual, đều tôn trọng prefers-reduced-motion). */}
      <section className="lz-hero" aria-labelledby="lz-hero-h">
        {/* Lớp aurora: 3 quầng sáng trôi chậm, thuần trang trí -> aria-hidden */}
        <div className="hero-aurora" aria-hidden="true"><span /><span /><span /></div>

        <div className="container lz-hero-inner">
          <div className="lz-hero-copy hero-seq">
            <span className="m-eyebrow">Enterprise Operations Platform</span>
            <h1 id="lz-hero-h" className="lz-hero-h">
              Điều hành doanh nghiệp.<br /><em className="sf-sheen">Không phải chạy theo giấy tờ.</em>
            </h1>
            <p className="lz-hero-lead">
              BizOps AI kết nối toàn bộ hoạt động doanh nghiệp trên một nền tảng duy nhất —
              từ bán hàng, tài chính, nhân sự đến vận hành thông minh bằng AI Agents.
            </p>
            <div className="lz-hero-cta">
              <Link className="ui-btn btn-primary ui-btn-lg" to="/nen-tang">
                Khám phá nền tảng <Icon name="arrowRight" size={16} className="is-arrow" />
              </Link>
              <a className="ui-btn btn-ghost ui-btn-lg" href="#demo">Đăng ký trải nghiệm</a>
            </div>

            {/* Chi muc chuong: dieu huong kieu bien tap (so thu tu + nhan ngan)
                thay cho mot dai nut nua. Moi muc tro toi section that trong trang. */}
            <nav className="lz-hero-index" aria-label="Mục lục nội dung trang">
              {[
                { n: '01', label: 'Vì sao', href: '#van-de' },
                { n: '02', label: 'Module nghiệp vụ', href: '#module' },
                { n: '03', label: 'Quy trình', href: '#quy-trinh' },
                { n: '04', label: 'AI Agent', href: '#ai-agent' },
                { n: '05', label: 'Bảo mật', href: '#bao-mat' },
                { n: '06', label: 'Demo', href: '#demo' },
              ].map((s) => (
                <a key={s.n} href={s.href}>
                  <span>{s.n}</span>{s.label}
                </a>
              ))}
            </nav>
            <div className="lz-hero-proof">
              <span><Icon name="check" size={14} /> Một database cho mọi phòng ban</span>
              <span><Icon name="check" size={14} /> Phân quyền theo vai, chặn ở server</span>
              <span><Icon name="check" size={14} /> Không cần đăng nhập để xem demo</span>
            </div>

            {/* Luồng nghiệp vụ thật (ORDER_FLOW) — không phải hình trang trí */}
            <WorkflowStrip
              label="Luồng nghiệp vụ mẫu: đơn hàng đến thanh toán"
              steps={[
                { label: 'Đơn hàng', hint: 'pending' },
                { label: 'Trừ kho', hint: 'cùng transaction' },
                { label: 'Công nợ', hint: 'phải thu' },
                { label: 'Thanh toán', hint: 'ghi nhận' },
              ]}
            />
          </div>

          {/* Product showcase — 3D AI Core làm nền, dashboard nổi phía trước.
              Dữ liệu minh họa; canvas 3D là trang trí (đã có mô tả cho SR). */}
          <div className="hero-visual hero-stage">
            <AiCoreVisual className="hero-core" label="Mô hình 3D: lõi AI BizOps kết nối 12 khối nghiệp vụ" />
            <div className="m-dash hero-dash" role="img" aria-label="Minh họa dashboard ERP BizOps AI: KPI, biểu đồ doanh thu, danh sách đơn và hoạt động AI Agent. Dữ liệu minh họa.">
              {/* Lớp quét sáng: gợi "AI đang đọc dữ liệu" */}
              <div className="m-dash-scan" aria-hidden="true" />
              <div className="m-dash-top">
                <div className="m-dash-dots" aria-hidden="true"><span /><span /><span /></div>
                <span className="m-dash-title">BizOps AI · Tổng quan điều hành</span>
                <span className="m-dash-tag">Minh họa</span>
              </div>
            <div className="m-dash-body" aria-hidden="true">
              <div className="m-dash-kpis">
                <div className="m-kpi">
                  <span className="m-kpi-label">Doanh thu</span>
                  <span className="m-kpi-value">1,24 tỷ</span>
                  <span className="m-kpi-delta up"><Icon name="chart" size={10} /> 12,4%</span>
                </div>
                <div className="m-kpi">
                  <span className="m-kpi-label">Đơn hàng</span>
                  <span className="m-kpi-value">318</span>
                  <span className="m-kpi-delta up"><Icon name="chart" size={10} /> 6,1%</span>
                </div>
                <div className="m-kpi">
                  <span className="m-kpi-label">Chờ duyệt</span>
                  <span className="m-kpi-value">7</span>
                  <span className="m-kpi-delta flat">Cần xử lý</span>
                </div>
              </div>

              <div className="m-dash-split">
                <div className="m-panel">
                  <div className="m-panel-h"><span>Doanh thu theo tuần</span><span>30 ngày</span></div>
                  <div className="m-chart">
                    {[42, 58, 46, 70, 62, 84, 76, 92].map((h, i) => (
                      <i key={i} style={{ height: h + '%' }} />
                    ))}
                  </div>
                  <div className="m-chart-x">
                    {['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'].map((d) => <span key={d}>{d}</span>)}
                  </div>
                </div>

                <div className="m-panel">
                  <div className="m-panel-h"><span>Hoạt động</span><span>Live</span></div>
                  <div className="m-list">
                    <div className="m-list-row"><span className="m-list-dot ok" /><span className="m-list-name">Đơn DH-0421 đã duyệt</span><span className="m-list-meta">2p</span></div>
                    <div className="m-list-row"><span className="m-list-dot warn" /><span className="m-list-name">PO-118 chờ duyệt</span><span className="m-list-meta">9p</span></div>
                    <div className="m-list-row"><span className="m-list-dot" /><span className="m-list-name">Nhập kho SKU-07</span><span className="m-list-meta">14p</span></div>
                    <div className="m-list-row"><span className="m-list-dot err" /><span className="m-list-name">Ticket #2381 SLA</span><span className="m-list-meta">21p</span></div>
                  </div>
                </div>
              </div>

              <div className="m-agent">
                <span className="m-agent-ico"><Icon name="bot" size={14} /></span>
                <div className="m-agent-b">
                  <div className="m-agent-t">AI Agent · Brief sáng</div>
                  <div className="m-agent-d">Công nợ quá hạn tăng 3 khoản · 2 PO chờ duyệt · tồn kho 4 SKU dưới định mức.</div>
                </div>
                <span className="m-agent-pill">Cần duyệt</span>
              </div>
            </div>
          </div>
          </div>
        </div>
      </section>

      {/* ================= TRUST ================= */}
      <section className="lz-sec" aria-label="Giá trị cốt lõi">
        <div className="container">
          <div className="m-trust">
            <div className="m-trust-item"><span><Icon name="layers" size={18} /></span><div><strong>Unified Operations</strong><p>Bán hàng, kho, tiền, nhân sự trên một database.</p></div></div>
            <div className="m-trust-item"><span><Icon name="bolt" size={18} /></span><div><strong>Intelligent Automation</strong><p>AI Agent đọc số liệu tổng hợp, đề xuất, không tự quyết.</p></div></div>
            <div className="m-trust-item"><span><Icon name="chart" size={18} /></span><div><strong>Real-time Visibility</strong><p>KPI và cảnh báo theo phòng ban, cập nhật khi dữ liệu đổi.</p></div></div>
            <div className="m-trust-item"><span><Icon name="shield" size={18} /></span><div><strong>Secure Business Access</strong><p>RBAC, phạm vi phòng ban, audit append-only.</p></div></div>
          </div>
        </div>
      </section>

      {/* ================= VAN DE ================= */}
      <Reveal className="lz-sec alt" id="van-de">
        <div className="container">
          <SectionHead
            eyebrow="Vì sao"
            title="Công việc vận hành đang bị chia cắt"
            desc="Khi mỗi phòng ban giữ một file riêng, con số không khớp nhau và quyết định bị chậm. BizOps AI đặt toàn bộ luồng nghiệp vụ lên một nguồn dữ liệu duy nhất."
          />
          <div className="m-problems">
            <ProblemRow
              problem="Đơn hàng, tồn kho và công nợ nằm ở ba nơi khác nhau — dễ sinh đơn mồ côi, bán vượt tồn."
              solution="Đơn, trừ kho, công nợ và vận đơn ghi trong cùng một transaction. Hết hàng thì đơn không được tạo."
            />
            <ProblemRow
              problem="Duyệt chi tiêu qua tin nhắn, không rõ cấp nào có thẩm quyền."
              solution="Ma trận duyệt theo ngưỡng tiền, người đề xuất không tự duyệt, client không ép cấp được."
            />
            <ProblemRow
              problem="Mỗi vai thấy quá nhiều (hoặc quá ít) dữ liệu, khó truy vết ai đã làm gì."
              solution="Phạm vi theo phòng ban, chặn sai phạm ở server (fail-closed); mọi quyết định ghi audit append-only."
            />
          </div>
        </div>
      </Reveal>

      {/* ================= MODULE / PHÒNG BAN =================
          MOT section duy nhất cho 12 khối nghiệp vụ. Bố cục biên tập: danh sách
          có số thứ tự + mô tả, KHÔNG phải lưới thẻ (giữ đúng tinh thần V22:
          mỗi section một cá tính, không nhân bản cùng một template thẻ).
          id="module" giữ nguyên vì menu header/footer trỏ tới /#module. */}
      <Reveal className="lz-sec" id="module">
        <div className="container">
          <SectionHead
            eyebrow="Module nghiệp vụ"
            title="Mười hai khối nghiệp vụ, một nguồn dữ liệu"
            desc="Mỗi phòng ban có phạm vi dữ liệu riêng và cùng chạy trên một database PostgreSQL. Đây là danh mục, không phải tính năng: mở nền tảng để xem chi tiết từng khối."
            actions={<Link className="ui-btn btn-ghost ui-btn-sm" to="/nen-tang">Xem nền tảng <Icon name="arrowRight" size={14} /></Link>}
          />
          <ol className="dept-list">
            {DEPARTMENTS.map((d, i) => (
              <li key={d.key}>
                <span className="dept-n">{String(i + 1).padStart(2, '0')}</span>
                <span className="dept-name">{d.name}</span>
                <span className="dept-desc">{d.desc}</span>
              </li>
            ))}
          </ol>
        </div>
      </Reveal>

      {/* ================= QUY TRINH ================= */}
      <Reveal className="lz-sec alt" id="quy-trinh">
        <div className="container">
          <SectionHead
            eyebrow="Quy trình nghiệp vụ"
            title="Luồng mẫu: đơn → kho → nợ → tiền"
            desc="Trạng thái đi theo ORDER_FLOW đã định nghĩa, không nhảy bước. Chuyển trạng thái sai quy tắc trả 400 và hệ thống không cập nhật lệch."
          />
          <ol className="m-flow">
            <FlowStep n="1" icon="receipt" title="Tạo đơn" desc="Đơn ở trạng thái pending; từ 50 triệu lên pending_approval. Giá do server tính, combo tách thành phần." />
            <FlowStep n="2" icon="truck" title="Trừ kho" desc="Trừ tồn trong cùng transaction, khóa dòng theo SKU. Thiếu hàng → 409, toàn bộ đơn rollback." />
            <FlowStep n="3" icon="wallet" title="Công nợ & giao" desc="Sinh công nợ phải thu và vận đơn; trạng thái theo ORDER_FLOW." />
            <FlowStep n="4" icon="check" title="Thanh toán" desc="Trả trước một phần hay toàn bộ đều ghi nhận đúng; chuyển khoản VietQR đối chiếu tự động." />
          </ol>

          {/* WORKFLOW 3D TƯƠNG TÁC — trực quan hoá vòng đời một yêu cầu.
              Điều khiển bằng button thật (bàn phím + screen reader dùng được),
              scene Three.js chỉ phản ánh giai đoạn đang chọn. */}
          <div className="m-tour3d" style={{ marginTop: 'var(--s-6)' }}>
            <div className="m-tour3d-head">
              <span className="m-eyebrow">Tương tác 3D</span>
              <h3 className="m-h3">Một yêu cầu đi qua hệ thống như thế nào</h3>
              <p>Chạm vào từng giai đoạn để xem dữ liệu được xử lý ở đâu và ai kiểm soát bước đó.</p>
            </div>
            <Workflow3D />
          </div>

          <div className="m-wf" style={{ marginTop: 'var(--s-5)' }}>
            <div className="m-wf-card">
              <div className="m-wf-h"><span><Icon name="tag" size={16} /></span><strong>Bán hàng → Thu tiền</strong></div>
              <div className="m-chain">
                {['Lead', 'Báo giá', 'Đơn hàng', 'Hóa đơn', 'Thanh toán'].map((n, i, arr) => (
                  <div key={n}>
                    <div className="m-chain-node">{n}</div>
                    {i < arr.length - 1 ? <div className="m-chain-link" aria-hidden="true" /> : null}
                  </div>
                ))}
              </div>
            </div>
            <div className="m-wf-card">
              <div className="m-wf-h"><span><Icon name="truck" size={16} /></span><strong>Mua hàng → Nhập kho</strong></div>
              <div className="m-chain">
                {['Đề nghị mua', 'Duyệt', 'Purchase Order', 'Nhập kho'].map((n, i, arr) => (
                  <div key={n}>
                    <div className="m-chain-node">{n}</div>
                    {i < arr.length - 1 ? <div className="m-chain-link" aria-hidden="true" /> : null}
                  </div>
                ))}
              </div>
            </div>
            <div className="m-wf-card">
              <div className="m-wf-h"><span><Icon name="chat" size={16} /></span><strong>Khách hỏi → Xử lý</strong></div>
              <div className="m-chain">
                {['Yêu cầu khách', 'AI hỗ trợ', 'Ticket', 'Xử lý xong'].map((n, i, arr) => (
                  <div key={n}>
                    <div className="m-chain-node">{n}</div>
                    {i < arr.length - 1 ? <div className="m-chain-link" aria-hidden="true" /> : null}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Reveal>

      {/* ================= AI AGENT ================= */}
      <Reveal className="lz-sec tint" id="ai-agent">
        <div className="container">
          <SectionHead
            eyebrow="AI Agent"
            title="Trợ lý AI có kiểm soát, không tự hành"
            desc="Agent hiện tại là rule engine + RAG trích đoạn tài liệu kèm nguồn + 12 skill theo phòng ban + brief mỗi sáng. Con người vẫn là người quyết định."
            actions={<Link className="ui-btn btn-ghost ui-btn-sm" to="/ai-agent">Chi tiết AI Agent <Icon name="arrowRight" size={14} /></Link>}
          />
          <div className="m-grid m-grid-3">
            <FeatureCard icon="bot" title="AI Business Assistant" desc="Trợ lý chat trả lời câu hỏi về sản phẩm và vận hành; chat public giới hạn lượt, xác thực qua backend." points={['Key giữ ở server', 'Giới hạn lượt theo khách']} />
            <FeatureCard icon="users" title="Department Agents" desc="Mỗi phòng ban có skill đọc số liệu tổng hợp của khối mình và bản brief sáng." points={['12 skill theo 12 khối', 'Không đưa cost/lương vào ngữ cảnh']} tone="indigo" />
            <FeatureCard icon="workflow" title="Workflow Automation" desc="Luồng nghiệp vụ chạy theo state machine đã định nghĩa; sai quy tắc bị chặn ở server." points={['ORDER_FLOW, IT_FLOW', 'Không nhảy bước']} />
            <FeatureCard icon="book" title="Knowledge Retrieval" desc="RAG trích top-3 đoạn tài liệu liên quan, kèm nguồn để người đọc đối chiếu." points={['Chuẩn hóa tiếng Việt', 'Khớp từ có dấu trước']} tone="ok" />
            <FeatureCard icon="chart" title="Business Intelligence" desc="KPI tổng hợp theo khối, phục vụ câu hỏi điều hành hằng ngày." points={['DSO, win rate, retention', 'SLA theo giờ lịch']} />
            <FeatureCard icon="shield" title="Human Approval" desc="Số liệu ngoài ngữ cảnh bị che và gắn cờ cần duyệt; agent không tự thực thi nghiệp vụ." points={['Cờ [CẦN-DUYỆT]', 'Con người phê duyệt']} tone="warn" />
          </div>

          <div className="m-aiflow" aria-label="Luồng xử lý của AI Agent">
            {[
              { ico: 'user', b: 'Yêu cầu người dùng', s: 'Câu hỏi từ web hoặc nội bộ', cls: '' },
              { ico: 'bot', b: 'AI Agent', s: 'Rule engine + RAG', cls: '' },
              { ico: 'search', b: 'Phân tích ngữ cảnh', s: 'Skill phòng ban, tài liệu top-3', cls: '' },
              { ico: 'workflow', b: 'Thực thi luồng', s: 'Workflow đã định nghĩa', cls: '' },
              { ico: 'shield', b: 'Con người duyệt', s: 'Bắt buộc khi cần quyết định', cls: 'is-human' },
              { ico: 'check', b: 'Kết quả', s: 'Trả lời kèm nguồn', cls: 'is-result' },
            ].map((n) => (
              <div key={n.b} className={'m-aiflow-node ' + n.cls}>
                <span className="m-aiflow-ico"><Icon name={n.ico} size={16} /></span>
                <b>{n.b}</b>
                <small>{n.s}</small>
              </div>
            ))}
          </div>
          <p className="lz-note">Đây là mô tả luồng thiết kế của agent hiện tại. Agent không tự thực hiện nghiệp vụ thay con người.</p>
        </div>
      </Reveal>

      {/* ================= BAO MAT ================= */}
      <Reveal className="lz-sec" id="bao-mat">
        <div className="container">
          <SectionHead
            eyebrow="Quản trị & bảo mật"
            title="Kiểm soát ở server, không tin client"
            desc="Những năng lực dưới đây đã có trong source code, không phải cam kết chứng nhận."
          />
          <div className="m-sec-grid">
            {SECURITY.map((s) => (
              <div className="m-sec-item" key={s.t}>
                <span aria-hidden="true"><Icon name={s.icon} size={17} /></span>
                <div><strong>{s.t}</strong><p>{s.d}</p></div>
              </div>
            ))}
          </div>
        </div>
      </Reveal>

      {/* ================= NGANH NGHE + TRIEN KHAI ================= */}
      <Reveal className="lz-sec alt" id="nganh-nghe">
        <div className="container">
          <SectionHead
            eyebrow="Giải pháp"
            title="Phù hợp nhiều mô hình vận hành"
            desc="Bộ module nghiệp vụ dùng chung, cấu hình theo quy trình từng ngành. Không tuyên bố tính năng chuyên ngành khi chưa có."
          />
          <div className="m-ind">
            {INDUSTRIES.map((i) => (
              <div className="m-ind-item" key={i.t}>
                <span aria-hidden="true"><Icon name={i.icon} size={18} /></span>{i.t}
              </div>
            ))}
          </div>

          <div id="trien-khai" className="scroll-mt" style={{ marginTop: 'var(--s-7)' }}>
            <SectionHead
              eyebrow="Triển khai"
              title="Một API công khai, dữ liệu tập trung"
              desc="Storefront và ERP nội bộ dùng chung backend Express + PostgreSQL. Khu public chỉ tiếp cận endpoint /api/public/*, không dùng phiên nhân viên."
            />
            <div className="m-stats">
              <Stat value="1" label="Database PostgreSQL" hint="Mọi phòng ban dùng chung nguồn dữ liệu" />
              <Stat value="/api/public/*" label="API công khai" hint="Tách biệt với API nội bộ" />
              <Stat value="12" label="Phòng ban" hint="Phạm vi dữ liệu theo vai" />
              <Stat value="VNĐ" label="Đơn vị tiền tệ" hint="BIGINT đồng, không thập phân" />
            </div>
          </div>
        </div>
      </Reveal>

      {/* ================= DEMO CTA ================= */}
      <Reveal className="lz-sec" id="demo">
        <div className="container">
          <SectionHead
            eyebrow="Trải nghiệm"
            title="Xem sản phẩm đang chạy"
            desc="Khu demo F&B dùng dữ liệu minh họa nhưng đi qua đúng luồng nghiệp vụ: đặt món → tồn kho → công nợ → tra cứu."
          />
          <div className="m-grid m-grid-3">
            <FeatureCard
              icon="service"
              title="Demo F&B"
              desc="Thực đơn, giỏ hàng, thanh toán và tra cứu đơn hai yếu tố. Dữ liệu minh họa."
              to="/demo-fb"
            />
            <FeatureCard
              icon="layers"
              title="Nền tảng tổng quan"
              desc="Kiến trúc, module, quy trình và các nguyên tắc kỹ thuật của BizOps AI."
              to="/nen-tang"
            />
            <FeatureCard
              icon="mail"
              title="Đăng ký tư vấn"
              desc={mailto ? 'Gửi email kèm tên công ty, quy mô và module quan tâm để được cấp tài khoản demo ERP.' : 'Chưa cấu hình email liên hệ trên bản triển khai này.'}
              href={mailto || '#demo'}
            />
          </div>
          <div style={{ marginTop: 'var(--s-5)' }}>
            {mailto
              ? <a className="ui-btn btn-primary ui-btn-lg" href={mailto}>Gửi email đăng ký tư vấn <Icon name="arrowRight" size={16} /></a>
              : <p className="lz-note">Chưa cấu hình email liên hệ (<code>VITE_CONTACT_EMAIL</code>) nên chưa có nút gửi thư. Chủ repo bổ sung để bật.</p>}
            <a className="ui-btn btn-ghost ui-btn-lg" href={ERP_URL} target="_blank" rel="noreferrer" style={{ marginLeft: 'var(--s-2)' }}>
              Mở ERP nội bộ <Icon name="external" size={15} />
            </a>
          </div>
        </div>
      </Reveal>

      {/* ================= FAQ ================= */}
      <Reveal className="lz-sec alt" id="faq">
        <div className="container">
          <SectionHead
            eyebrow="Hỏi đáp"
            title="Câu hỏi thường gặp"
            actions={<Link className="ui-btn btn-ghost ui-btn-sm" to="/ho-tro">Trang hỗ trợ <Icon name="arrowRight" size={14} /></Link>}
          />
          <div className="faq-list">
            {FAQS.map((f, i) => (
              <details className="faq-item" key={i} open={i === 0}>
                <summary className="faq-q">{f.q}</summary>
                <div className="faq-a">{f.a}</div>
              </details>
            ))}
          </div>
        </div>
      </Reveal>

      <div className="container">
        <CtaBand
          title="Sẵn sàng xem BizOps AI với dữ liệu của bạn?"
          desc="Đăng ký tư vấn để được cấp tài khoản demo ERP, hoặc thử ngay khu demo F&B công khai."
          primary={{ label: 'Khám phá nền tảng', to: '/nen-tang' }}
          secondary={{ label: 'Mở demo F&B', to: '/demo-fb' }}
        />
      </div>
    </>
  );
}
