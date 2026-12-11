# BUSINESS PROCESS GAP REPORT

> Mỗi mục nêu: hiện trạng (bằng chứng file:line) · ảnh hưởng · khuyến nghị · trạng thái.
> Trạng thái `FIXED TODAY` = đã sửa trong phiên làm việc này (có test).
> `OPEN` = cần người có thẩm quyền quyết định (không tự đổi chính sách).
>
> Tổng: 12 mục · **3 FIXED TODAY** (G-02, G-06 một phần) · **8 OPEN** · **1 OK** (G-11, đã có kiểm soát).

---

## G-01 · Role `marketing`/`it`/`qa`/`product` không thể gán cho tài khoản · OPEN

- **Hiện trạng**: `users.role` CHECK chỉ nhận 14 giá trị (`backend/src/db/migrations/001_init.postgres.sql:16`,
  `backend/src/common/auth.js:513`, `backend/src/db/migrations/legacy-sqlite/001_init.sql:23`).
  Nhưng contract vẫn liệt kê 4 role này (`docs/contract/roles-permissions.json`) và frontend vẫn có tab riêng.
  `role-mapping.js` map `marketing→sales`, `it→staff`, `qa→staff`, `product→staff`.
- **Ảnh hưởng**: nhân sự IT dùng `staff` (có `qa.write` + `it.write` + `sop.read`), tức là IT có quyền QA
  và ngược lại. Marketing dùng `sales` (có `quotes.write`, `orders.write`). Không tách quyền được ở mức vai.
- **Dữ liệu thật**: 0 tài khoản mang 4 role này (không thể, do CHECK).
- **Khuyến nghị**: hoặc (a) mở rộng CHECK + `VALID_ROLES` + `enums.roles` để 4 role thành vai thật,
  hoặc (b) giữ 14 vai và chuyển 4 phòng ban này sang cơ chế `dept_code` (đã là nguồn thật của scope) rồi
  bỏ tên role khỏi contract. Đây là quyết định sản phẩm, không phải lỗi kỹ thuật.

---

## G-02 · Hàng chờ duyệt của `staff` bị 403 (dashboard "Đề xuất của tôi" biến mất) · FIXED TODAY

- **Hiện trạng trước**: `staff` có `approvals.request` nhưng **không** có `approvals.read`.
  Khối dashboard gọi `GET /api/approvals?limit=50` → 403 → khối bị ẩn
  (`frontend/src/tabs/RoleDashboard.jsx`, `backend/src/common/auth.js:652`).
  Chuông thông báo (`frontend/src/components/shell.jsx`) cũng gọi cùng endpoint và nuốt lỗi.
- **Ảnh hưởng**: nhân viên không xem lại được đề xuất của chính mình → không biết mình đã gửi gì, trạng thái ra sao.
- **Đã sửa**: thêm `GET /api/approvals/mine` (`backend/src/routes/gov-min.js`) chỉ trả `requester = user.id`,
  không mở rộng quyền đọc phòng ban; FE dùng endpoint này khi không có `approvals.read`
  (`frontend/src/tabs/RoleDashboard.jsx`, `frontend/src/components/shell.jsx`, `frontend/src/App.jsx`).
  Test: `backend/tests/role-approvals-mine.test.js` (3 case: xem của mình · không thấy của người khác ·
  không mở rộng sang `/api/approvals`) → pass.

---

## G-03 · `GET /api/unallocated-payments` không lọc theo scope · OPEN

- **Hiện trạng**: `backend/src/routes/finance.js:289-297` đọc toàn bộ bảng và chỉ set header
  `X-Scope-Depts`, **không** lọc row theo scope. Bảng `unallocated_payments` không có trong
  `DEPT_RULES` (`backend/src/common/scope.js`) và không có trong `resource_dept` backfill.
- **Ảnh hưởng**: kế toán của một phòng ban thấy tiền chờ phân bổ của mọi phòng ban khác (số tiền, `bank_ref`,
  `order_id`). Đây là rò rỉ dữ liệu tài chính giữa phòng ban (không phải leo thang quyền ghi).
- **Khuyến nghị**: gán `unallocated_payments` về phòng ban qua `order_id` (hoặc fallback `finance`) khi webhook
  tạo bản ghi, rồi dùng `scopedList` cho route đọc. Cũng cần backfill dữ liệu cũ.
- **Trạng thái**: `OPEN` (đụng migration + webhook + scope, cần chủ sản phẩm xác nhận có nên giới hạn hay
  kế toán được xem toàn công ty).

---

## G-04 · `resource_dept` không phủ 100% bảng nghiệp vụ · OPEN

- **Hiện trạng**: `resource_dept` có dòng cho các bảng chính, nhưng các bảng sau không được ghi scope khi tạo:
  `transactions`, `reminder_log`, `unallocated_payments`, `payments` (chỉ suy qua `order_id`).
  Route `POST /api/transactions` (`finance.js:26`) chỉ có `requirePerm`, không assert scope.
- **Ảnh hưởng**: `GET /api/reminders` gọi `scopedList('reminder_log')` → row không có `resource_dept`
  nên bị ẩn với vai không phải toàn cục (fail-closed, không rò rỉ, nhưng mất dữ liệu). Riêng
  `/api/unallocated-payments` là rò rỉ (xem G-03).
- **Khuyến nghị**: quyết định `transactions`/`reminder_log` là dữ liệu phòng ban hay toàn công ty;
  nếu phòng ban, ghi `resource_dept` trong cùng transaction và thêm backfill migration.

---

## G-05 · KPI tài chính trả dữ liệu toàn công ty cho vai bị scope · OPEN

- **Hiện trạng**: `GET /api/finance/kpis` (`backend/src/routes/finance.js:231`) chỉ có `requirePerm('finance.read')`
  và gọi `financeService.financeKpis(null)` — hàm này không nhận user/scope
  (`backend/src/modules/finance/service.js:354`). Trong khi `GET /api/budgets`, `/reminders`, `/transactions`
  đều bị scope.
- **Ảnh hưởng**: CFO/accountant phòng finance thấy AR/DSO/thu/chi của toàn công ty. Thông thường đây là
  chủ ý cho tài chính, nhưng `finance.read` còn cấp cho `coo`/`director`/`manager`, nên cần xác nhận.
- **Khuyến nghị**: nếu chỉ giữ cho vai tài chính, ghi rõ trong contract (`role_scopes.finance.scope_read='all'`
  cho KPI) thay vì để ngầm hiểu.

---

## G-06 · Dashboard của vai mỏng · FIXED TODAY (một phần)

- **Hiện trạng trước** (`docs/audit/ROLE_DASHBOARD_COVERAGE.csv`): cả 14 vai gán được đều có khối trong
  `RoleDashboard`, nhưng nhiều vai chỉ có 1 khối: `sales`, `cskh`, `hr`, `legal`, `staff`; `leader` chỉ 2 khối.
  Tệ hơn: nhiều khối **có gọi API nhưng luôn rỗng** vì renderer chỉ hiểu object tổng hợp, trong khi API trả mảng.
- **Đã sửa**: renderer hiểu cả mảng (dựng bảng từ khoá thật của dữ liệu) lẫn object (thẻ KPI)
  (`frontend/src/tabs/RoleDashboard.jsx`), và bổ sung khối theo quyền thật:
  cskh (Ticket, SLA, CSAT) · hr (Hôm nay, Phòng ban, Chờ duyệt) · legal (Rủi ro, Hợp đồng, Audit) ·
  sales (KPI, Báo giá, Hợp đồng) · warehouse (Cảnh báo, Sản phẩm, PO, Vận chuyển) ·
  leader (Duyệt, Phòng ban, SLA, CSAT) · marketing (Chiến dịch, Leads) · it (Sự cố, Sức khỏe).
  Test: `frontend/src/roleDashboard.test.jsx` (4 case, đã kiểm chứng ngược: bỏ nhánh mảng → 3 case đỏ).
- **Còn lại**: `staff` vẫn chỉ 1 khối (đúng theo quyền: staff có `it.write`, `qa.write`, `sop.read` nhưng
  không có quyền ĐỌC danh sách tương ứng) → xem G-09.

---

## G-07 · API có nhưng không có màn hình (UI) · OPEN

Xem `docs/audit/ROLE_API_COVERAGE.csv`, các route không có UI trực tiếp, đáng chú ý:
`/api/quotes`, `/api/contracts`, `/api/contracts/:id/submit-approval`, `/api/recruitments` (POST),
`/api/trainings` (POST), `/api/agent/brief`, `/api/finance/cashflow`, `/api/users/:id/unlock`,
`/api/auth/users/:id/role|lock|reset-password`.
Ngoài ra các route sau có API nhưng **không màn hình nào gọi**: `/api/suppliers`, `/api/sop-tasks`,
`/api/expenses`, `/api/budgets`, `/api/reminders`.
- **Ảnh hưởng**: nghiệp vụ hợp đồng/báo giá/SOP/tuyển dụng/ngân sách chỉ dùng được qua API, không qua UI.
  Trong `ROLE_BUSINESS_WORKFLOW_MATRIX.csv`: **57/70** hành động có UI gọi API, **13** chỉ có API.
- **Khuyến nghị**: ưu tiên Hợp đồng + Báo giá (chặn luồng order → contract), sau đó Budget/SOP.

---

## G-08 · Không có KPI cá nhân/đội cho `staff` và `leader` · OPEN

- **Hiện trạng**: không có endpoint năng suất cá nhân; `leader` không có KPI riêng (`ROLE_DASHBOARD_COVERAGE.csv`).
- **Khuyến nghị**: định nghĩa metric (ticket resolved/CSAT/SLA cho CSKH; QA pass-rate cho QA; MTTR cho IT)
  trước khi thêm API, để không tạo KPI "trang trí".

---

## G-09 · Tab "Quality" chỉ có ở menu nhưng không phải module của vai QA thật · OPEN

- **Hiện trạng**: `canSeeTab` cho tab QA khi có `qa.checks.read`; vai thật cho phòng QA là `staff`
  (có `qa.write` nhưng **không** có `qa.checks.read` trong contract) → staff không thấy tab QA.
  `ROLE_HOME_TAB.staff = 'qa'` nhưng `defaultTabFor` rơi về `role` (RBAC-02 đúng).
- **Ảnh hưởng**: nhân viên QA mặc định không vào được tab QA. Dashboard `qa` có khối `/api/qa-checks`
  nhưng vai `qa` không gán được cho tài khoản (G-01), còn `staff` (vai thật của phòng QA) không có quyền đọc.
- **Khuyến nghị**: thêm `qa.checks.read` cho `staff` (hoặc tách vai QA riêng như G-01).

---

## G-10 · `products.cost` hiển thị cho mọi vai có `products.read` · OPEN

- **Hiện trạng**: `GET /api/products` (`backend/src/routes/supply.js:16-21`) trả `SELECT p.*` gồm `cost`;
  `products.read` cấp cho `sales`, `cskh`, `warehouse`, `coo`, `director`, `manager`, `ceo`, `owner`.
  Không áp dụng `field_filter` cho bảng này.
- **Ảnh hưởng**: sales/cskh thấy giá vốn sản phẩm.
- **Khuyến nghị**: nếu giá vốn là thông tin hạn chế, thêm `field_filter.products.cost` trong contract và lọc
  ở route (cùng cơ chế `filterEmployeeRow` cho `salary_base`).

---

## G-11 · Hạn mức duyệt phụ thuộc cấu hình, không phải vai · OK (đã có kiểm soát)

- **Hiện trạng**: `approval-matrix.json` quyết định cấp duyệt theo số tiền; `canDecide` chặn sai cấp;
  `decideApproval` chặn tự duyệt (`requester === decider` → 403, kể cả CEO).
- **Đánh giá**: đây là kiểm soát tốt (đã có test `appr1`, `appr2`). Không phải gap; ghi lại để đối chiếu.

---

## G-12 · `receivePO` lần 2: idempotent (200) hay 409? · OPEN

- **Hiện trạng**: `backend/src/modules/supply/service.js:240-242` trả `{ status:'received', deduped:true }`
  khi PO đã received. Test `backend/tests/regression/a7-receive-po-twice.test.js` kỳ vọng **409**.
- **Dữ liệu đo được** (probe thật trên `bizops_test`): tồn kho trước/giữa/sau `2622 → 2632 → 2632`
  (delta lần 2 = 0), công nợ `1` dòng `2.000.000đ`. **Không có lỗi nhân đôi dữ liệu.**
- **Đánh giá**: bất biến nghiệp vụ (không nhân đôi kho/công nợ) đang ĐÚNG. Chỉ khác nhau về mã phản hồi.
- **Khuyến nghị**: chọn 1 trong 2 và sửa phía còn lại: (a) giữ 200 idempotent (thân thiện retry sau lỗi mạng),
  sửa test; (b) trả 409 (rõ ràng hơn cho người dùng), sửa service. Đây là quyết định API, không phải lỗi bảo mật.
