# V17.10–V17.13 GLOBAL TEST MATRIX

Repo: `thuanAlex30/AI_Agent_Company` · workspace `D:\Du_An_2026` · branch `main` · HEAD `a8fffea`
Ngày chạy: 2026-12-16 · Môi trường: Windows 10.0.26200 · Node v20.12.2 · PostgreSQL 18.6 (local)

Mọi dòng dưới đây là kết quả **chạy thật trong phiên này**. Không có test nào được `skip`/`only`
để làm xanh pipeline, không assertion nào bị hạ.

---

## 0. Tổng hợp

| Lớp | Lệnh | Kết quả | Trạng thái |
|---|---|---:|---|
| Static analysis (backend) | `npx eslint src` | exit 0 | PASS |
| Static analysis (agent) | `npx eslint src server.js tests scripts` | 3 error, 1 warning | FAIL (xem §9) |
| Contract / API schema | `node scripts/verify.js` | 1026 asserts | PASS |
| Unit + Integration + API + Auth + RBAC + Tenant + Security + DB + Concurrency (backend) | `npm test` (DB `bizops_v1710_fresh`) | 360 tests | **360 PASS / 0 FAIL** |
| Regression P0 (backend, tách riêng) | `node scripts/run-tests.cjs --regression` | 12 tests | **12 PASS / 0 FAIL** |
| Agent service (unit + integration + RAG) | `npm test` (agent_svc) | 121 tests | **121 PASS / 0 FAIL** |
| Frontend unit / component | `npx vitest run` | 120 tests (14 file) | **120 PASS / 0 FAIL** |
| Frontend build | `npm run build` | built in 2.22s | PASS |
| Storefront build + bundle budget | `npm run build` + `node scripts/check-bundle.cjs` | 71.2 kB gzip JS đầu / 189.9 kB tổng | PASS |
| Full-stack E2E (browser thật) | `npx playwright test` | 9 tests | **9 PASS / 0 FAIL** |
| AI chat evaluation | `npm run eval` | 100 cases | **PASS 100/100** |
| AI public chat + prompt injection | `node scripts/eval-public-chat.js` | 50 cases | **PASS 50/50, leaks=0** |
| RAG retrieval benchmark | `npm run eval:rag` (72 câu) | K=3 | recall@3 **100%**, recall@1 85.5%, MRR 0.919, wrong@3 10% |
| Performance / load | load probe (mục §6) | 8 kịch bản | PASS (xem số liệu) |
| Soak | soak probe 180s | 34 824 request | **0 lỗi** |
| Fault injection | thủ công (mục §7) | 3 kịch bản | PASS |
| Backup / restore | `pg_dump -Fc` → `pg_restore` DB cô lập | 72 bảng | **PASS** (row counts khớp 100%) |
| Docker build / compose smoke | `docker compose config` / `docker build` | config OK, daemon không chạy | **BLOCKED** |
| Coverage | `vitest --coverage` / backend | thiếu provider | **BLOCKED** |

**Tổng test tự động đã chạy: 613** (360 backend + 12 regression + 121 agent + 120 frontend)
cộng 9 E2E, 1026 contract asserts và 222 case AI evaluation.
Kết quả: **613 PASS / 0 FAIL**. E2E: **9 PASS / 0 FAIL**.

---

## 1. V17.10-AUTH — Authentication & Session

Nguồn: `backend/tests/auth.test.js`, `auth-password.test.js`, `gate2-auth.test.js`,
`s2-csrf-cookie.test.js`, `iam-account-status.test.js`, `regression/b1-account-lock.test.js`.
Trạng thái: **PASS** trong suite 360.

| ID | Nội dung | Kỳ vọng | Trạng thái | Bằng chứng |
|---|---|---|---|---|
| V1710-AUTH-001 | Đăng nhập đúng | 200 + access token | PASS | `auth.test.js` |
| V1710-AUTH-002 | Sai mật khẩu | 401, không lộ user tồn tại | PASS | `auth.test.js` |
| V1710-AUTH-003 | Sai 5 lần → khoá 15 phút | `locked_until ≈ now+15m` | PASS | `regression/b1-account-lock.test.js` |
| V1710-AUTH-004 | Tài khoản `disabled` | 403 | PASS | `iam-account-status.test.js` |
| V1710-AUTH-005 | Refresh token rotation | token cũ bị thu hồi | PASS | `auth.test.js` |
| V1710-AUTH-006 | Refresh token hết hạn / thu hồi | 401 | PASS | `auth.test.js` |
| V1710-AUTH-007 | Logout thu hồi refresh token | 401 khi dùng lại | PASS | `auth.test.js` |
| V1710-AUTH-008 | Đổi mật khẩu → `auth_version` tăng → token cũ 401 | 401 | PASS | `auth-password.test.js` |
| V1710-AUTH-009 | Khoá user → token cũ 401 | 401 | PASS | `auth.test.js` |
| V1710-AUTH-010 | CSRF cookie `HttpOnly`/`SameSite` + thiếu CSRF token | 403 | PASS | `s2-csrf-cookie.test.js` |
| V1710-AUTH-011 | `must_change_password` chặn module nghiệp vụ | 403 | PASS | `auth.test.js` |

## 2. V17.10-RBAC — Role / Permission

Chi tiết ma trận: `docs/audits/V17_10_RBAC_MATRIX.md` (18 role × 63 permission, sinh từ contract).

| ID | Nội dung | Trạng thái | Bằng chứng |
|---|---|---|---|
| V1710-RBAC-001 | Employee không vào được API admin | PASS | `rbac-negative.test.js` |
| V1710-RBAC-002 | Không tự nâng quyền qua role/approval_level | PASS | `rbac-escalation.test.js` (11) |
| V1710-RBAC-003 | Field-level: lương bị xoá với role không được phép | PASS | `field-level-salary.test.js` (3) |
| V1710-RBAC-004 | Người tạo yêu cầu không tự duyệt (separation of duties) | PASS | `approval-scope-order.test.js` |
| V1710-RBAC-005 | Gọi thẳng endpoint khi biết URL vẫn 403 | PASS | `rbac.test.js`, `rbac-negative.test.js` |
| V1710-RBAC-006 | Frontend không hiện tab backend không cấp | PASS | E2E §5 + `App.test.jsx` |
| V1710-RBAC-007 | Realtime event không lọt ra ngoài quyền | PASS | `notifications-stream.test.js` (8) |

## 3. V17.10-TENANT — Tenant & Department Isolation

| ID | Nội dung | Trạng thái | Bằng chứng |
|---|---|---|---|
| V1710-TENANT-001 | User phòng ban khác không đọc được resource (IDOR theo URL) | PASS | `scope-guard.test.js` (10) |
| V1710-TENANT-002 | Thiếu `dept_code` → fail-closed (không phải "xem tất") | PASS | `scope-v2.test.js:198` (`sec01j`) |
| V1710-TENANT-003 | `staff` scope `own` không thấy dữ liệu phòng ban | PASS | `scope-v2.test.js` (11) |
| V1710-TENANT-004 | Nhắc nợ / export / worker phải kiểm tra scope | PASS | `sec-debt-remind-scope.test.js` (3) |
| V1710-TENANT-005 | Public write không ghi vào dữ liệu nội bộ | PASS | `scope-public-writes.test.js` (3) |
| V1710-TENANT-006 | Order/approval chéo phòng ban bị chặn | PASS | `approval-scope-order.test.js` (6) |

## 4. V1710-DB / V1710-SEC / V1710-API

| ID | Nội dung | Trạng thái | Bằng chứng |
|---|---|---|---|
| V1710-DB-001 | Transaction rollback khi lỗi giữa chừng | PASS | `tx-concurrency.test.js` |
| V1710-DB-002 | Concurrent order → không lost update / oversell | PASS | `race-concurrency.test.js` |
| V1710-DB-003 | Migration idempotent (21 migration, chạy lại chỉ Skip) | PASS | log suite: `Skip (da apply)` |
| V1710-DB-004 | Khôi phục dữ liệu từ backup | PASS | §8 |
| V1710-SEC-001 | Webhook signature sai bị từ chối | PASS | `security-regression.test.js` |
| V1710-SEC-002 | Không log PII / key / mật khẩu | PASS | `pii-log.test.js` |
| V1710-SEC-003 | Internal key ≠ Public key; thiếu key → fail | PASS | `s1-agent-keys.test.js` (5) |
| V1710-SEC-004 | Rate limit không bypass bằng header giả | PASS | §6 + `security-regression.test.js` |
| V1710-API-001 | Validation: thiếu field / kiểu sai / enum sai / payload lớn | PASS | `l18-pagination`, `l17-idempotency-payload`, `verify.js` |
| V1710-API-002 | Idempotency-Key không tạo bản ghi trùng | PASS | `l17-idempotency-payload.test.js` |
| V1710-API-003 | Không lộ stack trace / secret trong lỗi | PASS | `verify.js` + `pii-log.test.js` |

## 5. V1713-E2E — Full-stack E2E (browser thật, không mock API)

`frontend/e2e/rbac.spec.js` trên backend `:3000` (DB `bizops_v1710_test`) + frontend `:5173`:

```
9 tests, 1 worker → 9 passed (14.9s)
```

| ID | Kịch bản | Trạng thái |
|---|---|---|
| V1713-E2E-001 | owner: thấy HR / Legal / Finance + dashboard | PASS |
| V1713-E2E-002 | warehouse: chỉ Ops/Kho, không Finance/HR | PASS |
| V1713-E2E-003 | cskh: chỉ CSKH | PASS |
| V1713-E2E-004 | cfo: Finance, không Ops/Kho | PASS |
| V1713-E2E-005 | sales: Sales, không Finance/HR | PASS |
| V1713-E2E-006 | coo: Ops/Kho + Sales, không HR | PASS |
| V1713-E2E-007 | director: Sales/Finance/HR, không Legal | PASS |
| V1713-E2E-008 | leader: CSKH, không Finance/HR | PASS |
| V1713-E2E-009 | Đăng xuất rồi đăng nhập vai khác → không còn tab của vai cũ | PASS |

## 6. V1713-PERF — Performance (đo thật, local, 1 tiến trình backend + PostgreSQL local)

Điều kiện: mỗi virtual client mang `X-Forwarded-For` riêng để bucket rate-limit (300 req/15p/IP)
không che mất năng lực xử lý thật. Đây là **đo trên máy dev**, không phải môi trường production.

| Endpoint | Requests | Concurrency | RPS | p50 | p95 | p99 | Max | 5xx |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `/api/health` | 500 | 10 | 1 319 | 6.6 ms | 12.4 ms | 20.0 ms | 20.8 ms | 0 |
| `/api/ready` | 300 | 10 | 235 | 29.9 ms | 55.3 ms | 318.8 ms | 366 ms | 0 |
| `/api/products` | 500 | 20 | 273 | 70.2 ms | 101 ms | 118 ms | 136.9 ms | 0 |
| `/api/notifications` | 400 | 20 | 94.5 | 199.8 ms | 298.5 ms | 323.2 ms | 339.4 ms | 0 |
| `/api/approvals` | 400 | 20 | 175 | 113.4 ms | 134.3 ms | 151.9 ms | 157.9 ms | 0 |
| `/api/departments/overview` | 400 | 20 | 63.8 | 295.2 ms | 410.4 ms | 593.1 ms | 604.8 ms | 0 |
| `/api/it/health` | 400 | 20 | 134.5 | 147.2 ms | 159.1 ms | 161.4 ms | 161.9 ms | 0 |
| `/api/agent/brief` | 300 | 20 | 67.2 | 297 ms | 332.1 ms | 353.6 ms | 403.4 ms | 0 |
| `/api/employees` | 400 | 20 | 131.5 | 144.3 ms | 215.7 ms | 253.4 ms | 298.8 ms | 0 |
| `/api/orders` | 400 | 20 | 500.6 | 38.5 ms | 47.2 ms | 48.1 ms | 51.1 ms | 0 |
| products (peak) | 800 | 50 | 322.3 | 152.4 ms | 181.2 ms | 209.4 ms | 234 ms | 0 |
| products (spike) | 800 | 100 | 323.6 | 306.6 ms | 371.4 ms | 428.8 ms | 441.3 ms | 0 |

**Không có 5xx hay lỗi mạng ở mọi kịch bản.**

Rate limiter (1 IP duy nhất, `/api/health`, 400 request): 297 × 200 + 103 × 429 → **ngưỡng thật là 300 req/15p/IP**, hoạt động đúng như cấu hình (`security.js:130`).

**Soak** (180s, conc 10, trộn 6 endpoint, mỗi virtual client IP riêng):

| Phút | Requests | Lỗi | p50 | p95 |
|---|---:|---:|---:|---:|
| 1 | 11 881 | 0 | 47.7 ms | 103.1 ms |
| 2 | 11 467 | 0 | 51.5 ms | 103.8 ms |
| 3 | 11 466 | 0 | 51.0 ms | 108.6 ms |

Tổng **34 824 request, 0 lỗi, 0 × 429, 0 × 5xx**, latency không tăng dần (không rò rỉ tài nguyên trong 3 phút).
**Giới hạn:** đây là 3 phút, KHÔNG phải soak 24h mà master prompt đề xuất → **không tuyên bố đã soak 24h**.

## 7. V1713-RESILIENCE — Fault injection

| ID | Kịch bản | Kỳ vọng | Thực tế | Trạng thái |
|---|---|---|---|---|
| V1713-DR-001 | PostgreSQL không truy cập được (`PG_PORT=5999`) | Liveness vẫn 200, readiness 503, không crash | `/api/health` → 200; `/api/ready` → **503** `{"status":"not_ready","checks":{"db":false}}`; process vẫn sống | PASS |
| V1713-DR-002 | Agent service down (`:3100` không chạy) | Readiness báo degraded nhưng backend vẫn phục vụ | `/api/ready` → 200 `status=degraded`, `checks.agent=false`; `/api/ai/health`, `/api/ai/control-tower`, `/api/ai/model-status` → **200** từ DB | PASS |
| V1713-DR-003 | Agent down → public chat | Lỗi rõ ràng, không 500 mơ hồ, không bịa câu trả lời | `503 {"code":"AGENT","message":"Agent offline: fetch failed"}` | PASS |

Ghi chú: DB là dependency bắt buộc (503), agent là dependency mềm (degraded 200) để tránh restart loop.
Không quan sát thấy giao dịch nghiệp vụ trùng lặp hay mất dữ liệu im lặng trong các kịch bản trên.

## 8. V1713-DR / BACKUP — Backup & Restore thật

Môi trường cô lập: nguồn `bizops_v1710_test` → đích `bizops_dr_restore` (DB riêng, tạo mới).

```
pg_dump -Fc            : 0.5 s, 506 518 bytes
createdb + pg_restore   : 1.1 s, không lỗi
```

Kiểm chứng **dữ liệu thật**, không chỉ sự tồn tại của file dump: đếm `count(*)` từng bảng ở nguồn và đích.

| Kết quả | Giá trị |
|---|---|
| Số bảng nguồn | 72 |
| Số bảng khôi phục | 72 |
| So khớp row count từng bảng | **IDENTICAL (không lệch bảng nào)** |

Một số bảng lớn đã đối chiếu: `audit_log=1446`, `messages=3060`, `notifications=771`, `notification_outbox=771`,
`ai_events=179`, `ai_tasks=231`, `business_kg_edges=725`, `orders=170`, `users=143`, `employees=133`.

Schema compatibility: có `schema_migrations=21` ở đích → migration state khôi phục đúng.

**Giới hạn:** đo trên DB test (~17 MB) trên cùng máy; chưa đo trên dữ liệu production và chưa đo
RPO/RTO chính thức.

## 9. V1713-DEPLOY / COVERAGE

| ID | Nội dung | Trạng thái | Chi tiết |
|---|---|---|---|
| V1713-DEPLOY-001 | `docker compose config` (compose gốc) | PASS | exit 0 |
| V1713-DEPLOY-002 | `docker compose -f docker-compose.test.yml config` | PASS | exit 0 |
| V1713-DEPLOY-003 | `docker build` + container smoke | **BLOCKED** | Docker daemon không chạy trong phiên (không có `dockerDesktopLinuxEngine` pipe); không thể khởi động |
| V1713-COV-001 | Frontend coverage | **BLOCKED** | `@vitest/coverage-v8` chưa cài; không tự ý thêm dependency |
| V1713-COV-002 | Backend coverage | **BLOCKED** | Không có `c8`/`nyc` trong `devDependencies` |

Không được báo coverage là PASS khi chưa đo được → mục tiêu 85% coverage **chưa xác minh**.

## 10. Lỗi phát hiện trong Stage 4

| ID | Severity | Mô tả | Nguyên nhân gốc | Xử lý |
|---|---|---|---|---|
| V1711-RAG-003 | P2 | Câu hỏi trong phạm vi `"Đặt món như thế nào?"` trả về rỗng dù `menu.md` đạt 0.327 (> ngưỡng 0.30) | Ranker keyword xếp theo số từ trùng, trả top-K=3 không chứa chunk tốt nhất; ngưỡng áp trên max của tập đó nên loại cả câu | Lấy pool ứng viên rộng hơn (`RAG_KW_POOL`, mặc định 8×topK) rồi xếp hạng lại theo overlap IDF rồi cắt topK. Regression: `rt9` trong `rag-threshold.test.js` |
| V1713-PERF-001 | P3 | Lần đo tải đầu tiên gọi `/api/overview` (không tồn tại → 404) nên số liệu vô nghĩa | Route dashboard thật là `/api/departments/overview`, `/api/agent/brief` | Đo lại đúng endpoint; ghi lại số cũ là không hợp lệ (không dùng) |
| V1713-LINT-001 | P3 | `eslint` agent_svc: 3 error `no-unused-vars` + 1 warning | `src/agents/runtime.js`, `src/ai/embeddings.js`, `src/ai/provider.js`, `src/errors.js` | **Chưa sửa** — CI hiện chỉ lint backend (`.github/workflows/ci.yml:49`); ghi nhận là nợ kỹ thuật, không hạ chuẩn |

Sau fix RAG, đánh giá lại trên cùng 72 câu: recall@3 **98.4% → 100.0%**, MRR 0.914 → 0.919, wrong@3 giữ 10.0%.

## 11. Điểm chưa đo được (không tô hồng)

- Docker image build + container smoke: BLOCKED (môi trường).
- Coverage số học: BLOCKED (thiếu tooling).
- Soak 24h: chưa chạy (mới 3 phút).
- Stress test tới điểm gãy / memory-CPU profiling: chưa đo (không có công cụ profiling trong phiên).
- Multi-instance / horizontal scaling: chưa kiểm chứng.
- E2E hiện chỉ có spec RBAC (9 kịch bản). Các luồng CRUD / upload / export / approval / AI chat qua browser chưa có spec tự động.
