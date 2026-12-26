# Route và module inventory — baseline đã đọc từ source

Ngày 2026-12-26. Các endpoint dưới đây là callsite/nhóm endpoint, không phải tuyên bố đã gọi thành công. `App.jsx` của mỗi ứng dụng là nguồn route/gate; `docs/contract/openapi.yaml`, `roles-permissions.json` và backend là contract thực thi. Trạng thái browser responsive và E2E từng hàng: **NOT VERIFIED** nếu không nêu kết quả riêng trong `UX_TEST_REPORT.md`.

## ERP nội bộ

ERP baseline không dùng React Router. Tất cả các mục dưới đây là tab ID trong `frontend/src/App.jsx`, dùng shared authenticated shell/role permissions; loading và lỗi từ `useQuery`, mutation xác nhận qua API. Không coi tab ID là URL đã được triển khai.

| ID | View | Gate đọc | API trực tiếp / nhóm liên quan | Tác vụ |
|---|---|---|---|---|
| role | RoleDashboard | đã đăng nhập, quyền từ backend | `/api/ai/me`, sales/finance KPI, approvals/mine, department overview, module endpoints | xem tổng quan/công việc theo role; takeover nếu quyền cho phép |
| ai | AiControlTower | executive.dashboard.read | `/api/ai/control-tower`, `/api/ai/model-status`, orchestrate/run, tasks/run, reconcile, fallback/:id/takeover | theo dõi agent, tác vụ, can thiệp có kiểm soát |
| notifications | NotificationsTab | đã đăng nhập | notifications hook, SSE | đọc, lọc, mở entity, kết nối lại |
| ceo | CeoTab | executive.dashboard.read | sales/kpi, finance/kpis, approvals, ops/alerts, departments/overview | KPI, rủi ro, phê duyệt tổng quan |
| sales | SalesTab | orders.read | orders, leads, customers, products | quản lý lead, tạo đơn, theo dõi trạng thái |
| marketing | MarketingTab | marketing.campaigns.read | campaigns, marketing/roi | chiến dịch và hiệu quả |
| cskh | CskhTab | cskh.tickets.read | cskh/tickets, cskh/csat, cskh/chat, ratings, cskh/sla | ticket, phản hồi, SLA |
| ops | OpsTab | products.read | products, shipments, purchase-orders, stock/in, stock/out | tồn kho, nhập/xuất, vận đơn, mua |
| finance | FinanceTab | finance.read | finance/kpis, debts, transactions, payments, unallocated-payments, reconcile/run | công nợ, thanh toán, đối soát, import |
| product | ProductTab | product.features.read | product-features | quản lý tính năng |
| qa | QaTab | qa.checks.read | qa-checks | kiểm tra chất lượng |
| approvals | ApprovalsTab | approvals.read | approvals, approvals/:id/decide | xem yêu cầu; approve/reject với quyền quyết định |
| hr | HrTab | hr.read | employees, attendance, hr/today, hr/payroll-preview | nhân sự, chấm công, lương theo quyền |
| it | ItTab | it.incidents.read | it/health, it-incidents | xem tình trạng, xử lý sự cố |
| legal | LegalTab | audit.read | risks, audit | rủi ro, nhật ký |

Nhánh shell không có URL riêng baseline: chưa boot session, Login, ActivateAccount (`?token=`), ChangePassword khi bắt buộc, forbidden khi không có tab hợp lệ, ErrorBoundary theo tab, ConfirmDialog/Drawer phục vụ thao tác. Các role được mã `ROLE_HOME_TAB` nhận diện: owner, ceo, coo, cfo, director, manager, leader, sales, marketing, cskh, warehouse, accountant, hr, it, legal, staff, qa, product. `canSeeTab` yêu cầu mọi permission đã khai báo, không đặc cách owner. `DeptOverview`, `DecisionCenter`, `IntelligenceCenter` là các view thành phần của workspace, không phải public routes.

## Storefront

Tất cả route dùng `Layout.jsx`; marketing và commerce phân biệt bởi `isCommercePath`. Dynamic path được React Router xử lý; nested account guard áp dụng theo route. API prefix `/api/public` trừ khi nêu khác.

| URL | Component | Access | Dữ liệu / tác vụ |
|---|---|---|---|
| `/` | Landing | công khai | giới thiệu, CTA nội dung/demonstration |
| `/nen-tang` | NenTang | công khai | nền tảng, use cases |
| `/ai-agent` | AiAgent | công khai | năng lực AI hiện thực |
| `/demo-fb` | DemoFb → Home | công khai | danh mục và sản phẩm demo |
| `/san-pham` | Catalog | công khai | products; lọc/tìm/sắp xếp |
| `/san-pham/:slug` | Detail | công khai | products/:slug, products; số lượng, thêm giỏ |
| `/dich-vu` | Services | công khai | services; service-requests |
| `/gio` | Cart | công khai | basket; orders/quote; sửa, xóa |
| `/thanh-toan` | Checkout | công khai | shipping-methods, orders/quote, orders + reconcile; tạo đơn idempotent |
| `/xac-nhan` | Confirm → Lookup | công khai, xác minh đơn | orders/:code qua token/contact; trạng thái đơn và tiền |
| `/tra-cuu` | Lookup | công khai, xác minh đơn | orders/:code, header contact/token |
| `/tim-kiem` | SearchPage → Catalog | công khai | products, search query |
| `/khuyen-mai` | Promos | công khai | promotions |
| `/ho-tro` | Support | công khai | FAQ, email nếu đã cấu hình, chat |
| `/tai-khoan` | Account | RequireAuth | customer/me, addresses; profile, đổi mật khẩu, logout |
| `/tai-khoan/dang-nhap` | Login | công khai | customer/login |
| `/tai-khoan/dang-ky` | Register | công khai | customer/register |
| `/tai-khoan/quen-mat-khau` | Password/ForgotPassword | công khai | customer/forgot-password |
| `/tai-khoan/dat-lai-mat-khau` | Password/ResetPassword | công khai, token | customer/reset-password |
| `/tai-khoan/xac-minh` | Password/VerifyContact | xác minh qua token | customer/verification/confirm |
| `/tai-khoan/don-hang` | MyOrders | RequireAuth | customer/orders, link/request-otp |
| `/tai-khoan/don-hang/:code` | MyOrderDetail | RequireAuth | customer/orders/:code |
| `*` | NotFound | công khai | safe navigation về trang chủ |

RouteFallback khi lazy load; page/shell ErrorBoundary; CartDrawer, account/navigation popover, ChatWidget, shared Modal/Toast không phải modal route. `Home`, `SearchPage` và `Confirm` dùng lại view hiện có; không tạo site thứ ba.

## Component/dependency inventory theo subsystem

- ERP: `components/ui.jsx`, `components/ui/`, `shell.jsx`, `CommandPalette`, `NotificationCenter`, `ErrorBoundary`; `useApi`/`useNotifications`/`useSearch`; `api.js` là HTTP/session boundary. UI shared phục vụ đủ 15 tab. StatusBadge, DataTable, FormField, Pager, ConfirmDialog, Drawer, Tabs, KPIs, Timeline có mặt; tránh nhân bản. Tests hiện có gồm `App`, `roleDashboard`, `roleFocus`, `api`, `mutation`, `phase5`, `tabs`, `ui`, `a11y`, `workspace`, `motion`, notifications, Login/Activation và RBAC Playwright.
- Storefront: `Layout`, `CafeHeader`, `ProductCard` + `ProductMedia`, `Basket`/`CartDrawer`, `VietQrBox`, `ErrorBoundary`, `ChatWidget`; UI kit Button/Field/Modal/Stepper/QuantityInput/Skeleton/States/Toast/PriceTag; `store/cart.js`, `store/auth.js`, `useBasket`, `services/http.js`, `api.js`, `customer.js`, `checkout.js` là ownership state/API boundaries. Scripts `ui-check`, `e2e-browser`, `e2e:idempotency`, bundle/lighthouse; hiện có Node tests checkout-recovery/customer-refresh/http-cache-privacy/http-client-contract. E2E checkout có tạo đơn thật nếu trỏ môi trường live, nên chỉ thực thi trên fixture cô lập.
