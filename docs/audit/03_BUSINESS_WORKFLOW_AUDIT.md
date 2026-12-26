# Workflow audit — ranh giới nghiệp vụ cần giữ

Nguồn: `docs/contract/state-machines.md`, `approval-matrix.json`, `roles-permissions.json`, các API callsite frontend/storefront. Không phát sinh dữ liệu nghiệp vụ thật trong đợt kiểm chứng giao diện.

| Workflow / persona | Entry & input | Quyền / API | Trạng thái và phục hồi cần giữ |
|---|---|---|---|
| Sales tạo/cập nhật đơn | SalesTab; khách, sản phẩm, số lượng | orders.read cho view; write theo server; `/api/orders`, `/api/products` | loading/validation, server xác minh tồn kho và policy; không tự báo approved/paid. Nếu lỗi giữ dữ liệu nhập, dùng cùng idempotency key theo contract. |
| Kho nhập/xuất | OpsTab; SKU, số lượng, PO | products.read; stock/in, stock/out, purchase-orders | backend ledger quyết định; xác nhận hành động; từ chối số không hợp lệ; reload tồn sau commit. |
| Tài chính thu/chi/đối soát | FinanceTab; debt/transaction, amount, method | finance.read; payments, transactions, reconcile | order và payment tách trạng thái; server transaction quyết định; không retry mù giao dịch, không báo thu tiền chỉ dựa vào client. |
| Phê duyệt | ApprovalsTab/DecisionCenter; chứng từ, approve/reject, lý do | approvals.read/approvals.decide; `/api/approvals/:id/decide` | pending → approved/rejected, không tự duyệt/ép cấp, backend kiểm tra quyền và tính hợp lệ; giữ note khi lỗi. |
| CSKH ticket/SLA | CskhTab; nội dung, priority, state | cskh.tickets.read + quyền ghi; `/api/cskh/tickets`, sla | open → processing → resolved → closed theo backend; có retry, ưu tiên SLA có dữ liệu. |
| Vận đơn | OpsTab; shipment id/trạng thái | read + quyền ghi; `/api/shipments/:id` | pending/shipping/done/failed theo contract; quyền/hành động thực tế phụ thuộc backend. |
| HR | HrTab, nhân sự/chấm công | hr.read + scope; attendance, employees, payroll-preview | không hiển thị dữ liệu lương ngoài quyền; trạng thái chỉ theo phản hồi hợp lệ. |
| Bộ phận Marketing/IT/QA/Product/Legal | tab tương ứng; lọc bảng, cập nhật bản ghi | permission từng module; campaigns/it-incidents/qa-checks/product-features/risks/audit | hiển thị dữ liệu thật, không giả KPI; form validation, backend enforce. |
| AI Human-in-the-loop | AiControlTower/RoleDashboard; task/fallback | executive.dashboard.read + quyền can thiệp; `/api/ai/*` | phân biệt queued/running/failed/completed/waiting for human, không gọi hoàn tất trước xác nhận backend. |
| Thông báo realtime | NotificationCenter/NotificationsTab | phiên user, endpoint notifications/SSE | refresh/reconnect, chống duplicate, không chuyển state người dùng cũ sang user mới, lỗi kết nối phải trung thực. |
| Khám phá sản phẩm | Catalog, Detail, Home | public products APIs | loading/empty/lỗi riêng; không biến lỗi thành hết hàng; filter/search theo query, giá/stock lấy từ server. |
| Giỏ → checkout | cart store, Basket, Checkout; contact, delivery, SKU/qty | public quote/shipping, customer session nếu có | quote server là authoritative, bảo toàn input sau lỗi, có pending/reconcile và chống submit trùng. |
| Tạo đơn và VietQR | Checkout → Confirm/Lookup | POST orders + Idempotency-Key, proof/reconcile | order code server xác nhận; quote hết hạn/stock thay đổi phải xác minh lại; không coi QR/render thành đã thanh toán. |
| Tra cứu đơn | Lookup/Confirm; code cùng contact hoặc token | GET orders/:code header xác minh | lỗi sai proof không lộ chi tiết; không gửi contact qua URL; hai trạng thái giao hàng/thanh toán tách riêng. |
| Tài khoản khách | đăng nhập, Account, MyOrders; profile/address/OTP | customer endpoints; RequireAuth, backend ownership | tránh hiển thị thông tin khi đổi session; thao tác liên kết đơn qua chứng minh sở hữu; lỗi giữ input phù hợp. |
| Demo/lead | Landing, Support, Services | service-requests nếu là dịch vụ; email/chat cho demo | không có lead form public chung được xác minh, không dựng nút gửi giả. |

## Journey theo persona

CEO/CFO cần KPI có nguồn, thông báo rủi ro, pending decision; COO ưu tiên tồn kho/vận hành; Sales ưu tiên lead/đơn; warehouse ưu tiên thao tác hàng hóa; CSKH ưu tiên SLA/ticket; các vai hỗ trợ ưu tiên bảng nhiệm vụ và dữ liệu được cấp. Nhân viên truy cập module được quyền, không tăng quyền UI. Khách B2B đi từ landing → giải pháp → demo/contact; khách café đi từ catalog → detail → giỏ → quote/checkout → xác nhận/tra cứu, người quay lại vào account/order history. Các nhóm là persona suy ra từ route và quyền hiện có, không phải kết quả nghiên cứu người dùng thực.
