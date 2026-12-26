# UX implementation report — ERP và Storefront

Ngày 2026-12-26 · triển khai trực tiếp trên local workspace. Tài liệu này tổng hợp những batch đã chỉnh sửa và các điều kiện chưa xác minh; không mô tả một bản demo/prototype thay thế ứng dụng.

## Phân luồng công việc

- Orchestrator: baseline, dependency graph, kiểm tra phạm vi và tích hợp, production gate.
- ERP và Storefront: hai luồng độc lập được yêu cầu chạy `gpt-6.2-sol`/high thông qua spawn explicit model; bảo mật/integrity chạy `gpt-6.3-astra`/xhigh. Agent-status metadata cho biết trạng thái agent, không xác nhận độc lập model execution/effort. Main model không bị thay đổi.
- Không có thao tác Git ghi, commit/push, cài package hoặc thay đổi secret/provider/sandbox. Các file đã sửa từ trước được giữ lại, bổ sung có kiểm soát.

## Baseline và quyết định triển khai

Graphify artifact dùng để chọn điểm tác động lớn, ví dụ ERP DataTable/shell và Storefront Layout/API/checkout, thay vì tái cấu trúc rộng vô điều kiện. Lỗi nghiệp vụ được ưu tiên hơn đổi màu/animation: approval list scope, checkout pending recovery, order contract gate. Source frontend không thay thế server authority.

## Điều kiện cần lưu ý

Browser automation bị chặn quyền origin local, nên không có kết luận xác nhận responsive mọi viewport, WCAG 2.2 AA, screenshot evidence hay Core Web Vitals lab/field. Tests sử dụng fixture/mocks hoặc kiểm tra static; không phát sinh đơn/thanh toán thật. DB concurrency và deploy production chưa được xác minh. Không refresh Graphify bằng cách sửa thủ công artifact; launcher hiện lỗi.

## Kết quả cụ thể

### Storefront: B2B marketing và BizOps Café

- `src/components/Layout.jsx`, `CafeHeader.jsx`, `src/pages/Landing.jsx`, `Support.jsx`: tách rõ điều hướng B2B/Café, CTA hợp lệ, hero dùng product dashboard preview tĩnh được ghi rõ minh họa, giữ WebGL ở phần phù hợp. Không thêm form lead giả hoặc email bịa đặt.
- `src/pages/Home.jsx`, `Catalog.jsx`, `Detail.jsx`, `Cart.jsx`, `src/components/ProductCard.jsx`, `VietQrBox.jsx`, `src/styles/storefront.css`, `src/main.jsx`: mẫu layout dùng chung responsive, grid/card/detail, search/filter, abort stale requests, kiểm tra shape phản hồi, empty/error/loading, cải thiện thông tin giỏ hàng và payment instructions theo dữ liệu thật.
- `src/pages/Checkout.jsx`, `src/services/checkout.js`, `api.js`, `src/pages/Lookup.jsx`, `test/checkout-recovery.test.mjs`: acknowledgment chỉ sau UI nhận kết quả, compare-and-remove attempt, bảo toàn proof/idempotency khi mất phản hồi hoặc unmount; reconcile server và receipt scope account/guest; 4xx ambiguous giữ proof, chỉ xóa khi có từ chối xác định. Tra cứu token/contact refresh có abort, không dùng lại proof không phân vùng trước nâng cấp (manual verified lookup thay thế).
- `src/pages/account/Account.jsx`, `MyOrders.jsx`: cải thiện view tài khoản, order pagination/retry; giữ RequireAuth và endpoint customer ownership. `src/hooks/usePageMeta.js`, `src/App.jsx`, `index.html`: metadata thường/khi đổi route, canonical indexable theo origin thật, noindex account/cart/checkout/lookup/search/error; không nhúng mã order riêng tư vào OG, không tạo sitemap/domain giả. SPA prerender/SSR crawl chưa được test.
- Kết quả kiểm tra cuối root xác nhận build PASS, Node test 25/25, lint 0 errors/10 warnings, bundle initial 75,3 kB gzip, tổng 229,0 kB (đều trong budget). Không xác minh trực quan trên browser hoặc full live checkout.

### Backend: hardening hẹp để bảo vệ workflow

- `backend/src/modules/sales/service.js`: contract gate customer/signed và order retry intent matching. Dedupe khớp actor/source/customer/contract/employee, code nếu có, aggregate SKU/qty ở mọi branch; conflict trả 409 nếu reuse key cho ý định khác.
- `backend/src/modules/governance/approvals.js`: khóa contract trước order và approval; xác minh điều kiện ký trước mutation; giữ SoD/backend policy. `backend/src/routes/sales.js`: reject resubmit terminal contract; không phát lại notification/scheduler cho duplicate order.
- `backend/tests/order-contract-gate.test.js`, `erp-order-idempotency.test.js` mới; cập nhật `order-stock-debt.test.js` theo invariant exact retry. Root đã chạy 8/8 isolated tests, syntax và targeted ESLint PASS; không chạy test PostgreSQL/HTTP tích hợp, không sửa finance/auth/provider/secrets.

### ERP nội bộ

- `frontend/src/App.jsx`, `components/shell.jsx`, `main.jsx`, `styles/workspace.css`: hash routing có permission gate, Back/Forward và direct deep link, thông báo khi đích không hợp lệ/không có quyền, trạng thái focus/search và bố cục mobile. Giữ các tab lazy và quyền backend; không đụng code login do người dùng đã sửa.
- `components/ui.jsx`: bảng tìm kiếm/sắp xếp/phân trang và form primitive, trạng thái dữ liệu/validation, accessibility bàn phím và vùng cuộn cục bộ; cải thiện đến toàn bộ 15 tab thông qua lớp dùng chung.
- `tabs/ApprovalsTab.jsx`, `RoleDashboard.jsx`, `AiControlTower.jsx`, `DecisionCenter.jsx`: hàng chờ và lịch sử phê duyệt, tìm kiếm/sắp xếp trên toàn bộ tập đã tải (có ghi rõ giới hạn server 500), KPI/trạng thái có dữ liệu thật, partial error và hành động AI có quyền và xác nhận.
- `components/NotificationCenter.jsx`, `hooks/useNotifications.js`, `tabs/NotificationsTab.jsx`: dùng chung danh sách cho bell và trang thông báo, xử lý lỗi tải/ack; deploy shutdown không đồng nghĩa với phiên bị thu hồi; reconnect có cursor và REST resync. Backend heartbeat/session expiry vẫn là dependency chưa kiểm chứng tích hợp.
- `hooks/useUnconfirmedRequest.js`, `tabs/SalesTab.jsx`, `FinanceTab.jsx`, `OpsTab.jsx`, `CskhTab.jsx`: nâng chất lượng hành động nghiệp vụ, bàn phím combobox, giữ immutable retry payload/key qua remount bằng state memory đồng bộ theo phiên; không lưu payload nhạy cảm xuống persistent browser storage. Khi thành công, toast cấp app báo kết quả thực của server. Không bảo đảm recovery qua full reload/logout khi chưa có đối soát backend tương ứng.
- Tests cập nhật: `App.test.jsx`, `phase5.test.jsx`, `hooks/useNotifications.test.jsx`. Root chạy lại độc lập 16 files, 145/145 test PASS, production build 74 modules, ESLint `src` exit 0 không lỗi/cảnh báo. Marketing nhận cải tiến shared shell/table/form/CSS. CEO, Finance, HR, IT, Legal, QA, RoleDashboard và Sales bỏ cắt dữ liệu trước khi đưa vào DataTable, phân trang sau lọc/sắp xếp trên tập đã tải; không vượt giới hạn dữ liệu API. Legal phân biệt từng lỗi tải và 403, ghi giới hạn 500 bản ghi, mở chi tiết before/after bằng details. IT chỉ hiện Fixing khi open và Resolve khi fixing. Product Kanban cho xem thêm/thu gọn, không bỏ qua stage lạ. Thêm 4 regression trong `tabs/dataCompleteness.test.jsx`. Các trang chưa được xác minh browser riêng.

## Kết luận nghiệm thu (2026-12-27)

Đã triển khai trực tiếp và kiểm chứng local: ERP 145/145, Storefront 25/25, backend targeted 8/8 (tổng 178 test PASS; không bao gồm full backend suite). Cả hai app build thành công. Trạng thái phát hành: **PARTIALLY READY — REMAINING VERIFICATION/BACKEND DEPENDENCIES**. Chưa đủ bằng chứng cho full visual/device/WCAG/production E2E hoặc PostgreSQL concurrency; không coi toàn bộ 11 phase đã hoàn tất. Chi tiết nghiệm thu và blocker trong `07_PRODUCTION_READINESS_CHECKLIST.md` và `UX_TEST_REPORT.md`.
