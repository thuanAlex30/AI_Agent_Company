# Production readiness gate

Trạng thái không mặc định PASS. Đánh giá sau thay đổi dựa trên build, test thực tế, source review và giới hạn môi trường. Chi tiết command và kết quả cuối ở `UX_TEST_REPORT.md`.

| Category | Tiêu chí cần giữ | Gate mặc định nếu chưa có bằng chứng |
|---|---|---|
| UX/UI | Layout nhất quán, action có đích thật, trạng thái lỗi/empty/loading/success | NOT VERIFIED qua browser cho cả hai app |
| Routing | URL/deep link, back-forward, 404, trạng thái unauthorized | Cần source/component test và E2E |
| RBAC | Không thêm quyền từ UI; backend scoped permission | Unit/component test không thay live RBAC |
| Data integrity | Quote server, order/payment tách biệt, approval transaction, recovery | Cần integration DB/contract tests |
| Forms | Validation, focus lỗi, giữ input, chống submit trùng | Cần targeted regression và browser |
| API | Không biến lỗi thành success/empty; cancellation, session, retry GET an toàn | Cần unit/integration |
| Commerce | Idempotency, order lookup ownership/proof, thanh toán trạng thái thật | Cần E2E trên môi trường thanh toán cô lập |
| Responsive | 360/390/430/768/1024/1280/1440/1920, không tràn body, sticky không che controls | NOT VERIFIED: browser local origin không được cấp quyền |
| Accessibility | WCAG 2.2 AA, keyboard, dialog focus, contrast, screen reader | NOT VERIFIED cho toàn bộ app; source/component checks chỉ là một phần |
| Performance | Bundle budget, LCP/INP/CLS lab/field tách riêng | Bundle đo được; field CWV NOT VERIFIED |
| SEO/public | Metadata route, noindex private paths; không tuyên bố SSR đã có | Cần crawl khả dụng trên domain triển khai thật |
| Security | Không còn issue nghiêm trọng đã xác định chưa xử lý, không giảm auth/tenant isolation | Review có mục tiêu, chưa penetration test |
| Testing | Build/unit/lint và integration/E2E | Cần đọc báo cáo thực chạy, không dựa trên kết quả cũ |
| Operations | Backend/DB/deployment/payment sandbox/monitoring, backup/recovery | NOT VERIFIED trong phiên nâng cấp frontend |

## Kết quả gate có bằng chứng

- Storefront build, 25/25 Node tests và bundle budget: **PASS**. ESLint: 0 errors, 10 warnings, **PASS WITH KNOWN LIMITATIONS**. Checkout recovery, receipt isolation/cache privacy và HTTP contract được test trong mock environment; payment/E2E/visual chưa xác minh.
- Backend contract + order idempotency targeted: **PASS** cho 8 isolated tests, syntax và targeted lint; **NOT VERIFIED** cho database concurrency/HTTP integration nên chưa gọi nghiệp vụ production-ready.
- ERP final build/lint và 145/145 component/unit tests: **PASS**. Shared navigation, permission behavior, approvals, notifications và retry được kiểm chứng trong mock; đã sửa thêm lỗi cắt dữ liệu trước phân trang tại các module ERP, trạng thái IT, lỗi từng nguồn Legal và giới hạn Kanban Product; chưa xác minh độc lập qua browser.

**Kết luận 2026-12-27: PARTIALLY READY — REMAINING VERIFICATION/BACKEND DEPENDENCIES.** Build/unit/targeted isolated tests đạt (178/178 tổng hợp); không đủ bằng chứng production readiness. Các gate còn lại: full device/browser navigation, WCAG 2.2 AA, live permission/CWVs, E2E checkout/payment sandbox, PostgreSQL concurrency, monitoring/deployment và kiểm thử đầy đủ từng module. Không bỏ qua các gate này khi release.

## Điều kiện không phát hành tự động

Không triển khai production hoặc gọi dịch vụ thanh toán thật tự động. Không sử dụng sandbox credentials chưa được cấp, không thay đổi `.env`, không thao tác Git. Graphify refresh cần môi trường Python launcher hoạt động hợp lệ. Hoàn tất browser/device matrix và test dữ liệu nghiệp vụ trên database cô lập trước khi gọi hệ thống production-ready.
