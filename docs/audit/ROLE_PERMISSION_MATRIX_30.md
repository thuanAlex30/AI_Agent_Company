# ROLE PERMISSION MATRIX 3.0

Nguon su that (doc truc tiep, khong suy doan):
- Quyen theo role: `docs/contract/roles-permissions.json` (`matrix`) — **55 permission, 14 role**.
- Pham vi doc + nang luc nghiep vu: cung file (`role_scopes[*].scope_read`, `can`, `cannot`).
- Cap duyet + han muc: `docs/contract/approval-matrix.json` (version `v6.1`).
- Field-level mask: `auth.js#filterEmployeeRow` + `field_filter['employees.salary_base']`.
- Thuc thi: `backend/src/common/auth.js` (`requirePerm`), `scope.js` (`resolveScope`/`scopedList`/`assertBusinessScope`).
- Dinh tuyen UI: `frontend/src/App.jsx` (`ROLE_HOME_TAB`, `ROLE_MENU_ORDER`, `canSeeTab`).

## 1. Danh sach role that

`owner`, `ceo`, `coo`, `cfo`, `director`, `manager`, `leader`, `legal`, `hr`, `accountant`, `warehouse`, `sales`, `cskh`, `staff`.

Khong co role `marketing`, `it`, `qa`, `product` rieng trong contract: cac chuc nang do duoc phu boi `manager`/`director`/`staff`/`warehouse` (VD `qa.write` = staff, warehouse, manager, director, cfo, ceo, coo, owner). Tab `marketing`/`it`/`qa`/`product` tren ERP chi hien khi role co permission tuong ung.

## 2. Ma tran quyen theo role

`✓` = duoc cap, `·` = khong. Sinh truc tiep tu `roles-permissions.json` (`matrix`) bang script, khong chep tay.

| Permission | accountant | ceo | cfo | coo | cskh | director | hr | leader | legal | manager | owner | sales | staff | warehouse |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `approvals.decide` | · | ✓ | ✓ | · | · | ✓ | · | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `approvals.read` | ✓ | ✓ | ✓ | · | · | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | · | · | · |
| `approvals.request` | ✓ | ✓ | ✓ | · | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `attendance.checkin` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `audit.read` | · | ✓ | ✓ | · | · | · | · | · | ✓ | · | ✓ | · | · | · |
| `budgets.write` | · | ✓ | ✓ | · | · | · | · | · | · | · | ✓ | · | · | · |
| `campaigns.write` | · | ✓ | · | · | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `chat.write` | · | ✓ | · | · | ✓ | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `cskh.csat.read` | · | ✓ | · | ✓ | ✓ | ✓ | · | ✓ | · | ✓ | ✓ | · | · | · |
| `cskh.sla.read` | · | ✓ | · | ✓ | ✓ | ✓ | · | ✓ | · | ✓ | ✓ | · | · | · |
| `cskh.tickets.read` | · | ✓ | · | ✓ | ✓ | ✓ | · | ✓ | · | ✓ | ✓ | · | · | · |
| `customers.write` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `debts.write` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · | ✓ | · | · | · |
| `departments.overview.read` | · | ✓ | ✓ | ✓ | · | ✓ | ✓ | ✓ | · | ✓ | ✓ | · | · | ✓ |
| `employees.write` | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ | ✓ | · | · | · |
| `executive.dashboard.read` | · | ✓ | · | · | · | · | · | · | · | · | ✓ | · | · | · |
| `executive.reports.read` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | · | · | ✓ | · | · | · |
| `expenses.write` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · | ✓ | · | · | · |
| `finance.read` | ✓ | ✓ | ✓ | ✓ | · | ✓ | · | · | · | · | ✓ | · | · | · |
| `hr.read` | · | ✓ | ✓ | · | · | ✓ | ✓ | · | · | ✓ | ✓ | · | · | · |
| `it.health.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `it.incidents.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `it.write` | · | ✓ | · | · | · | ✓ | · | · | · | ✓ | ✓ | · | ✓ | · |
| `leads.write` | · | ✓ | · | · | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `marketing.campaigns.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `marketing.reports.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `ops.alerts.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ |
| `orders.read` | ✓ | ✓ | · | ✓ | ✓ | ✓ | · | · | · | ✓ | ✓ | ✓ | · | ✓ |
| `orders.write` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `payments.write` | ✓ | ✓ | ✓ | · | · | · | · | · | · | · | ✓ | · | · | · |
| `po.write` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `product.features.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `productfeat.write` | · | ✓ | · | · | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `products.read` | · | ✓ | · | ✓ | ✓ | ✓ | · | · | · | ✓ | ✓ | ✓ | · | ✓ |
| `products.write` | · | · | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ |
| `purchase_orders.read` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ |
| `qa.checks.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `qa.write` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | ✓ | ✓ |
| `quotes.write` | · | ✓ | · | · | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `risks.read` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | ✓ | ✓ | ✓ | · | · | · |
| `risks.write` | · | ✓ | · | · | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `sales.contracts.read` | ✓ | ✓ | · | ✓ | · | ✓ | · | · | ✓ | ✓ | ✓ | ✓ | · | · |
| `sales.customers.read` | ✓ | ✓ | · | ✓ | ✓ | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `sales.kpi.read` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `sales.leads.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | · |
| `sales.quotes.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | ✓ |
| `shipments.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | ✓ | · | ✓ |
| `shipments.write` | · | · | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ |
| `sop.read` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | ✓ | ✓ |
| `sop.write` | · | ✓ | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `stock.write` | · | · | · | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ |
| `suppliers.read` | · | ✓ | ✓ | ✓ | · | ✓ | · | · | · | ✓ | ✓ | · | · | ✓ |
| `tickets.write` | · | ✓ | · | · | ✓ | ✓ | · | · | · | ✓ | ✓ | · | · | · |
| `users.unlock` | · | ✓ | · | · | · | · | ✓ | · | · | · | ✓ | · | · | · |
| `users.write` | · | ✓ | · | · | · | · | · | · | · | · | ✓ | · | · | · |

Ghi chu:
- `attendance.checkin` mo cho moi role dang nhap (`*`), nhung van la hanh dong tren du lieu cua chinh minh.
- `owner` co toan quyen theo board, nhung KHONG duoc tu duyet de xuat cua chinh minh (xem muc 4).
- Cac role khong co `approvals.decide` (`coo`, `cskh`, `accountant`, `hr`, `sales`, `staff`, `warehouse`) van co `approvals.request` (tru `coo`).

## 3. Pham vi du lieu (data scope)

`scope_read` trong contract, thuc thi boi `scope.js#resolveScope` (fail-closed):

| Role | `scope_read` | Phong ban goc (`dept`) | Y nghia |
|---|---|---|---|
| owner | all | ceo | Toan cong ty |
| ceo | all | ceo | Toan cong ty |
| coo | all | ceo | Toan cong ty (van hanh) |
| hr | all | hr | Toan cong ty theo chinh sach nhan su |
| director | dept | multi | Theo khoi duoc giao |
| manager | dept | multi | Theo khoi/phong ban cua minh |
| leader | dept | multi | Theo nhom |
| legal | dept | legal | Phong phap che |
| accountant | dept | finance | Phong tai chinh |
| cfo | dept | finance | Phong tai chinh |
| cskh | dept | cskh | Phong CSKH |
| sales | dept | sales | Phong kinh doanh |
| warehouse | dept | supply | Kho / van hanh |
| staff | own | multi | Du lieu cua chinh minh |

Bat bien da kiem chung trong source:
- `resolveScope` khong xac dinh duoc phong ban => `denied: true`, danh sach rong (fail-closed), khong mac dinh "all".
- `scopedList` tu JOIN `resource_dept` va them dieu kien `dept_code IN (...)`, alias co dinh `rd_scope` (sua loi alias trung `d`).
- `assertBusinessScope` chan IDOR khi doi id tren URL/body (`/purchase-orders/:id/receive`, `/shipments/:id`, `/sales`, `/finance`).
- Role `staff` (`scope_read='own'`) chi thay du lieu cua minh, khong mo rong bang cach doi tham so phong ban.

## 4. Tham quyen phe duyet (approval authority)

Tu `docs/contract/approval-matrix.json` (v6.1):

| Cap | Titles duoc quyet | Bao phu (thay cap duoi) |
|---|---|---|
| `leader` | leader | leader |
| `manager` | manager | leader, manager |
| `director` | director | leader, manager, director |
| `legal` | legal | legal (buoc phap ly bo sung) |
| `cfo` | cfo | leader, manager, director, cfo |
| `ceo` | ceo, owner | leader, manager, director, cfo, ceo |
| `board` | owner | leader, manager, director, cfo, ceo, board |

Dinh tuyen theo so tien:
- Chi phi / PO: `<5tr` → leader; `<50tr` → manager; `<200tr` → cfo; `>=200tr` → ceo.
- Hop dong / Don hang: `<50tr` → manager; `>=50tr` → ceo.
- Hop dong `>=50tr` hoac ghi chu co "rui ro/phap ly/kien" → them buoc `legal`.
- Gate: contract phai `approved` truoc khi `signed`; don theo contract o `pending_approval`.

Bat bien: nguoi tao KHONG duoc tu phe duyet (`requester !== decider`), ke ca `owner`.

## 5. Cap quyen quan tri

| Quyen | Role |
|---|---|
| `users.write` (doi role, khoa, dat lai mat khau) | owner, ceo |
| `users.unlock` (mo khoa) | owner, ceo, hr |
| `audit.read` | owner, ceo, cfo, legal |
| `budgets.write` | owner, ceo, cfo |
| `employees.write` | owner, ceo, director, hr, manager |

Field-level mask: `salary_base` va `payroll_preview` trong response nhan su chi con cho `cfo`, `ceo`, `hr`, `owner`; role khac thay field da bi xoa (`auth.js#filterEmployeeRow`).

## 6. Workspace / UI theo role

`ROLE_HOME_TAB` (tab mo dau tien) va `ROLE_MENU_ORDER` (thu tu sidebar) trong `frontend/src/App.jsx`:

| Role | Tab nha | Thu tu menu |
|---|---|---|
| owner, ceo, director, manager, leader | `ceo` | mac dinh |
| coo | `ops` | ops, role, sales |
| cfo | `finance` | finance, role, approvals |
| accountant | `finance` | finance, role, approvals |
| sales | `sales` | sales, role, cskh |
| cskh | `cskh` | cskh, role, sales |
| warehouse | `ops` | ops, role |
| hr | `hr` | hr, role, approvals |
| legal | `legal` | legal, role |
| staff | `qa` | role, approvals |
| marketing / it / qa / product | khong co role rieng | tab hien theo permission cua role |

Nguyen tac da ap dung:
- Khong con fallback ve dashboard CEO khi thieu quyen: `defaultTabFor` tra `null` => trang 403.
- Menu chi chua tab role DA CO quyen (`canSeeTab`); `ROLE_MENU_ORDER` chi sap xep lai, khong them quyen.
- `must_change_password` (IAM-02): khi con mat khau tam, App chi hien man doi mat khau (`ChangePassword.jsx`) thay vi dashboard.

## 7. Lenh kiem chung

- `cd backend && node scripts/verify.js` → ALL PASS (1011 asserts), bao gom kiem tra `roles.matrix` nhat quan.
- `cd backend && node --test tests/rbac.test.js tests/rbac-negative.test.js tests/rbac-escalation.test.js` → ma tran quyen o muc don vi + qua HTTP that.
- `cd backend && node --test tests/iam-account-status.test.js` → vong doi tai khoan.
- `cd frontend && npx vitest run src/roleFocus.test.js src/roleDashboard.test.jsx` → dinh tuyen dashboard theo role.

## 8. Ton tai / gioi han

- Khong co role `marketing`, `it`, `qa`, `product` rieng: nguoi lam cac chuc nang nay phai duoc gan mot role trong 14 role hien co (thuong `manager`/`staff`) => dashboard khong the hien dung "nhiem vu chinh" cua ho nhu mot role doc lap. Can quyet dinh nghiep vu truoc khi them role.
- `coo` khong co `approvals.decide` du la giam doc van hanh: hien tai van hanh khong duyet duoc, chi tao de xuat. Can xac nhan day la chu dinh (tach nhiem) hay thieu quyen.
