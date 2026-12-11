# ROLE IMPLEMENTATION FINAL REPORT

> BizOps AI v11.1.0 · PostgreSQL-only · báo cáo dựa trên code và test thật của repository.
> Số liệu sinh từ `backend/scripts/gen-audit-matrices.cjs` (đọc contract + route + test), không nhập tay.

---

## 1. Thay đổi trong phiên này

| # | Thay đổi | File | Vì sao |
|---|---|---|---|
| 1 | Thêm `GET /api/approvals/mine` | `backend/src/routes/gov-min.js` | `staff` có `approvals.request` nhưng không có `approvals.read` → dashboard "Đề xuất của tôi" và chuông thông báo nhận 403 và biến mất |
| 2 | Tách hàm `enrichApprovals` dùng chung | `backend/src/routes/gov-min.js` | Không lặp logic enrich (ref_code/ref_amount/requester) giữa 2 route |
| 3 | Dashboard `staff` dùng `/api/approvals/mine` | `frontend/src/tabs/RoleDashboard.jsx` | Khối không còn bị 403 |
| 4 | Chuông thông báo chọn endpoint theo quyền | `frontend/src/components/shell.jsx`, `frontend/src/App.jsx` | Không gọi endpoint chắc chắn 403 |
| 5 | Thêm test | `backend/tests/role-approvals-mine.test.js` | Chứng minh: xem được của mình · không thấy của người khác · không mở rộng sang `/api/approvals` |
| 6 | Cập nhật contract | `docs/contract/openapi.yaml`, `docs/contract/traceability.csv` (+2 bản sao backend/agent_svc) | Giữ 3 bản contract đồng nhất (verify bắt buộc) |
| 7 | Tạo tài liệu audit | `docs/audit/*` | 8 deliverable yêu cầu |
| 8 | Sửa test B1 (parse `locked_until`) | `backend/tests/regression/b1-account-lock.test.js` | Test đỏ giả do driver trả `Date`; sản phẩm khóa đúng 15 phút (đo bằng probe) |
| 9 | Thêm gate `ROLE-AUDIT` vào verify | `backend/scripts/verify.js` | Tài liệu audit không được lệch contract/code (đã từng lệch: parser sai báo "sales/cskh/hr/legal không có dashboard") |
| 10 | Script sinh ma trận nằm trong repo | `backend/scripts/gen-audit-matrices.cjs` | Tái lập được số liệu audit, không phụ thuộc thư mục tạm |
| 11 | Sửa renderer dashboard theo vai | `frontend/src/tabs/RoleDashboard.jsx` | LỖI THẬT: khối nào API trả **mảng** (`qa-checks`, `products`, `it-incidents`, `risks`, `campaigns`, `cskh tickets`) luôn hiện "Chưa có dữ liệu" vì renderer chỉ hiểu object tổng hợp |
| 12 | Sửa tiêu đề cột bảng trong dashboard | `frontend/src/tabs/RoleDashboard.jsx` | LỖI THẬT: cột truyền `label` nhưng `DataTable` đọc `head` → mọi bảng trong dashboard có tiêu đề cột TRỐNG |
| 12 | Bổ sung khối dashboard theo quyền thật từng vai | `frontend/src/tabs/RoleDashboard.jsx` | G-06: cskh (SLA+CSAT), hr (hôm nay+duyệt), legal (hợp đồng+audit), sales (báo giá+hợp đồng), warehouse (PO+vận chuyển), leader (SLA+CSAT), marketing (leads) |
| 13 | Thêm test dashboard theo vai | `frontend/src/roleDashboard.test.jsx` | 4 case: mảng → bảng + tiêu đề cột · 403 → ẩn khối · vai không có khối · object → KPI. Đã kiểm chứng ngược: bỏ nhánh mảng → 3 case đỏ; đổi `head` về `label` → 1 case đỏ |

**Không thay đổi** chính sách phân quyền: không thêm/bớt permission nào trong `roles-permissions.json`.

---

## 2. Kết quả kiểm chứng

| Kiểm chứng | Kết quả |
|---|---|
| `node backend/scripts/verify.js` | **ALL PASS (990 asserts)** |
| Backend test suite (`PG_DB=bizops_test`, `npm test`) | **256 test · 256 pass · 0 fail** |
| Frontend `vitest` (10 file / 69 test) | **69 passed** |
| Frontend `vite build` | **OK** (index 189.78 kB, lazy tab chunk tách riêng) |
| Contract sync (3 bản `roles-permissions.json`, `openapi.yaml`, `traceability.csv`) | **giống hệt** (hash khớp) |

### 2.1 Backend suite

Chạy trên database test riêng `bizops_test` (không dùng DB dev `bizops` để tránh dữ liệu lệch).

| Phạm vi | Kết quả |
|---|---|
| `node --test tests/` (gồm cả `tests/regression/`) | **268 test · 267 pass · 1 fail** (`a7`, xem 2.1) |
| Suite mặc định `npm test` (bỏ `tests/regression/` theo thiết kế) | **256 test · 256 pass** (253 cũ + 3 mới) |
| `tests/regression/` (chạy riêng bằng `npm run test:regression`, được phép đỏ) | 12 test · 11 pass · 1 đỏ (`a7`) |

Test đỏ còn lại trong `tests/regression/` (suite "đỏ theo thiết kế", đã bị loại khỏi `npm test`):

1. **`b1-account-lock.test.js`** — ĐÃ SỬA: test ĐỎ GIẢ vì `locked_until` là `TIMESTAMPTZ` nên driver trả
   JS `Date`, trong khi test parse như chuỗi `'YYYY-MM-DD HH:mm:ss'` → `NaN`. Đo thật bằng probe: khóa đúng
   **14.9999 phút**. Đã sửa cách parse trong test (nhận cả `Date` và chuỗi, đúng múi giờ VN) → pass.
   Không đổi code sản phẩm vì sản phẩm đúng.
2. **`a7-receive-po-twice.test.js`** — CÒN ĐỎ (cố ý): test kỳ vọng `receivePO` lần 2 ném **409**, nhưng code
   hiện tại **dedupe** và trả `{ status:'received', deduped:true }`. Probe xác nhận bất biến quan trọng vẫn đúng:
   tồn kho không đổi (delta 0), chỉ **1** công nợ phải trả 2.000.000đ. Tức là không có lỗi nhân đôi dữ liệu;
   chỉ khác nhau giữa "idempotent 200" và "409 conflict". Cần người quyết định chọn hành vi nào
   (`OPEN` — không tự đổi để tránh phá đường retry sau lỗi mạng).

---

## 3. Bức tranh hiện tại

### 3.1 Số liệu

- Role gán được cho tài khoản: **14** (contract/frontend nhắc **18** tên).
- Permission trong contract: **55**.
- Route đã parse: **99**.
  - **57** có `requireScoped` (middleware scope).
  - **11** có assert scope trong handler (assertBusinessScope/ResourceScope/enforceDept/scopedList/scopeFilter/resolveScope).
  - **23** chỉ `requirePerm` (phần lớn là mutation tạo mới, hoặc route IAM/attendance/KPI — xem GAP).
  - **8** chỉ cần đăng nhập (auth).
- Test case backend: **268** (gồm 12 test regression, 2 đỏ theo thiết kế); frontend: **65**;
  E2E RBAC (Playwright): `frontend/e2e/rbac.spec.js`.

### 3.2 Điểm mạnh (đã kiểm chứng bằng code)

- **Fail-closed**: `scopeFilter` loại row thiếu `dept_code`; `resolveScope` trả `denied` khi vai `multi`
  không có phòng ban; `enforceDept` từ chối `null` (`backend/src/common/scope.js`).
- **Chống IDOR**: mọi route thao tác theo `:id` đều `assertBusinessScope` trên `resource_dept`
  (vd `finance.js:174` cho công nợ, `supply.js:136` cho PO).
- **Chống tự duyệt**: `decideApproval` chặn `requester === decider` cho mọi vai, kể cả CEO/owner.
- **Tách nhiệm vụ (SoD)**: accountant ghi tiền nhưng không duyệt chi phí mình tạo; warehouse không tạo
  đơn/thanh toán; payments append-only bằng trigger.
- **Field filter**: `salary_base` chỉ cho vai được phép; `password_hash` chỉ owner.
- **Audit bất biến**: trigger chặn UPDATE/DELETE trên `audit_log`; audit ghi cùng transaction với dữ liệu.

### 3.3 Điểm yếu còn lại

Xem `docs/audit/BUSINESS_PROCESS_GAP_REPORT.md`: 12 mục, trong đó 1 đã sửa hôm nay
(`/api/approvals/mine`), các mục còn lại cần quyết định của chủ sản phẩm.

Ba mục ưu tiên cao nhất:
1. **G-03**: `GET /api/unallocated-payments` không lọc scope → kế toán thấy tiền chờ phân bổ của mọi phòng ban.
2. **G-01**: 4 phòng ban (marketing/it/qa/product) không có vai tài khoản riêng → IT dùng chung quyền với QA/staff.
3. **G-05**: KPI tài chính không bị scope dù các route tài chính khác bị scope.

---

## 4. Ma trận role → workflow → API → dashboard

| Role | Workflow chính | API chính | Dashboard | Trạng thái |
|---|---|---|---|---|
| owner | toàn bộ + IAM + audit | 99 route | 3 khối | IMPLEMENTED_AND_VERIFIED |
| ceo | điều hành, duyệt | executive + toàn bộ | 3 khối | IMPLEMENTED_AND_VERIFIED |
| coo | vận hành, kho, mua | ops/supply | 3 khối | IMPLEMENTED_AND_VERIFIED |
| cfo | tài chính, duyệt cfo | finance | 2 khối | IMPLEMENTED_AND_VERIFIED |
| director | khối, duyệt director | nhiều | 2 khối | IMPLEMENTED_AND_VERIFIED |
| manager | phòng ban, duyệt manager | nhiều | 2 khối | IMPLEMENTED_AND_VERIFIED |
| leader | duyệt nhóm | approvals, cskh read | 4 khối (duyệt, phòng ban, SLA, CSAT) | IMPLEMENTED_AND_VERIFIED |
| sales | lead → đơn | sales | 3 khối (KPI, báo giá, hợp đồng) | IMPLEMENTED_AND_VERIFIED |
| accountant | công nợ, thanh toán | finance | 2 khối | IMPLEMENTED_AND_VERIFIED |
| warehouse | tồn kho, vận đơn | supply | 4 khối (cảnh báo, sản phẩm, PO, vận chuyển) | IMPLEMENTED_AND_VERIFIED |
| cskh | ticket, SLA | helpdesk | 3 khối (ticket, SLA, CSAT) | IMPLEMENTED_AND_VERIFIED |
| hr | nhân sự, chấm công | hr | 3 khối (hôm nay, phòng ban, duyệt) | IMPLEMENTED_AND_VERIFIED |
| legal | hợp đồng, rủi ro, audit | overview/legal | 3 khối (rủi ro, hợp đồng, audit) | IMPLEMENTED_AND_VERIFIED |
| staff | việc của tôi | approvals/mine, QA, IT, SOP | 1 khối | IMPLEMENTED_AND_VERIFIED |
| marketing/it/qa/product | — (tên phòng ban) | có khối nhưng không đăng nhập được | 1 khối mỗi vai | NOT_REACHABLE_ROLE_NOT_ASSIGNABLE (xem G-01) |

Chi tiết từng dòng: `ROLE_DASHBOARD_COVERAGE.csv`, `ROLE_BUSINESS_WORKFLOW_MATRIX.csv`.

---

## 5. Khuyến nghị thứ tự thực hiện

1. Giới hạn scope cho `unallocated_payments` (G-03) + backfill `resource_dept` (G-04).
2. Quyết định mô hình vai cho marketing/it/qa/product (G-01) rồi cập nhật CHECK + contract + enums.
3. Làm rõ chính sách KPI tài chính (G-05) và `products.cost` (G-10).
4. Bổ sung khối dashboard còn mỏng cho cskh/hr/legal/leader (G-06) và màn hình Quote/Contract (G-07).
5. Định nghĩa KPI cá nhân cho staff/leader (G-08) trước khi thêm API.

---

## 6. Cách tái lập

```powershell
# Contract + toàn bộ gate tĩnh
node backend/scripts/verify.js

# Backend tests (PostgreSQL test DB riêng)
$env:PG_DB='bizops_test'; cd backend; node --test tests/

# Frontend
cd frontend; npx vitest run; npx vite build

# Sinh lại các ma trận audit (từ thư mục backend)
cd backend; node scripts/gen-audit-matrices.cjs
```
