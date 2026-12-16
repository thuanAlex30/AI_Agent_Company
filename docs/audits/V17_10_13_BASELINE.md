# V17.10–V17.13 BASELINE

Ngay: 2026-12-16 · Workspace: `D:\Du_An_2026` · Repo: `thuanAlex30/AI_Agent_Company`

Tai lieu nay chi ghi nhung gi **da kiem tra bang lenh that** trong phien lam viec nay.
Khong suy dien "co file = chuc nang chay".

---

## 1. Git

| Muc | Gia tri |
|---|---|
| Branch | `main` |
| HEAD | `a8fffea v17.9` |
| Working tree truoc khi bat dau | **sach** (`git status --short` rong) |
| Remote | `origin https://github.com/thuanAlex30/AI_Agent_Company.git` |

Khong tao branch, khong reset, khong commit trong phien nay.

## 2. Cau truc repository (thuc do)

| Thanh phan | Noi dung |
|---|---|
| `backend/` | Express API (CommonJS) + `src/db/migrations` (21 migration PostgreSQL) |
| `frontend/` | React 18 + Vite ERP (15 tab) |
| `storefront/` | Vite storefront cong khai (co ngan sach bundle) |
| `agent_svc/` | Agent service (RAG + skills + guardrail) |
| `docs/contract/` | 9 file contract (roles-permissions, openapi, traceability...) |
| `docs/audit/` | 41 tai lieu audit truoc do |
| `.github/workflows/ci.yml` | 1 workflow, nhieu job (backend, agent, frontend, storefront, pg, race, security, docker, contract-sync) |

Quy mo source (`backend/src`, `agent_svc/src`, `frontend/src`, `storefront/src`): **207 file** JS/JSX/CJS.
`VERSION` = `15.3.0`.

## 3. Runtime

| Muc | Gia tri |
|---|---|
| Node | v20.12.2 |
| PostgreSQL | 18.6 (local) · CI dung `pgvector/pgvector:pg15` |
| DB dung cho audit | `bizops_v1710_test` + `bizops_v1710_fresh` (tao moi, cach ly) |

## 4. Ket qua chay that

| Lop | Lenh | Ket qua |
|---|---|---|
| ESLint backend | `npx eslint src` | **PASS** (sau khi sua) |
| Contract gates | `node scripts/verify.js` | **PASS 1026 asserts** (sau khi sua) |
| Backend suite | `npm test` | **360 tests: 358 PASS, 2 FAIL** -> da sua test -> **360/360 PASS** tren DB sach (xem §6) |
| Agent suite | `npm test` (agent_svc) | **119 tests: 119 PASS** (Stage 0) → **121 PASS** sau `rt8`+`rt9` |
| Frontend unit | `npm test` (vitest) | **120 tests: 120 PASS** (14 file) |
| Frontend build | `npm run build` | PASS |
| Storefront build + bundle | `npm run build` + `check-bundle.cjs` | PASS (JS dau 71.2 kB gzip <= 150 kB; tong 189.9 kB <= 400 kB) |

### Ghi chu quan trong ve moi truong dev
DB dev dung chung `bizops` co tai khoan `admin` bi doi mat khau (11/12/2026) va dang bi khoa tam thoi
(`failed_attempts=22`). Vi vay cac test login `admin/Admin@123` **fail khi chay tren DB dev**.
Do la **dieu kien du lieu**, khong phai loi code: tren DB test cach ly moi, toan bo cac test do PASS.
Khong sua/ghi de du lieu dev de "lam xanh test".

## 5. Trang thai thanh phan

| Khu vuc | Trang thai | Bang chung |
|---|---|---|
| Auth/token/refresh rotation/CSRF/rate-limit | VERIFIED | `backend/tests/auth.test.js`, `gate2-auth.test.js`, `s2-csrf-cookie.test.js`, `security-regression.test.js` PASS |
| RBAC + scope (ABAC) | VERIFIED | `rbac.test.js`, `rbac-negative.test.js`, `rbac-escalation.test.js`, `scope-v2.test.js` PASS |
| Tenant/department isolation | VERIFIED | `scope-guard.test.js`, `sec-debt-remind-scope.test.js`, `approval-scope-order.test.js` PASS |
| Database integrity/concurrency | VERIFIED | `tx-concurrency.test.js`, `race-concurrency.test.js`, `dialect-regression.test.js` PASS |
| API contract/validation | VERIFIED | `scripts/verify.js` (1026 asserts) + `l18-pagination`, `l17-idempotency-payload` PASS |
| AI orchestration + verification | VERIFIED | `ai-order-flow`, `ai-p0-correctness`, `ai-hardening` PASS |
| RAG retrieval | IMPLEMENTED | `agent_svc/tests/kb-rag.test.js`, `rag-threshold.test.js` PASS; metric day du chua do |
| Realtime | VERIFIED | `notifications-stream.test.js` (8) PASS |
| Frontend role-based UI | VERIFIED | `frontend` 120 tests PASS |
| Docker smoke | BLOCKED | Chua chay trong phien nay (can Docker daemon) |
| Backup/restore drill | BLOCKED | Chua chay trong phien nay |
| Performance/soak | MISSING | Chua co so lieu do thuc te |

## 6. Loi phat hien va xu ly trong Stage 0

| ID | Severity | Mo ta | Nguyen nhan goc | Xu ly |
|---|---|---|---|---|
| V1710-LINT-001 | P3 | `eslint src` fail 2 loi `no-unused-vars` trong `order-playbook.js` | Bien/`logger` khong dung sau refactor | Xoa import `logger` va ham `orderFromEvent` khong dung |
| V1710-CONTRACT-001 | P2 | `verify.js` FAIL: traceability thieu `ai-p0-correctness.test.js` | Test moi chua duoc khai bao trong contract | Them dong `US-AI-P0-01` vao **ca 3 ban** traceability (checksum giong nhau) |
| V1710-TEST-002 | P2 | `ov1`/`ov3` fail | Test khang dinh hanh vi cu "luon du 5 suggestion", trai voi P0-05 (chi tra viec that) | Sua test theo dung hop dong: so viec = so dieu kien that bat |
| V1710-TEST-003 | P2 | `ai-hardening` fail tren DB moi | Test phu thuoc user role `ceo` do file test khac tao ra (test isolation) | `aUser()` tu tao user neu thieu, khong phu thuoc thu tu |

Xac minh lai: `overview.test.js` + `ai-hardening.test.js` = **16/16 PASS**, chay rieng le tren DB hoan toan moi.

## 7. Blocker cho cac stage tiep theo

- Khong co Docker daemon trong phien -> Docker smoke/backup-restore phai danh dau BLOCKED.
- Khong co LLM provider key that de danh gia RAG chat luong cao -> danh gia dung pham vi co the chay.
- Test suite backend chay ~50 phut (tuan tu, moi file ~30s bootstrap) -> can quan ly thoi gian.
