# ROLE BUSINESS ANALYSIS — BizOps AI v11.1.0

> Tài liệu này mô tả **thực tế đang có trong repository**, không phải thiết kế mong muốn.
> Mọi con số đều được đọc từ contract, migration, route và test thật (xem cách sinh ma
> trận tại `backend/scripts/gen-audit-matrices.cjs`).

---

## 0. Kết luận ngắn

- Hệ thống có **18 tên vai** xuất hiện trong contract/frontend, nhưng **chỉ 14 vai gán
  được cho tài khoản** (`users.role` CHECK + `VALID_ROLES` trong `backend/src/common/auth.js`).
- `marketing`, `it`, `qa`, `product` là **tên PHÒNG BAN**, không phải vai tài khoản.
  Nhân sự các phòng ban này nhận vai khác theo `backend/src/modules/iam/role-mapping.js`
  (`marketing→sales`, `it→staff`, `qa→staff`, `product→staff`).
- **Scope fail-closed** đã được enforce server-side qua `resource_dept` cho toàn bộ 99 route
  nghiệp vụ; mọi route có ID đều kiểm tra đối tượng thật trước khi đọc/ghi.
- **Không có workflow nào bị thiếu API**: 70 hành động nghiệp vụ đã truy vết đều có permission
  và route thật; **57** có màn hình gọi API, **13** chỉ dùng được qua API (chi tiết ở GAP report).

---

## 1. Role thực tế trong hệ thống

Nguồn: `backend/src/db/migrations/001_init.postgres.sql:16`, `backend/src/common/auth.js:513`,
`docs/contract/roles-permissions.json`, `frontend/src/App.jsx`.

### 1.1 Vai gán được cho tài khoản (14)

| Role | Nhãn nghiệp vụ | Phòng ban gốc | `scope_read` | Số quyền (contract) | Trọng tâm workspace |
|---|---|---|---|---|---|
| `owner` | Chủ sở hữu | ceo | all | 55/55 | Quản trị, kiểm toán, IAM |
| `ceo` | Giám đốc điều hành | ceo | all | 52 | Điều hành, KPI toàn công ty |
| `coo` | Giám đốc vận hành | ceo | all | 34 | Đơn hàng, kho, mua, giao vận |
| `cfo` | Giám đốc tài chính | finance | dept | 19 | Công nợ, ngân sách, duyệt tài chính |
| `director` | Giám đốc khối | multi | dept | 47 | KPI khối, duyệt theo hạn mức |
| `manager` | Trưởng phòng | multi | dept | 45 | Phòng ban, duyệt <50tr |
| `leader` | Trưởng nhóm | multi | dept | 8 | Duyệt <5tr, hàng chờ nhóm |
| `sales` | Nhân viên kinh doanh | sales | dept | 15 | Lead → đơn |
| `accountant` | Kế toán | finance | dept | 10 | Công nợ, thanh toán, đối soát |
| `warehouse` | Nhân viên kho | supply | dept | 14 | Tồn kho, nhập/xuất, vận đơn |
| `cskh` | Chăm sóc khách hàng | cskh | dept | 10 | Ticket, SLA, CSAT |
| `hr` | Nhân sự | hr | all | 7 | Hồ sơ nhân sự, chấm công |
| `legal` | Pháp chế | legal | dept | 7 | Rà soát hợp đồng, duyệt bước legal |
| `staff` | Nhân viên chung | multi | own | 5 | Việc của tôi, QA, IT, SOP |

### 1.2 Tên chỉ là phòng ban (4)

| Tên | Thực chất | Vai thực tế của nhân sự |
|---|---|---|
| `marketing` | Phòng Marketing | `sales` (mặc định) hoặc `manager`/`director` theo chức danh |
| `it` | Phòng Công nghệ | `staff` hoặc `manager` |
| `qa` | Phòng Chất lượng | `staff` hoặc `manager` |
| `product` | Phòng Sản phẩm-R&D | `staff` hoặc `manager` |

Hệ quả cần người quyết định lưu ý: `qa` phòng Chất lượng và `staff` dùng **cùng một vai**
nên dùng cùng bộ quyền; tương tự với IT và Product. Quyền truy cập thiết bị/sự cố của IT
và quyền QA không tách được ở mức vai.

### 1.3 Đếm dữ liệu thật (DB dev `bizops`)

- Nhân sự: 347 (sales 145, finance 82, supply 71, hr 42, cskh 4, it 4, ops 3, marketing 2, ceo 2, legal 1, product 1, qa 1).
- Tài khoản: 879 (staff 295, manager 179, sales 106, warehouse 71, accountant 47, owner 41, hr 38, legal 38, cfo 35, cskh 2, director 2, coo 1, leader 1).
- Không có tài khoản nào mang role `marketing`/`it`/`qa`/`product` (không thể, do CHECK).

---

## 2. Phân tích từng vai

Mỗi vai dưới đây gồm: Mục tiêu · Nghiệp vụ có thật (API) · Scope · Dashboard · KPI · Ranh giới · Rủi ro.
Chỉ các mục có bằng chứng trong code mới được ghi là đã có.

### A. OWNER

- **Mục tiêu**: giám sát sức khỏe doanh nghiệp, rủi ro, tính minh bạch.
- **Nghiệp vụ có thật**: toàn bộ 55 permission, gồm `audit.read` (`GET /api/audit`),
  `users.write` (`POST /api/auth/users/:id/role|lock|reset-password`), `users.unlock`,
  `executive.dashboard.read`, `budgets.write`, `payments.write`, `approvals.decide`.
- **Scope**: `all` (mọi phòng ban) + `field_filter` cho `employees.salary_base` và `users.password_hash`.
- **Dashboard**: `RoleDashboard` khối Tài chính / Phòng ban / Chờ duyệt; tab CEO, Finance, Legal, HR, Approvals, Quality, Product, Marketing, CSKH, Ops, Sales.
- **KPI**: AR, doanh thu 30 ngày, DSO, thu/chi (`financeKpis`), headcount và turnover (`overview.hr`).
- **Ranh giới (đã enforce)**: `decideApproval` từ chối khi `requester === decider` kể cả CEO/Owner; audit log append-only (trigger chặn UPDATE/DELETE); `password_hash` chỉ Owner thấy.
- **Rủi ro**: Owner có `users.write` nhưng màn hình quản trị IAM chưa có trong frontend (xem GAP).

### B. CEO

- **Mục tiêu**: điều hành toàn doanh nghiệp, chịu trách nhiệm kết quả kinh doanh.
- **Nghiệp vụ có thật**: 52 quyền; dashboard điều hành dùng `executive.dashboard.read` (không dùng `finance.read`), báo cáo qua `executive.reports.read` (`GET /api/agent/brief`), duyệt cấp ceo theo `approval-matrix.json`.
- **Scope**: `all`.
- **Dashboard**: tab CEO (`CeoTab`: sales KPI, finance KPI, approvals, ops alerts, departments overview) + khối role dashboard.
- **KPI**: doanh thu đã duyệt 30 ngày, win-rate, retention, AR/DSO, approvals pending, stock thấp, SLA breach.
- **Ranh giới**: không tự duyệt đề xuất của mình; không đọc password hash.
- **Rủi ro**: CEO **không** có `products.read`, `sop.read`, `suppliers.read` trong contract hiện tại, nên một số tab module sẽ không hiện với CEO dù vai cao nhất về điều hành.

### C. COO

- **Mục tiêu**: vận hành liên tục, đúng tiến độ.
- **Nghiệp vụ có thật**: 34 quyền; đọc/ghi `orders`, `shipments`, `stock.write`, `po.write`, `purchase_orders.read`, `ops.alerts.read`, `suppliers.read`, `sop.read/write`, `qa.write`, `finance.read` (chỉ đọc).
- **Scope**: `all` (`scope_read`), phòng ban `ceo`.
- **Dashboard**: Ops alerts + Sales KPI + Phòng ban.
- **KPI**: SKU tồn thấp, shipments mở, SOP quá hạn (`overview.ops`).
- **Ranh giới**: **không** `payments.write`, `debts.write`, `expenses.write`, `approvals.decide`, `audit.read` → không ghi tiền, không duyệt, không xem audit.
- **Rủi ro**: COO không duyệt được gì (không có `approvals.decide`) dù là vai điều hành cấp cao; nếu nghiệp vụ yêu cầu COO duyệt, cần quyết định của chủ sản phẩm.

### D. CFO

- **Mục tiêu**: quản dòng tiền, ngân sách, chi phí, công nợ.
- **Nghiệp vụ có thật**: 19 quyền; `debts.write`, `payments.write`, `expenses.write`, `budgets.write`, `approvals.decide` (cấp cfo <200tr chi phí/PO), `audit.read`, `hr.read`.
- **Scope**: `dept` = finance.
- **Dashboard**: Tài chính + Chờ duyệt.
- **KPI**: AR, doanh thu 30d, DSO, thu, chi.
- **Ranh giới**: **không** `stock.write`, `shipments.write`, `orders.write` → không sửa kho/vận đơn/đơn.
- **Rủi ro**: `finance.kpis` tính trên dữ liệu **toàn công ty** (`financeKpis` không nhận user/scope), trong khi các route khác của CFO bị scope `dept`. Đây là bất đối xứng cần xác nhận: KPI tài chính tổng hợp toàn công ty cho CFO là chủ ý hay là lỗ hổng?

### E. DIRECTOR

- **Mục tiêu**: quản kết quả khối được giao.
- **Nghiệp vụ có thật**: 47 quyền; `approvals.decide` (cấp director), ghi được `orders`, `products`, `stock`, `shipments`, `sop`, `tickets`, `campaigns`, `employees.write`, `hr.read`, `finance.read`.
- **Scope**: `dept`; `dept` khai báo `multi` → phạm vi = phòng ban của user + cây con (`dept_subtree`), **fail-closed** nếu user không có `dept_code`.
- **Dashboard**: Phòng ban + Chờ duyệt.
- **KPI**: KPI khối theo `getOverview` (chỉ khối trong scope).
- **Ranh giới**: không `payments.write`, `debts.write`, `users.write`, `budgets.write`, `audit.read`.
- **Rủi ro**: không có khái niệm "khối" trong dữ liệu; scope thực tế là phòng ban + cây con, nên "Giám đốc khối" và "Trưởng phòng" khác nhau chủ yếu ở mapping phòng ban.

### F. MANAGER

- **Mục tiêu**: quản hoạt động phòng ban.
- **Nghiệp vụ có thật**: 45 quyền; duyệt <50tr, ghi theo phạm vi hầu hết module nghiệp vụ, `employees.write`, `hr.read`.
- **Scope**: `dept`, `multi` → phòng ban + cây con.
- **Dashboard**: Phòng ban + Chờ duyệt; tab CEO là home theo `ROLE_HOME_TAB`.
- **KPI**: `overview` có guard `canAccessDept`.
- **Ranh giới**: không `payments.write`, `debts.write`, `expenses.write`, `budgets.write`, `audit.read`, `users.write`.
- **Rủi ro**: `ROLE_HOME_TAB.manager = 'ceo'` và tab CEO cần `executive.dashboard.read` (manager **không** có) → `defaultTabFor` rơi về tab `role`. Hành vi đúng nhờ RBAC-02, nhưng mapping home tab đang không dùng được.

### G. LEADER

- **Mục tiêu**: giám sát nhóm.
- **Nghiệp vụ có thật**: 7 quyền: `approvals.decide/read/request`, `cskh.tickets.read/sla/csat`, `departments.overview.read`.
- **Scope**: `dept`, `multi`.
- **Dashboard**: Chờ duyệt + Phòng ban + Quá hạn SLA + CSAT.
- **KPI**: không có KPI riêng cho nhóm; chỉ overview phòng ban.
- **Ranh giới**: không ghi dữ liệu nghiệp vụ nào ngoài duyệt.
- **Rủi ro**: Leader không có `orders.read`/`hr.read`/`products.read` → gần như chỉ duyệt. Cần xác nhận đây là chủ ý (vai duyệt thuần túy) hay thiếu quyền.

### H. SALES

- **Mục tiêu**: tăng khách hàng và doanh thu.
- **Nghiệp vụ có thật**: 15 quyền; `leads.write`, `customers.write`, `quotes.write`, `orders.read/write`, `sales.*.read`, `products.read`, `shipments.read`, `chat.write`, `approvals.request`.
- **Scope**: `dept` = sales (sales có cây con sales+cskh+marketing).
- **Dashboard**: tab Sales (lead, đơn, khách, sản phẩm) + KPI kinh doanh; trong RoleDashboard: KPI, Báo giá, Hợp đồng.
- **KPI**: `revenue30d`, `orders30d`, `win_rate` (`GET /api/sales/kpi`), tính trong scope.
- **Ranh giới (đã enforce)**: không `payments.write`, `stock.write`, `approvals.decide`; `POST /api/orders` chỉ được gán đơn cho chính mình; hủy đơn đã có payment bị chặn ở state machine; `sales.js` ghi `resource_dept` khi tạo lead/quote/contract.
- **Rủi ro**: không có màn hình Quote/Contract dù API đã có; pipeline hiển thị lead thô, không có phễu theo stage.

### I. ACCOUNTANT

- **Mục tiêu**: ghi nhận nghiệp vụ kế toán chính xác, kiểm tra được.
- **Nghiệp vụ có thật**: 10 quyền; `payments.write` (`POST /api/payments`, import CSV, reconcile, allocate), `debts.write`, `expenses.write`, `finance.read`, `orders.read` (chỉ đọc), `sales.customers.read`, `sales.contracts.read`, `approvals.read/request`.
- **Scope**: `dept` = finance.
- **Dashboard**: Tài chính + Chờ duyệt.
- **KPI**: AR/DSO/thu/chi; đối soát qua `POST /api/reconcile/run`.
- **Ranh giới (đã enforce)**: không `stock.write`, `shipments.write`, `orders.write`, `approvals.decide`, `audit.read`; `payments` append-only (trigger chặn UPDATE/DELETE); không tự duyệt chi phí mình tạo.
- **Rủi ro**: `GET /api/unallocated-payments` đọc toàn bộ bảng rồi chỉ set header `X-Scope-Depts` mà **không lọc** theo scope (khác với các route khác) → cần xử lý (xem GAP).

### J. WAREHOUSE

- **Mục tiêu**: số lượng trong hệ thống khớp thực tế.
- **Nghiệp vụ có thật**: 14 quyền; `stock.write`, `shipments.read/write`, `products.read/write`, `qa.write`, `sop.read`, `purchase_orders.read`, `suppliers.read`, `ops.alerts.read`, `departments.overview.read`, `orders.read`, `approvals.request`.
- **Scope**: `dept` = supply.
- **Dashboard**: Cảnh báo kho + Sản phẩm + Đơn mua hàng + Vận chuyển.
- **KPI**: SKU tồn thấp (`/api/ops/alerts` — tính tồn theo `stock_moves` trong scope).
- **Ranh giới (đã enforce)**: không tạo đơn/thanh toán/công nợ/duyệt; nhận PO phải qua `assertBusinessScope` và PO đã duyệt (test `p2p1`).
- **Rủi ro**: `GET /api/products` trả toàn bộ catalog cho mọi vai có `products.read` (có chủ ý, "chính sách"), gồm cả `cost` (giá vốn) — cần xác nhận warehouse/sales/cskh có được thấy `cost`.

### K. CSKH

- **Mục tiêu**: giải quyết yêu cầu khách đúng SLA, tăng hài lòng.
- **Nghiệp vụ có thật**: 10 quyền; `tickets.write` (tạo/sửa ticket, ghi rating), `chat.write`, `cskh.tickets/sla/csat.read`, `orders.read`, `products.read`, `sales.customers.read`, `approvals.request`.
- **Scope**: `dept` = cskh.
- **Dashboard**: tab CSKH (ticket, sla, csat, chat); RoleDashboard: Ticket, SLA, CSAT.
- **KPI**: SLA breach (`v_sla_breach`), CSAT trung bình (`ratings`), FCR (`overview.cskh`).
- **Ranh giới (đã enforce)**: không xem lương (`hr.read` không có), không `finance.read`, không `payments.write`, không `stock.write`.
- **Rủi ro**: ticket được gán `resource_dept` theo khách (fallback cskh); nếu khách thuộc sales thì ticket rơi vào phòng sales và CSKH có thể **không thấy** ticket của khách đó (chỉ thấy khi thuộc cây con cskh). Đây là hệ quả scope chứ không phải bypass, nhưng ảnh hưởng vận hành.

### L. HR

- **Mục tiêu**: quản vòng đời nhân sự và dữ liệu nhân viên.
- **Nghiệp vụ có thật**: 7 quyền; `hr.read` (scope `all` — xem toàn công ty), `employees.write`, `users.unlock`, `approvals.read/request`, `departments.overview.read`, `attendance.checkin`.
- **Scope**: `all` cho dữ liệu hành chính; được thấy `salary_base` (field_filter).
- **Dashboard**: tab HR (employees, checkin/out, today, payroll-preview); RoleDashboard: Hôm nay, Phòng ban, Chờ duyệt.
- **KPI**: headcount, turnover 30 ngày, present today.
- **Ranh giới (đã enforce)**: không `users.write` (không đổi role/khoá/đặt lại mật khẩu), không đọc `refresh_tokens`, không `payments.write`.
- **Rủi ro**: HR có `scope_read=all` cho nhân sự nhưng `enforceDept` vẫn chặn tạo nhân sự ngoài phòng ban (scope `hr`) → "xem toàn công ty" nhưng "chỉ tạo trong hr". Cần xác nhận chủ ý.

### M. LEGAL

- **Mục tiêu**: kiểm soát rủi ro pháp lý, hợp đồng, tuân thủ.
- **Nghiệp vụ có thật**: 7 quyền; `approvals.decide` (chỉ bước `legal` theo `canDecide`), `approvals.read/request`, `audit.read`, `risks.read`, `sales.contracts.read`.
- **Scope**: `dept` = legal.
- **Dashboard**: tab Legal (risks + audit); RoleDashboard: Rủi ro, Hợp đồng, Nhật ký kiểm toán.
- **KPI**: contracts pending, risks open (`overview.legal`).
- **Ranh giới (đã enforce)**: `canDecide` trả `deciderLevel === 'legal'` khi bước là legal → Legal không duyệt thay bước tài chính/CEO; không `payments.write`, `stock.write`.
- **Rủi ro**: `risks.write` **không** cấp cho `legal` (chỉ manager/director/ceo/owner) → Legal chỉ đọc rủi ro, không tạo được; trong khi route `POST /api/risks` gán `resource_dept='legal'`.

### N. STAFF

- **Mục tiêu**: hoàn thành công việc cá nhân, đúng quy trình.
- **Nghiệp vụ có thật**: 5 quyền; `attendance.checkin`, `qa.write`, `it.write`, `sop.read`, `approvals.request`.
- **Scope**: `own`, `multi` → fail-closed nếu không có phòng ban.
- **Dashboard**: khối "Đề xuất của tôi" (`/api/approvals/mine` sau thay đổi hôm nay).
- **KPI**: không có KPI cá nhân (chưa có endpoint năng suất cá nhân).
- **Ranh giới (đã enforce)**: không `hr.read`, `finance.read`, `orders.write`, `payments.write`, `users.write`, `audit.read`; `GET /api/employees` không mở cho staff.
- **Rủi ro**: `staff` không có `orders.read`/`products.read` nên không xem được đơn nào; `it.write` cho phép tạo sự cố IT nhưng cũng **sửa** sự cố bất kỳ (route PATCH chỉ kiểm tra permission + scope `it`).

### O–R. MARKETING / IT / QA / PRODUCT (tên phòng ban)

- **Thực tế**: không đăng nhập được bằng role này. Workspace của họ là tab module tương ứng (`MarketingTab`, `ItTab`, `QaTab`, `ProductTab`) gated bởi quyền của vai thật (`sales`, `staff`, `manager`...). `RoleDashboard` có khối cho từng tên này nhưng không thể mở vì không có tài khoản nào mang role đó.
- **Nghiệp vụ module**: campaign + ROI; incident + health; QA check + SOP; product feature.
- **Ranh giới đã enforce**: các module này dùng permission riêng (`marketing.*`, `it.*`, `qa.*`, `product.features.read`) chứ không dùng `orders.read`.
- **Rủi ro**: nếu công ty cần IT chỉ thấy dữ liệu IT, hiện phải chấp nhận `staff` (thấy QA/SOP/IT) hoặc `manager` (thấy nhiều hơn).

---

## 3. Luồng dữ liệu chuẩn (đã kiểm chứng bằng code)

```
USER → users.role → roles-permissions.json[matrix] → requirePerm/requireScoped
     → resolveScope(user) → resource_dept (JOIN / assertBusinessScope)
     → route → service (tx) → PostgreSQL → state machine → audit_log → overview/KPI
```

Bằng chứng: `backend/src/common/auth.js` (`requirePerm`), `backend/src/common/scope.js`
(`resolveScope`, `scopedList`, `assertBusinessScope`, `requireScoped`), `resource_dept`
migration `005_dept_scope`, backfill `006`/`010`.

---

## 4. Ma trận đi kèm

| File | Nội dung | Số dòng |
|---|---|---|
| `ROLE_PERMISSION_MATRIX.csv` | 55 permission × 18 vai + vai nào gán được cho tài khoản | 55 |
| `ROLE_BUSINESS_WORKFLOW_MATRIX.csv` | 70 hành động nghiệp vụ theo workflow | 70 |
| `ROLE_API_COVERAGE.csv` | 99 route: permission, scope, UI, test | 99 |
| `ROLE_DASHBOARD_COVERAGE.csv` | 18 vai: khối dashboard, API, KPI, trạng thái | 18 |
| `ROLE_SECURITY_TEST_MATRIX.csv` | 256 test case trong suite mặc định (60 negative có assert từ chối thật, 196 positive) | 256 |
