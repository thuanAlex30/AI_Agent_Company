# BizOps AI — baseline của đợt Enterprise Product Transformation

Ngày 2026-12-26 · workspace `D:\Du_An_2026` · nguồn local tại thời điểm bắt đầu.

## Môi trường và bảo vệ mã nguồn

- Node 20.12.2; cả hai ứng dụng dùng npm lockfile, React 18.3.1, Vite 5.4 và CSS tokens. ERP có Vitest/Testing Library/Playwright; Storefront có Node test, ESLint, Puppeteer và Lighthouse. Không cài dependency.
- ERP: `frontend/src/main.jsx` → `App.jsx` → `shell.jsx`, tab lazy theo quyền. Storefront: `storefront/src/main.jsx` → `App.jsx` → `BrowserRouter`, `Layout`, route lazy, ErrorBoundary, ToastProvider. API backend Express ở cổng 3000 được proxy qua Vite (ERP 5173, Storefront 5174); PostgreSQL là nguồn trạng thái nghiệp vụ.
- `VERSION` và package manifests ghi 15.3.0 — không suy đoán phiên bản phát hành từ tên prompt. Không fetch/pull/commit hay sửa Git config. Lệnh `rtk git status --short` bị từ chối do owner khác; status được đọc một lần bằng `GIT_OPTIONAL_LOCKS=0` và `git -c safe.directory=D:/Du_An_2026 status --short`, không ghi cấu hình.
- Local thay đổi sẵn: `agent_svc/src/ai/budget.js`, `agent_svc/tests/budget.test.js`, `backend/src/modules/finance/service.js`, `backend/tests/l14-payment-overdue.test.js`, `frontend/src/components/Login.jsx`, `frontend/src/hooks/useNotifications.js`, `frontend/src/styles.css`, `storefront/src/pages/Checkout.jsx`, `storefront/src/styles/commerce.css`; có các file untracked `.claude/`, `AGENTS.md`, RTK DB. Không hoàn nguyên chúng; không đọc `.env` hoặc secret.

## Graphify và RTK

RTK 1.4.0 hoạt động; `rg` không có trong PATH, fallback PowerShell/Node để không mất thông tin. Graphify executable có mặt nhưng launcher không thể khởi chạy Python 3.12 của WindowsApps; không cập nhật/cài lại. Sử dụng `graphify-out/graph.json`, `GRAPH_REPORT.md`, `.graphify_build_state.json` trực tiếp: epoch v0.9.129-s66-g8e49138c4a55, 536 files, 3.662 nodes, 9.995 links, 148 communities, built 2026-12-26 19:18; graph khai báo commit `46cd6dce`, không bao quát thay đổi local mới hơn. Dữ liệu quan hệ chỉ là bản đồ điều hướng, source là thẩm quyền.

Các điểm tác động từ truy vấn hai đầu của graph (số link, không phải số import): ERP `components/ui.jsx` ↔ SalesTab (26), RoleDashboard (24), CeoTab (23), AiControlTower (22), ApprovalsTab/OpsTab (21 mỗi tab); `api.js` ↔ FinanceTab (14), RoleDashboard/SalesTab (9). Storefront `Layout.jsx` ↔ App (6), CafeHeader (5), cart/auth (3 mỗi file); `services/api.js` ↔ Services (6), useBasket (5), Detail (5), Checkout/Catalog/Lookup (3); `ProductCard.jsx` ↔ cart (7), Detail (4), ProductMedia (3). Do đó ưu tiên sửa thành phần dùng chung có contract ổn định, kiểm tra các consumer thay vì tạo UI song song.

## Baseline nguồn và rủi ro

| ID | Khu vực | Quan sát trực tiếp | Ưu tiên / kiểm chứng |
|---|---|---|---|
| B01 | ERP `App.jsx` | Tab là React state, chưa có URL/history cho deep-link; permission gate dựa vào `need` mỗi tab. | Cao về điều hướng; giữ gate, test reload/back/forward và forbidden. |
| B02 | ERP `ApprovalsTab.jsx` | Cắt `pending` theo trang trước khi đưa DataTable: tìm/sắp xếp chỉ trên lát hiện tại, trang có thể rỗng sau mutation. | Cao về tác vụ; kiểm tra kết quả trên toàn bộ tập đã tải, không giả định tổng server. |
| B03 | ERP `components/ui.jsx` / `styles.css` | Shared primitives có phạm vi lớn; thay đổi đơn lẻ ảnh hưởng toàn bộ tab. | Cao về regression; dùng test UI, role và resize. |
| B04 | Storefront `services/api.js` | Quote/delivery/discount do server tính; public lookup dùng header thay query; POST order idempotency. | P0 nếu phá contract; kiểm tra recovery và không gửi đơn thật. |
| B05 | Storefront `App.jsx` | 22 route cụ thể + wildcard, zone marketing/café độc lập; customer order/detail có RequireAuth. | Cao; cần kiểm tra route động, loading, lỗi và phiên. |
| B06 | Storefront `Support.jsx` | Không có endpoint lead public trong UI; liên hệ bằng cấu hình email và chat, không được dựng form gửi giả. | Trung bình; sửa trải nghiệm không invent API. |
| B07 | Hai app | `docs/audit` cũ phản ánh thời điểm/commit khác, không dùng làm kết quả kiểm thử hiện tại. | Không tuyên bố production theo báo cáo lịch sử. |

## Baseline kiểm thử

ERP: chạy trực tiếp Vite build (72 modules) và Vitest — 15 files, 136/136 test đạt. Storefront: build Vite và Node test — 23/23 test đạt. RTK/npm gặp EPERM trên `C:\Users\dusme`, nên chạy CLI cục bộ bằng Node; không chỉnh cấu hình hệ thống. Kiểm tra bundle Storefront baseline: entry JS 75.0 kB gzip, tổng theo công thức script 221.9 kB, đạt ngân sách 150 kB / 400 kB; CSS inline 124.4 kB chưa gzip. ERP baseline dist: entry JS 215.637 bytes (raw), CSS 79.560 bytes (raw), `deptGraph` chunk 477.249 bytes raw (lazy chunk). Đây là kích thước bundle, không phải Core Web Vitals.

Các kết quả build/test/lint thực chạy và kiểm tra sau thay đổi được ghi tại `UX_TEST_REPORT.md`. Browser headless độc lập đã thử bằng Chrome cài sẵn, giữ sandbox, timeout khi khởi động (12 giây). Bản fixture chỉ đọc bind được trên loopback nhưng trình duyệt từ chối quyền origin; đã dừng fixture và không thử qua phương thức khác. Không nới sandbox và không sử dụng live checkout để tạo giao dịch thử. Field Web Vitals, responsive/contrast toàn tuyến và E2E tích hợp backend không được suy ra từ source.
