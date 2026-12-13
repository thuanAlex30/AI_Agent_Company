# MASTER SYSTEM AUDIT 3.0

Pham vi: ERP (`frontend/`), Storefront (`storefront/`), API (`backend/`), Agent (`agent_svc/`), PostgreSQL.
Nguyen tac: chi sua loi co bang chung trong source; khong sua CI; khong tao lai bao cao trung lap.
So lieu duoc do truc tiep trong working tree (khong uoc luong).

---

## 1. Ban do he thong (thuc te tu source)

| Tang | Vi tri | Trach nhiem |
|---|---|---|
| ERP noi bo | `frontend/src` | App shell + tab theo module (`CeoTab`, `SalesTab`, `FinanceTab`, `OpsTab`, `CskhTab`, `MarketingTab`, `HrTab`, `ItTab`, `LegalTab`, `QaTab`, `ProductTab`, `ApprovalsTab`, `NotificationsTab`, `RoleDashboard`) |
| Storefront | `storefront/` | Landing / tra cuu don / checkout cong khai |
| API | `backend/src/routes` (108 route) | AuthN/AuthZ, nghiep vu, realtime |
| Business services | `backend/src/modules/*` | Nghiep vu tach khoi route (finance, supply, helpdesk, governance, iam, ...) |
| DB | `backend/src/db/migrations/*.postgres.sql` | PostgreSQL-only, doi tac backend_rw / agent_ro |
| Agent | `agent_svc/` | Brain CSKH/RAG, goi backend qua internal key |

Nguon su that:
- Quyen: `docs/contract/roles-permissions.json` (55 permission, 14 role).
- Pham vi: `backend/src/common/scope.js` + bang `resource_dept`.
- Phien: JWT access (`av` = `users.auth_version`) + refresh token xoay vong trong `refresh_tokens`.

---

## 2. Loi nghiem trong phat hien (P0/P1)

| ID | Muc | Loi | Bang chung |
|---|---|---|---|
| IAM-01 | **P0** | `users.account_status` (migration `013`) chi duoc GHI, khong ai DOC: tai khoan `pending`/`locked`/`disabled` van dang nhap duoc va access token dang song van tiep tuc truy cap. | `backend/src/common/auth.js` — khong co tham chieu `account_status` truoc ban sua |
| IAM-02 | **P0** | `users.must_change_password` cung bi bo qua: mat khau tam do provisioning/admin dat lai van dung binh thuong mai mai. 726 tai khoan dang o trang thai nay. | `backend/src/db/migrations/013_iam_provisioning.postgres.sql:9`; truy van DB: 726 dong `must_change_password = TRUE` |
| SCP-01 | **P0** | `scopedList` alias `resource_dept` la `d` trung voi alias bang chinh (`SELECT d.* FROM debts d`) => PostgreSQL loi "table name d specified more than once" => moi danh sach co scope tra 500. | `backend/src/common/scope.js` (diff `rd_scope`) |
| SSE-01 | **P1** | Kiem tra dinh ky tren SSE heartbeat thieu `req.user.av` => khong phat hien `auth_version` doi => stream song sau khi doi mat khau / doi role / khoa. | `backend/src/common/auth.js` (`req.user = { ... av: p.av }`) |
| SAL-01 | **P1** | IDOR cheo phong ban: `owner_employee_id` / `customer_id` trong body khong duoc kiem tra thuoc pham vi; tao quote/contract cho KH ngoai pham vi. | `backend/src/routes/sales.js` (`assertOwnerInScope`, `assertBusinessScope`) |
| FIN-01 | **P1** | `POST /payments` khong kiem tra pham vi cua debt/expense duoc thanh toan; `/unallocated-payments`, `/reminders`, KPI, cashflow khong loc theo phong ban. | `backend/src/routes/finance.js`, `backend/src/modules/finance/service.js` |
| PUB-01 | **P1** | Tra cuu don co cong khai dong thoi "da giao" va "hoan tat" khi don moi TRA TIEN (chua giao) vi fallback cot `status` cu ap dung ca khi da co `fulfillment_status`. | `backend/src/public/lookup.js` (`buildTimeline`) |
| UI-01 | **P2** | Form CSAT gui `order_id` vao ca `ticket_id`; pill pham vi khong hien khi user chi co `dept_code`. | `frontend/src/tabs/CskhTab.jsx`, `frontend/src/App.jsx` |
| AGT-01 | **P2** | Agent CSKH chay bang role `agent_ro` co the gap bang/cot khong co quyen doc va lam hong ca cau tra loi thay vi suy giam an toan. | `agent_svc/src/brain/cskh.js` |
| TOOL-01 | **P3** | Lint DB-01 bao sai `res.setHeader('Pragma','no-cache')` la SQL pragma. | `backend/scripts/verify.js` |

---

## 3. Da sua truc tiep (va cach kiem chung)

### IAM-01 / IAM-02 (backend)
- `assertAccountUsable(user)` goi o 3 noi: `login()`, `authenticate()`, va `isSessionStillValid()` (dong SSE khi tai khoan bi vo hieu hoa).
- `assertPasswordRotated(user, path)` chan moi module nghiep vu bang `403 { code: 'PASSWORD_CHANGE_REQUIRED' }`; chi cho: `/api/auth/me`, `/change-password`, `/logout`, `/logout-all`, `/sessions`, `/sessions/:id`, `/refresh`, `/api/notifications`.
- `loadAuthContext()` + cache doc them `must_change_password`; `changePassword()` va `adminResetPassword()` ghi `FALSE`/`TRUE` tuong ung (mat khau do admin dat lai = mat khau tam).
- `GET /api/auth/me` tra `must_change_password` de FE biet dieu huong.
- Kiem chung: `backend/tests/iam-account-status.test.js` (2 test: 6 truong hop `account_status`, 12 duong dan) — PASS.

### IAM-02 (frontend)
- `frontend/src/components/ChangePassword.jsx`: form that goi `POST /api/auth/change-password` (khong phai nut trang tri), validate khop mat khau, hien loi server.
- `App.jsx`: `mustChange` state; `api.js` phat su kien `auth:password-change-required` khi gap ma 403 noi tren => App chuyen sang man doi mat khau thay vi 403 hang loat.
- Kiem chung: `vite build` OK; vitest 118/118 PASS.

### Scope / Sales / Finance / Public lookup / Agent / UI
- `scope.js`: alias `rd_scope` (khong dung lai alias bang chinh).
- `sales.js`: `assertOwnerInScope`, `assertBusinessScope` cho customer truoc khi tao quote/contract.
- `finance.js` + `modules/finance/service.js`: `assertBusinessScope` cho debts/expenses khi ghi payment; loc phong ban cho danh sach chua phan bo, nhac no, KPI, cashflow.
- `public/lookup.js`: payment khong con suy ra giao hang; fallback `status` cu chi khi `fulfillment_status` rong.
- `agent_svc/src/brain/cskh.js`: suy giam an toan theo quyen `agent_ro`.
- `CskhTab.jsx` / `App.jsx`: tach o `order_id` va `ticket_id`; pill pham vi `user_dept || dept_code || dept`.

### Hop dong / tooling
- `docs/contract/traceability.csv`: them 6 dong cho 6 suite da co nhung thieu trong contract (`db-privilege`, `pii-log`, `notifications-stream`, `order-timeline`, `rbac-escalation`, `iam-account-status`), dong bo 3 ban (root / backend / agent_svc).
- `verify.js`: loai tru header HTTP `Pragma`.

---

## 4. Kiem tra muc tieu da chay

| Kiem tra | Ket qua |
|---|---|
| `node scripts/verify.js` (backend) | **ALL PASS (1011 asserts)** |
| `node --test tests/iam-account-status.test.js` | 2/2 PASS |
| `node --test tests/rbac-escalation.test.js` (HTTP that: auth -> scope -> handler) | 11/11 PASS |
| `node --test tests/scope-v2.test.js tests/order-timeline.test.js` | 20/20 PASS |
| `npx vitest run` (frontend) | 118/118 PASS, 14 file |
| `npx vite build` (frontend ERP) | OK |
| `npx vite build` (storefront) | OK |

### Test KHONG dat vi du lieu moi truong, khong phai regression
`auth.test.js` (auth1, auth3), `s2-csrf-cookie.test.js`, `phase5.test.js` (p501, p503, p504) dang nhap bang `admin/Admin@123` va `sale`.
Da kiem tra truc tiep DB: `admin` la `active`, khong bi khoa, nhung `password_hash` KHONG khop `Admin@123`, `admin123`, `Admin@1234`. Mat khau demo trong DB da bi xoay (co `tmp_demo/PASSWORDS_ROTATED.*.txt`). Loi xay ra o buoc `bcrypt.compare` trong `login()`, truoc moi guard moi cua IAM. Can chay lai tren DB test sach (`--seed`) hoac cap nhat bien moi truong mat khau demo.

---

## 5. Con ton dong

| ID | Muc | Noi dung | Goi y |
|---|---|---|---|
| TD-01 | P1 | Mat khau demo trong DB khong khop test => 6 test HTTP khong chay duoc o moi truong nay. | Chay tren DB test sach hoac dat `ADMIN_PASSWORD` cho harness test. |
| TD-02 | P1 | Hai cong cu tao mat khau tam (`demo-activate-all.cjs`) van dat `must_change_password=TRUE` nhung UI chi co mot man doi mat khau; chua co trang quan tri IAM tren ERP de admin reset mat khau. | Them man IAM (users.write da co API: role/lock/reset-password). |
| TD-03 | P2 | `frontend` chua khai bao `ChangePassword` trong design system (dung chung class `login-wrap`). | Chuyen sang component `FormField` chinh thuc. |
| TD-04 | P2 | Chua co e2e browser cho luong "mat khau tam -> bat buoc doi -> dang nhap lai". | Bo sung khi co browser CI. |
| TD-05 | P3 | `agent_ro` fallback trong `cskh.js` la suy giam an toan, khong phai trai nghiem day du (mat mot so ngu canh khach hang). | Bo sung view doc-only cho agent thay vi fallback. |

---

## 6. San sang production

**7.5/10.**

Duoc:
- P0 da biet trong vong doi tai khoan (IAM-01, IAM-02) da duoc dong o ca 3 tang: login, moi request, SSE; co test khoa hanh vi.
- RBAC + data scope thuc thi o backend, co test HTTP that (`rbac-escalation`).
- `verify.js` 1011 assert PASS; ca 2 frontend build duoc; khong sua CI.

Chua san sang 10/10:
- Can harness test co mat khau demo hop le (TD-01) de chung minh lai cac luong HTTP dang do.
- Thieu UI quan tri IAM (TD-02) => van phai dung script de reset mat khau.
- Chua co e2e browser cho luong doi mat khau bat buoc (TD-04).
