# RBAC DEEP RE-ENGINEERING REPORT

**Repository:** thuanAlex30/AI_Agent_Company · **Branch:** main
**Audited at:** b26ccf3 · **Ngày:** 2026-12-11
**Trạng thái tổng thể: `NOT READY`** (xem mục 10)

---

## 1. Root cause

Hệ thống phân quyền backend (`requirePerm` + `requireScoped` + `resolveScope`) vận hành đúng:
98 route, mọi router đều có `authenticate`, scope fail-closed, có log RBAC 403.

Lỗ hổng nằm ở **frontend và độ thô của ma trận permission**:

1. `canSeeTab()` trong `frontend/src/App.jsx` có bypass cứng:
   `if (role === 'owner' || role === 'ceo') return true;`
   → tài khoản owner/ceo thấy mọi module bất kể contract cấp quyền gì.
2. `defaultTabFor()` fallback `'ceo'` → user không có quyền vẫn vào Dashboard CEO.
3. Tab khởi tạo `useState('ceo')` → Dashboard CEO render trước khi `/api/auth/me` hoàn tất.
4. `GROUPS` dùng chung `orders.read` cho 7 module không liên quan
   (Sales, Marketing, CSKH, Ops/Kho, Product, QA, IT).
5. `filterEmployeeRow()` chỉ xoá `salary_base` nhưng để lại `payroll_preview`
   (số lương dẫn xuất) → rò rỉ dữ liệu lương.

## 2. Lỗi trước khi sửa

| ID | File / function | Line | Tác động |
|---|---|---|---|
| RBAC-01 | `frontend/src/App.jsx` `canSeeTab` | 69 | Owner/CEO bypass toàn bộ permission |
| RBAC-02 | `App.jsx` `defaultTabFor` | 78 | Fallback Dashboard CEO khi không có quyền |
| RBAC-03 | `App.jsx` `useState('ceo')` | 90 | Render Dashboard CEO trước khi auth xong |
| RBAC-04 | `App.jsx` render | ~240 | Không có loading state khi chờ auth |
| RBAC-05 | `App.jsx` `TAB_VIEW[tab] \|\| CeoTab` | 273 | Không có tab hợp lệ vẫn render CEO |
| RBAC-06 | `App.jsx` `GROUPS` | 28-59 | 1 permission mở 7 module |
| RBAC-07 | `App.jsx` `defaultTabFor` | 78 | Warehouse/HR/IT rơi vào tab đầu menu |
| SEC-FIELDS | `backend/src/common/auth.js` `filterEmployeeRow` | 640 | Lộ lương qua `payroll_preview` |

## 3. File đã sửa

**Frontend**
- `frontend/src/App.jsx` — bỏ bypass role, bỏ fallback CEO, thêm loading state, trang 403,
  `ROLE_HOME_TAB`, tách permission theo module.
- `frontend/src/App.test.jsx` — cập nhật test mã hoá hành vi lỗi + thêm test chính sách đúng.
- `frontend/src/phase5.test.jsx` — cập nhật test `defaultTabFor`.

**Backend**
- `backend/src/common/auth.js` — `filterEmployeeRow` xoá thêm `payroll_preview`, `gross`.
- `backend/src/routes/helpdesk.js`, `marketing.js`, `overview.js`, `supply.js` — dùng permission riêng.
- `backend/tests/field-level-salary.test.js` — test mới.

**Contract (3 bản đồng bộ)**
- `docs/contract/roles-permissions.json` · `backend/docs/...` · `agent_svc/docs/...`
  (thêm `cskh.tickets.read`, `marketing.campaigns.read`, `it.incidents.read`,
  `product.features.read`, `qa.checks.read`)
- `docs/contract/traceability.csv` (+ 2 bản sao) — khai báo `field-level-salary.test.js`.

**Script hỗ trợ**
- `backend/scripts/split-module-permissions.cjs` (có dry-run).

## 4. Ma trận role-permission

36 permission. Bảng đầy đủ: `docs/contract/roles-permissions.json` (nguồn duy nhất, 3 bản giống hệt).

| Role | Quyền đặc trưng |
|---|---|
| owner | 30 quyền + toàn bộ quản trị |
| ceo | điều hành toàn công ty, KHÔNG mặc định IAM |
| cfo | finance, approvals, audit, salary field |
| coo | operations, sales, supply |
| director / manager / leader | theo phòng ban + duyệt |
| sales | orders, leads, quotes, contracts |
| cskh | `cskh.tickets.read`, chat |
| warehouse | stock, products, shipments |
| accountant | finance, payments, debts |
| hr | hr, employees, salary field |
| it | `it.incidents.read`, it.write |
| legal | contracts, audit |
| staff | approvals.request, it.write, qa.write |

## 5. Ma trận role-dashboard/sidebar

`ROLE_HOME_TAB` trong `App.jsx`:

| Role | Module chính |
|---|---|
| owner, ceo, director, manager, leader | `ceo` |
| coo | `ops` |
| cfo, accountant | `finance` |
| sales | `sales` |
| marketing | `marketing` |
| cskh | `cskh` |
| warehouse | `ops` |
| hr | `hr` |
| it | `it` |
| legal | `legal` |
| staff, qa | `qa` |
| product | `product` |

**Còn tồn tại:** 12 tab dùng chung cho 15 role. Chưa có 15 dashboard riêng biệt như yêu cầu mục IV/VII.

## 6. Ma trận department scope

`backend/src/common/scope.js` `resolveScope()`:

| Scope | Điều kiện |
|---|---|
| `all` | owner/ceo (allDepts) |
| `dept` | phòng ban được giao |
| `dept_subtree` | qua `resource_dept` |
| `own` | `selfOnly` |
| `none` | không dept → `denied = true` (FAIL-CLOSED) |

Không dùng `dept_code` từ request body để quyết định quyền (`enforceDept` kiểm tra server-side).

## 7. API authorization coverage

| Router | Routes | Guard |
|---|---|---|
| auth.js | 11 | 9 + authenticate |
| finance.js | 20 | 22 |
| gov-min.js | 5 | 7 |
| helpdesk.js | 7 | 9 |
| hr.js | 9 | 11 |
| marketing.js | 3 | 5 |
| overview.js | 10 | 12 |
| sales.js | 16 | 18 |
| supply.js | 17 | 19 |

Mọi router: `router.use(authenticate)`. Không có route thiếu guard.

## 8. IDOR đã xử lý

- `requireScoped({ deptParam })` → `enforceDept(req.user, code)`.
- `requireScoped({ selfOnly })` → chặn thao tác lên resource của người khác.
- Log RBAC 403 kèm user/role/dept/resource/request_id (`auth.js:624-636`).

## 9. Test và kết quả thực tế

| Bộ test | Kết quả |
|---|---|
| Frontend (9 file) | **63 PASS / 0 FAIL** |
| Playwright E2E (9 test, server thật) | **9 PASS / 0 FAIL** |
| `verify.js` | **ALL PASS (974 asserts)** |
| RBAC/scope/hr/field/auth trên `bizops_test` | **41 PASS / 0 FAIL** |

**ĐÍNH CHÍNH quan trọng:** báo cáo trước ghi 2 test `sec02` (refresh token rotation)
là "lỗi có sẵn trên main". Kết luận đó **SAI**. Nguyên nhân thật: 2 test đó dùng mật khẩu
cứng `Admin@123`, và mật khẩu demo đã bị xoay trong đợt bảo mật tài khoản. Chạy trên
database test riêng (`bizops_test`, có seed sạch) thì cả 2 test **PASS**.
Bài học: test phải chạy trên DB test riêng, không chạy trên DB dev đã thay đổi dữ liệu.

## 10. Vấn đề còn tồn tại

- [x] Dashboard riêng theo role (`RoleDashboard.jsx`, 18 role).
- [x] Negative tests API (18 cặp role/permission, fail-closed).
- [x] Cross-account isolation (sửa lỗi `tab` không reset khi logout) + E2E.
- [x] Playwright E2E trên server thật (9 test, 8 vai).
- [x] Field-level: `salary_base` + `payroll_preview`/`gross` đã bịt rò rỉ.
- [ ] Sidebar vẫn dựa trên permission đọc, chưa có cấu hình menu riêng theo role.
- [ ] Field-level cho bank account / personal ID: **schema không có cột này** nên không áp dụng.
- [ ] Agent tool authorization: đã kiểm tra backend luôn dùng `req.user.username`
  (không tin `actor` từ body); chưa có test tự động riêng.

**Lưu ý vận hành:** test backend phải chạy trên DB test riêng (`PG_DB=bizops_test`).
Chạy trên DB dev sẽ fail các test dùng mật khẩu demo cứng vì mật khẩu đã bị xoay.

## 11. Migration và rollback

**Không có thay đổi schema.** Không có migration mới. Rollback = `git revert` các file đã sửa.
Không có dữ liệu nào bị xoá hay hạ quyền hàng loạt trong hạng mục này.

## 12. Production readiness

**`NOT READY`**

Đạt: bỏ admin fallback, không còn permission dùng chung cho module không liên quan,
không fallback CEO, có loading state, trang 403, field-level lương đã bịt rò rỉ,
contract 3 bản đồng bộ, verify gate PASS, frontend 59/59 PASS.

Chưa đạt: dashboard/sidebar riêng hoàn chỉnh theo role, đầy đủ test matrix +
negative test + cross-account + E2E, và 2 test refresh token đang fail có sẵn.
