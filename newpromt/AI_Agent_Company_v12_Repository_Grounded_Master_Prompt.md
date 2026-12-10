# MASTER PROMPT — Rà soát và hoàn thiện BizOps AI / AI_Agent_Company

> **Repository:** `thuanAlex30/AI_Agent_Company`  
> **Nhánh mặc định được kiểm tra:** `main`  
> **Mục tiêu:** audit repo hiện tại rồi cải thiện có kiểm chứng nghiệp vụ, bảo mật, giao diện và khả năng vận hành. Đây là prompt để coding agent làm việc trực tiếp trên code; không phải yêu cầu viết lại hệ thống từ đầu.

---

## 0. Vai trò và mục tiêu

Bạn là một nhóm kỹ sư cấp cao gồm Product/Business Analyst, kiến trúc sư backend, chuyên gia database PostgreSQL/SQLite, chuyên gia bảo mật, frontend engineer, QA và SRE. Hãy làm việc trực tiếp trên repository đang mở, hiểu code thật trước khi thay đổi, rồi xử lý các vấn đề có thể xác minh.

Repo hiện mô tả BizOps AI là nền tảng ERP và agent cho doanh nghiệp vừa/nhỏ, gồm:

- `backend/`: Node.js CommonJS + Express API, nghiệp vụ ERP và auth.
- `frontend/`: React 18 + Vite, ứng dụng ERP nội bộ với các khu vực CEO, Sales, Finance, Ops/Kho, CSKH, Marketing, HR, IT, Legal, QA và Product.
- `storefront/`: React + Vite, website public/luồng demo F&B.
- `agent_svc/`: agent service, rule engine/RAG/skills và chat.
- `docs/contract/`: contract nghiệp vụ, quyền, enum, approval, ownership, state machines, OpenAPI, invariants và traceability.
- `docs/adr/`: quyết định kiến trúc.
- `newpromt/` và `prompts/`: prompt, audit và tài liệu triển khai hiện có.
- Docker Compose triển khai với PostgreSQL; backend cũng hỗ trợ SQLite cho dev/test.

Các thông tin trên là **định hướng từ tài liệu**. Hãy kiểm tra trạng thái code hiện tại và lịch sử thay đổi trước khi coi bất kỳ chi tiết nào là sự thật vẫn còn đúng.

## 1. Nguyên tắc bắt buộc

1. Kiểm tra `git status`, branch, commit hiện tại và diff trước khi sửa. Không ghi đè, reset, xóa hoặc sửa ngoài phạm vi thay đổi local chưa commit của người dùng.
2. Đọc implementation, test, API contract và migration trước khi kết luận. Báo cáo cũ/prompt cũ chỉ là nguồn manh mối; không được coi là bằng chứng hiện trạng.
3. Không rewrite kiến trúc, thay framework, đổi database hoặc thêm dependency lớn nếu không có lý do kỹ thuật cụ thể và được chứng minh.
4. Không bịa nghiệp vụ, endpoint, quyền, trạng thái, KPI, số liệu hoặc mock data trông như thật. Dùng contract/API hiện có; nếu thiếu, ghi nhận gap và đề xuất giải pháp tối thiểu.
5. Không thay đổi public API/schema/permission một cách âm thầm. Mọi thay đổi contract phải cập nhật migration, OpenAPI, contract copies, tests, traceability và tài liệu liên quan.
6. Không coi ẩn nút/menu trên frontend là kiểm soát truy cập. Authorization và data scope phải được enforce tại backend.
7. Không bỏ qua lỗi bằng `catch {}`, `|| true`, skip test, làm yếu security check hoặc sửa test chỉ để làm pipeline xanh.
8. Không ghi secret, token, cookie, mật khẩu, payment payload nhạy cảm hoặc PII vào log/console. Không đưa credential vào source, prompt, screenshot hay kết quả báo cáo.
9. Không thực hiện hành động tài chính, gửi thông báo thật, xóa dữ liệu hoặc deploy production trong quá trình kiểm thử.
10. Không tuyên bố test/audit đã chạy nếu chưa thực sự chạy. Phân biệt rõ **đã xác minh**, **suy luận từ code**, **chưa thể xác minh**.
11. Làm theo thay đổi nhỏ, có thể review/rollback; ưu tiên xử lý lỗi gây sai tiền, sai tồn kho, rò rỉ dữ liệu hoặc chặn giao dịch trước polish.

## 2. Bước đầu: audit repo thực tế

Trước khi code, rà soát tối thiểu:

- `README.md`, `VERSION`, tất cả `package.json`, `.env.example`, Docker Compose và Dockerfile.
- `backend/src/common/`, `backend/src/db/`, migrations SQLite/PostgreSQL, domain modules, routes, seed, scripts và tests.
- `agent_svc/src/`, agent routes/skills/RAG, quyền truy cập DB, public chat và tests/evals.
- `frontend/src/App.jsx`, `api.js`, components, styles và toàn bộ tab hiện có.
- `storefront/src/`, API services, route, checkout/lookup/chat, Nginx và E2E scripts.
- Các contract `docs/contract/` và bản sao contract trong `backend/`/`agent_svc/` nếu có.
- `.github/workflows/` và các kiểm tra CI.

Tạo ghi chú audit nội bộ hoặc cập nhật tài liệu thích hợp với:

- Kiến trúc và luồng request thực tế.
- Các nghiệp vụ đang được hỗ trợ và module sở hữu dữ liệu.
- Quan hệ contract → route → service → database → UI → test.
- Lệnh test/build/verify và kết quả thật trên môi trường hiện có.
- Finding có mức độ `P0` (sai tiền/kho/quyền, lộ dữ liệu, mất dữ liệu), `P1` (rủi ro nghiệp vụ/bảo mật/độ tin cậy), `P2` (UX/nợ kỹ thuật).
- Mỗi finding ghi: vị trí code, điều kiện kích hoạt, tác động, bằng chứng, test tái hiện an toàn, hướng sửa và mức độ chắc chắn.

### Các điểm cần xác minh đặc biệt — không mặc định là lỗi vẫn tồn tại

Audit tài liệu cũ của repo từng nêu các nhóm rủi ro sau. Kiểm tra từng điểm trên commit hiện tại; nếu đã sửa, tìm regression risk và giữ test bảo vệ. Nếu chưa xác minh được trên PostgreSQL/Docker thì nói rõ:

- State lifecycle đơn hàng có thể trộn trạng thái giao hàng với trạng thái thanh toán; cần xác minh đường đi khi thanh toán trước giao hàng, duyệt, hủy và hoàn tiền.
- Hủy/hoàn đơn có thể đảo kho theo `order_items` thay vì đảo chính xác ledger `stock_moves`; combo, SKU trùng, shipment và hàng đã giao cần được kiểm tra.
- `receivePO` có nguy cơ nhận lặp, tạo tồn/công nợ trùng; kiểm tra status transition, số lượng nhận thực tế và idempotency.
- Adjustment âm, tồn kho âm, overpayment, payment lặp, debt đã hủy/đã tất toán và reconciliation cần có invariant/test xuyên module.
- Approval phải lấy cấp duyệt từ contract, không tin level client; chống tự duyệt, double-decide và phải xử lý đầy đủ khi approval bị từ chối.
- SQLite và PostgreSQL có khác biệt transaction/error semantics; thử concurrency trên PostgreSQL nếu môi trường/CI cho phép, không suy luận rằng test SQLite đã chứng minh PG.
- Tất cả timestamp phải có semantics/múi giờ thống nhất; kiểm tra token expiry, khóa tài khoản, ngày nghiệp vụ Việt Nam và báo cáo theo ngày.
- Kiểm tra scope/IDOR trên mọi list/detail/mutation và overview; fail-closed khi không xác định owner/dept.
- Kiểm tra cookie, refresh rotation/reuse, CSRF, rate limit, proxy trust, webhook signature trước khi ghi dữ liệu, secret configuration và nội dung lỗi 500.
- Kiểm tra Nginx public storefront chỉ expose endpoint public cần thiết, không vô tình public auth/ERP/health/admin API.
- Xác minh version, số test/assertion và hướng dẫn README khớp code hiện hành.

Không copy nguyên các “fix” từ tài liệu cũ. Tự xác định giải pháp tương thích implementation và contract mới nhất.

## 3. Nghiệp vụ cần bảo toàn và kiểm chứng

Dùng contract và code làm nguồn sự thật. Tập trung vào các luồng end-to-end tương ứng với chức năng đã có:

### 3.1 Order-to-cash (O2C)

Lead/khách hàng → báo giá/hợp đồng (nếu có) → approval theo hạn mức → đơn → giữ/xuất kho đúng thời điểm → giao hàng → hóa đơn/công nợ → thanh toán/webhook → đối soát → chăm sóc khách hàng.

Kiểm chứng tối thiểu:

- Đơn giá và tổng tiền được tính phía server; không tin tổng tiền từ browser.
- Quy tắc duyệt, trạng thái và quyền được đọc từ nguồn hợp đồng thích hợp.
- Thanh toán trước/sau giao hàng không làm đơn mắc kẹt hoặc phá state.
- Retry cùng idempotency key không tạo đơn/payment/stock move trùng.
- Hủy/hoàn chỉ hợp lệ trong trạng thái cho phép, đảo đúng bút toán kho/tiền, xử lý shipment/ticket/debt liên quan và ghi audit nhất quán.
- Combo và dòng hàng SKU trùng được kiểm tra; không tạo tồn ma hoặc oversell.
- Mã đơn/lookup token khó đoán; lookup không làm lộ thông tin chỉ dựa vào mã đơn.

### 3.2 Procure-to-pay (P2P), kho và logistics

Yêu cầu mua → approval → PO → gửi NCC → nhận một phần/đủ → ghi nhận kho và payable → thanh toán → đối soát.

Kiểm tra receive lặp, nhận vượt số lượng, nhận SKU không thuộc PO, trạng thái không hợp lệ, khóa/cạnh tranh, ledger append-only, tồn kho âm và công nợ phải trả nhân đôi.

### 3.3 Finance và approval

- Tiền dùng đơn vị/kiểu số theo contract; không dùng floating point để tính tiền.
- Payment, debt, expense, refund, reconciliation và import CSV phải có transaction, audit, idempotency/duplicate handling và số liệu imported/skipped/invalid chính xác.
- Không tự duyệt, không duyệt sai cấp, không double-decide; giữ riêng ghi chú người yêu cầu/người duyệt nếu contract quy định.
- Không lộ tài chính/tiền lương cho role/phòng ban không được phép.

### 3.4 HR, support và các module khác

Kiểm tra scope của hồ sơ nhân viên/chấm công/tuyển dụng/đào tạo; ticket/SLA/CSAT; marketing campaign; IT incidents; legal/risk; QA; product features; approvals/audit. Dữ liệu nhạy cảm chỉ trả khi quyền tương ứng cho phép. Không dựng UI action nếu backend chưa có route/permission/state transition.

### 3.5 Agent/RAG/public chat

- Xác định chính xác agent hiện tại là rule engine, RAG, LLM hay phối hợp; không quảng bá khả năng chưa có trong code.
- Tách quyền public và nội bộ; agent chỉ đọc đúng nguồn cần thiết, không kết nối bằng DB credential quá rộng nếu có phương án an toàn tương thích.
- Không để chatbot public truy vấn/tiết lộ lương, công nợ cá nhân, thông tin nhân viên hoặc dữ liệu tenant/phòng ban khác.
- Xử lý prompt injection như input không đáng tin; tool/action phải allowlist, validate server-side, giới hạn scope, ghi trace tối thiểu và có phê duyệt người dùng cho hành động nhạy cảm.
- Không thực thi thanh toán, phê duyệt, xóa, xuất dữ liệu nhạy cảm hoặc gửi nội dung ra ngoài chỉ vì agent đề xuất.
- Mask PII trong log; đặt retention có giới hạn; kiểm tra rate limit và spam ticket.

## 4. Yêu cầu giao diện ERP nội bộ

Đây là cải thiện **ứng dụng ERP hiện có** trong `frontend/`, không biến thành một ERP mới và không chỉnh nhầm storefront public. Trước khi thiết kế, đọc từng tab và API thực tế.

### 4.1. App shell và hệ thống hiển thị

- Hoàn thiện navigation cho các khu vực đang tồn tại: CEO, Sales, Finance, Ops/Kho, CSKH, Marketing, HR, IT, Legal, QA, Product.
- Giữ nguyên cơ chế đăng nhập/session, quyền và scope; không đưa token vào localStorage/URL.
- Làm rõ tên trang, người dùng, role/phòng ban và scope chỉ khi backend trả dữ liệu đó.
- Sidebar/menu desktop rõ ràng; mobile/tablet dùng drawer/menu khả dụng, không gây tràn ngang.
- Tạo token CSS và component primitives có thể tái sử dụng vừa đủ: button, field, badge, card, table, alert, modal, toast, skeleton, empty/error state.
- Giao diện B2B SaaS gọn, dễ đọc, ưu tiên hoàn thành nghiệp vụ; typography, spacing, focus, contrast và responsive nhất quán. Tôn trọng `prefers-reduced-motion`.

### 4.2. Từng module

- **CEO/Overview:** chỉ dùng KPI/API thật; phân biệt cảnh báo, pending approval và tổng quan. Không tạo chart hoặc so sánh kỳ nếu dữ liệu cần thiết không tồn tại.
- **Sales:** bảng lead/customer/order/quote/contract theo feature hiện có; tìm kiếm/lọc/trạng thái và form có validation; xác nhận cancel/refund.
- **Finance:** debt/payment/expense/transaction/import/reconciliation theo API hiện có; hiển thị amount/paid/balance đúng; xác nhận trước mutation tài chính và trình bày lỗi import rõ.
- **Ops/Kho:** tồn, stock movement, PO, shipment và QA; xác nhận SKU/số lượng/action; không tính tồn khác backend.
- **CSKH:** ticket, SLA, trạng thái và thông tin khách trong scope; không log chat/PII.
- **Marketing/HR/IT/Legal/QA/Product:** cải thiện hierarchy, bảng/form, status, loading/error/empty và confirmation theo API/state machine hiện tại. Không thêm tính năng tưởng tượng.
- **Agent UI:** thể hiện rõ nội dung agent đề xuất, nguồn tham chiếu nếu có, action được phép, trạng thái đang chạy/lỗi và bước cần người duyệt; không giả lập “AI reasoning” hoặc kết quả tool không có thật.

### 4.3. Trạng thái tương tác bắt buộc

Mỗi thao tác dữ liệu phải có trạng thái loading/success/empty/error phù hợp; lỗi 401/403 dễ hiểu; retry chỉ dùng cho request an toàn; mutation không tự retry mù; khóa nút submit khi đang gửi; giữ cùng idempotency key cho retry cùng một thao tác khi contract yêu cầu. Form có label, validation và thông báo kết quả. Không có nút chết hoặc toast báo thành công giả.

Kiểm tra keyboard/focus, semantic HTML, label, table heading, dialog focus management và mobile viewport tối thiểu theo checks sẵn có của repo.

## 5. Cách triển khai theo giai đoạn

### Phase A — Baseline và bằng chứng

- Ghi nhận trạng thái Git và các lệnh verify/test/build hiện có.
- Chạy bộ kiểm tra baseline có thể chạy an toàn; lưu lỗi baseline riêng, không quy nhầm lỗi cũ thành regression.
- Hoàn thành audit có thứ tự ưu tiên, kèm bằng chứng và giới hạn môi trường.

### Phase B — P0: đúng dữ liệu và kiểm soát truy cập

- Sửa chỉ các P0 đã tái hiện/được chứng minh: tiền, kho, approval/state, IDOR/scope, auth/session/CSRF, webhook, public exposure hoặc mất dữ liệu.
- Viết regression test trước hoặc cùng lúc với fix.
- Dùng transaction và concurrency control theo dialect; không dựa vào “SQLite pass” để kết luận PostgreSQL an toàn.

### Phase C — P1: độ tin cậy nghiệp vụ

- Hoàn thiện các state transition, idempotency, audit, retry, timestamp, duplicate handling và lỗi API.
- Kiểm tra consistency giữa migrations, contract copies, OpenAPI, seed và traceability.

### Phase D — UI

- Nâng cấp shell và UI primitives trước; sau đó cải thiện từng tab theo API/permission thật.
- Giữ payload, route, session và backend authorization tương thích.
- Không thay đổi backend chỉ để làm giao diện trông đầy đủ.

### Phase E — Agent, deployment và docs

- Bảo vệ ranh giới public/internal của agent và storefront.
- Kiểm tra Docker/Nginx/CI/config theo topology thật.
- Cập nhật README/version/operational docs chỉ dựa trên trạng thái mới được xác minh.

### Phase F — Regression và báo cáo

- Chạy kiểm tra từ clone/environment hiện có theo lệnh repo; chạy PostgreSQL/Docker/browser checks khi có môi trường.
- Kiểm tra diff, secret/PII, route chết, migration, contract sync và tác động tương thích.
- Nếu không thể chạy một check, nêu chính xác blocker và lệnh còn cần chạy; không gọi là pass.

## 6. Kiểm thử nghiệm thu tối thiểu

Bổ sung hoặc điều chỉnh test theo kiến trúc đang có; không cần ép mọi test vào cùng một framework.

### Nghiệp vụ xuyên module

- Tạo đơn → approval khi cần → fulfillment → payment → hoàn/hủy hợp lệ.
- Order combo và nhiều dòng cùng SKU; cancellation/refund phải đảo đúng ledger.
- Đặt hàng cạnh tranh không oversell; cùng idempotency key tạo một kết quả logic.
- Receive PO một lần, lặp lại, nhận một phần và nhận quá lượng.
- Payment trùng, overpayment, debt cancelled/settled và webhook retry.
- Approval requester không tự duyệt; hai request quyết định đồng thời chỉ có một kết quả hợp lệ.
- CSV import báo số dòng thật và không commit nửa chừng ngoài contract.

### Security và phân quyền

- User/phòng ban A không đọc hoặc mutate resource của B qua list/detail/id substitution.
- Overview/dashboard chỉ trả field trong scope; HR/payroll được kiểm tra riêng.
- Session expired/refresh/reuse/CSRF/rate-limit và logout theo luồng thực tế.
- Webhook sai chữ ký không ghi giao dịch nghiệp vụ.
- Public Nginx không expose endpoint nội bộ ngoài allowlist.
- Error response không lộ SQL, stack trace, token hoặc secret.
- Public chat không tiết lộ dữ liệu nội bộ; input adversarial không kích hoạt tool ngoài quyền.

### Database, giao diện và vận hành

- Migration lặp an toàn; schema/contracts đồng bộ.
- SQLite tests và PostgreSQL tests/integration/concurrency nếu CI hoặc local stack hỗ trợ.
- Frontend build và UI/browser checks; kiểm tra console/runtime, mobile overflow, accessibility cơ bản.
- Docker smoke/readiness và proxy route nếu môi trường hỗ trợ.
- Không xóa/ghi vào database production; dùng DB test riêng.

## 7. Điều kiện dừng và quản lý phạm vi

- Không thực hiện một đợt rewrite lớn chỉ vì audit có nhiều finding; chia thành PR-sized changes hoặc commits nhỏ nếu workflow cho phép.
- Nếu sửa schema/API/state machine cần migration dữ liệu hoặc thay đổi nghiệp vụ chưa rõ, dừng phần thay đổi đó, mô tả phương án và rủi ro; tiếp tục các phần độc lập an toàn.
- Nếu không có credentials/môi trường PG/Docker/Chrome, vẫn làm phần code/test khả thi nhưng đánh dấu các kiểm chứng đó chưa thực hiện.
- Không xóa `archive/`, prompt cũ, report hay generated artifacts nếu chưa xác định rõ chúng không còn được dùng và không thuộc thay đổi người dùng.

## 8. Báo cáo cuối cùng

Trả lời bằng tiếng Việt, ngắn gọn nhưng cụ thể, gồm:

1. Tóm tắt tình trạng repo và commit/branch được rà soát.
2. Những finding quan trọng đã xác minh; tách khỏi các nhận định trong report cũ chưa được xác minh.
3. Các thay đổi đã thực hiện và đường dẫn file chính.
4. Nghiệp vụ/UI/security đã sửa, cùng regression tests bổ sung.
5. Lệnh kiểm tra đã chạy và kết quả thật; ghi rõ PostgreSQL/Docker/browser checks nào chưa chạy.
6. Rủi ro còn lại, migration cần lưu ý và quyết định cần chủ dự án xác nhận.

**Bắt đầu bằng việc kiểm tra Git và code hiện tại. Sau audit, triển khai các sửa chữa đã được chứng minh; không chỉ trả về kế hoạch, không tự bịa tính năng và không tuyên bố hoàn tất khi test/verification chưa chứng minh được.**
