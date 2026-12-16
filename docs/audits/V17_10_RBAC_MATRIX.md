# V17.10 RBAC MATRIX

Ngay: 2026-12-16 · Nguon su that: `docs/contract/roles-permissions.json` (3 ban giong nhau) + code backend.

So lieu duoi day **sinh ra tu contract that** (`VALID_ROLES` tu `src/common/roles.js`), khong hardcode.

---

## 1. Tong quan

| Muc | Gia tri |
|---|---|
| So role hop le | **18** (`VALID_ROLES`) |
| So permission trong matrix | **63** |
| Field-level filter | `employees.salary_base` (cfo, ceo, hr, owner) · `users.password_hash` (owner) |

## 2. Enforcement points (da kiem tra trong code)

| Tang | Co che | File |
|---|---|---|
| API | `requirePerm(perm)` doc matrix tu contract | `src/common/auth.js` |
| API + scope | `requireScoped(perm, opts)` (quyen + phong ban + selfOnly) | `src/common/scope.js` |
| Resource IDOR | `assertBusinessScope` / `assertResourceScope` (fail-closed) | `src/common/scope.js` |
| List query | `scopedList` (JOIN `resource_dept`, loc trong SQL) | `src/common/scope.js` |
| Field-level | `filterEmployeeRow` (xoa `salary_base`, `payroll_preview`, `gross`) | `src/common/auth.js` |
| Realtime | `notify-hub` dong stream khi doi role/khoa; `isSessionStillValid` moi 25s | `src/common/auth.js` |
| Frontend | `canSeeTab(perms, role, need)` tu `/api/auth/me` | `frontend/src/App.jsx` |

Router deu `router.use(authenticate)` truoc cac route nghiep vu (`ai.js:34`, `notifications.js:16`, ...).
`/api/public/*` dung agent-key/webhook signature rieng, khong dung session cookie.

## 3. Role × so permission duoc cap

| Role | #Perm | Nhom phong ban | scope_read | Ghi chu |
|---|---:|---|---|---|
| owner | 63 | ceo | all | toan quyen |
| ceo | 60 | ceo | all | |
| director | 54 | multi | dept | |
| manager | 51 | multi | dept | |
| coo | 41 | ceo | all | |
| cfo | 24 | finance | dept | |
| sales | 17 | sales | dept | |
| warehouse | 16 | supply | dept | |
| leader | 14 | multi | dept | |
| accountant | 12 | finance | dept | |
| cskh | 12 | cskh | dept | |
| hr | 10 | hr | all | |
| legal | 10 | legal | dept | |
| staff | 7 | multi | **own** | khong ke thua cay con |
| marketing | 5 | marketing | dept | |
| it | 4 | it | dept | |
| qa | 4 | qa | dept | |
| product | 3 | product | dept | |

## 4. Cac quy tac dac biet can test

| # | Quy tac | Bang chung |
|---|---|---|
| 1 | `staff` co `scope_read=own` -> khong thay du lieu phong ban khac (truoc day bi bo qua) | `scope.js:104` |
| 2 | `dept_code IS NULL` -> fail-closed (khong phai "cong khai") | `scope.js:131`, ADR-0017 |
| 3 | Row khong co `dept_code` bi loai khoi list | `scope.js:163` |
| 4 | `assertBusinessScope` thieu `resource_dept` -> 403, khong bo qua | `scope.js:276` |
| 5 | `requireScoped` chan tai khoan chua gan phong ban | `scope.js:403` |
| 6 | Salary bi xoa khoi response voi role khong duoc phep | `filterEmployeeRow` |
| 7 | Doi role/khoa/mat khau -> bump `auth_version` -> token cu 401 | `auth.js:603,623,635` |
| 8 | `must_change_password` chan moi module nghiep vu | `auth.js:129` |
| 9 | Frontend an tab theo `need` nhung backend van tu choi API | `App.jsx:85` + `requirePerm` |

## 5. Ket qua test RBAC that

| Test file | Tests | Ket qua |
|---|---:|---|
| `rbac.test.js` | 7 | PASS |
| `rbac-negative.test.js` | 4 | PASS |
| `rbac-escalation.test.js` | 11 | PASS |
| `scope-v2.test.js` | 11 | PASS |
| `scope-guard.test.js` | 10 | PASS |
| `scope-public-writes.test.js` | 3 | PASS |
| `field-level-salary.test.js` | 3 | PASS |
| `sec-debt-remind-scope.test.js` | 3 | PASS |
| `approval-scope-order.test.js` | 6 | PASS |
| `s1-agent-keys.test.js` | 5 | PASS |
| `iam-account-status.test.js` | 2 | PASS |

Tat ca chay tren DB test cach ly (`bizops_v1710_fresh`) trong suite 360 test PASS.

## 6. Khoang trong con lai

- Chua co test tu dong doi chieu **tung tab frontend** voi permission backend (hien dua vao unit test `App.test.jsx` + `tabs.test.jsx`).
- Realtime event-level authorization duoc test qua `notifications-stream.test.js` (8 test) nhung chua phu moi loai event.
