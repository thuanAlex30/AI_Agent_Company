# V17.13 — PRODUCTION ACCEPTANCE

Repo: `thuanAlex30/AI_Agent_Company` · workspace `D:\Du_An_2026` · branch `main` · HEAD `a8fffea`
Ngày: 2026-12-16 · Node v20.12.2 · PostgreSQL 18.6 · Windows 10.0.26200

**Kết luận: `NOT READY FOR PRODUCTION`** (còn hạng mục bắt buộc BLOCKED/chưa đo được).
Chi tiết quyết định: §10 và `docs/audits/V17_10_13_FINAL_REPORT.md`.

Số liệu đầy đủ từng test case: `docs/audits/V17_10_13_TEST_MATRIX.md`.

---

## 1. Kiến trúc triển khai (thực tế trong repo)

| Thành phần | Vai trò | Cổng |
|---|---|---|
| `backend/` | Express API, RBAC/ABAC, gateway cho AI, queue/worker | 3000 |
| `frontend/` | React 18 + Vite ERP (15 nhóm tab) | 5173 |
| `storefront/` | Storefront công khai (có ngân sách bundle) | build tĩnh |
| `agent_svc/` | Agent service: RAG, skills, guardrail | 3100 |
| PostgreSQL | DB duy nhất (21 migration) | 5432 |

Bảo vệ biên: backend chỉ tin proxy loopback (`TRUST_PROXY`), `/api/public/*` dùng agent-key/webhook
signature riêng, `csrfGuard` cho mọi mutation, `helmet` + CORS whitelist.

## 2. Môi trường test

| Mục | Giá trị |
|---|---|
| DB test cách ly | `bizops_v1710_fresh` (suite backend), `bizops_v1710_test` (E2E, agent, perf), `bizops_dr_restore` (restore) |
| Không chạm DB nào | `bizops` (dev, có dữ liệu người dùng) — không sửa để "làm xanh test" |
| Browser E2E | Playwright chromium (đã cài sẵn trên máy) |
| LLM provider | Không có API key thật → RAG chạy nhánh keyword fallback (đã ghi rõ trong báo cáo AI) |

## 3. Kết quả E2E

`npx playwright test` → **9/9 PASS** trên backend + frontend thật (không mock API).
Phủ: owner, cfo, coo, director, leader, sales, warehouse, cskh + kịch bản đăng xuất/đăng nhập chéo vai.
Không chỉ test admin.

**Giới hạn:** hiện chỉ có spec RBAC. Luồng CRUD / search / filter / pagination / upload / export /
approval / AI chat / notification / audit history qua browser chưa được tự động hoá.

## 4. Kết quả hiệu năng

Đo trên máy dev, 1 tiến trình backend, PostgreSQL local. Mỗi virtual client có IP riêng để rate limiter
không thay cho năng lực xử lý thật.

- Endpoint đọc thông thường: p95 **47–215 ms** (`/api/orders` 47 ms, `/api/employees` 216 ms).
- Endpoint tổng hợp nặng: `/api/departments/overview` p95 **410 ms**, `/api/agent/brief` p95 **332 ms**.
- Peak (conc 50) / spike (conc 100): p95 **181 ms** / **371 ms**, **0 lỗi**.
- Soak 180s: **34 824 request, 0 lỗi**, p95 ~105 ms, không suy giảm theo phút.

**Chưa có stress test tới điểm gãy, chưa đo memory/CPU/queue lag, chưa soak 24h.**

## 5. Fault injection

| Kịch bản | Kết quả |
|---|---|
| DB không truy cập được | `/api/health` 200 (liveness), `/api/ready` **503** `not_ready`, process không crash |
| Agent service down | `/api/ready` 200 `degraded`; `/api/ai/*` vẫn 200 từ DB |
| Agent down + public chat | **503** `AGENT` lỗi rõ ràng, không 500 mơ hồ, không bịa câu trả lời |

Đúng thiết kế: DB là dependency bắt buộc, agent là dependency mềm.

## 6. Backup & Restore

`pg_dump -Fc` (0.5 s, 506 518 bytes) → `pg_restore` vào DB cô lập mới (1.1 s, không lỗi).
Đối chiếu `count(*)` của **toàn bộ 72 bảng**: **khớp 100%**. `schema_migrations=21` khôi phục đúng.
Không chỉ kiểm tra file backup tồn tại.

## 7. Docker & Deployment

| Mục | Kết quả |
|---|---|
| `docker compose config` (gốc + test) | PASS (cú pháp + biến môi trường hợp lệ) |
| `docker build`, container smoke, restart policy, volume | **BLOCKED** — Docker daemon không chạy trong phiên này |

Không tuyên bố Docker smoke PASS khi chưa chạy được container nào.

## 8. Observability

Đã xác minh trong code và bằng chứng runtime:
- `/api/health` (liveness) và `/api/ready` (readiness, có `checks.db`, `checks.agent`, `ai.queue`) — đã gọi thật.
- Mỗi request có `X-Request-Id` và log kèm `[rid=...]` (thấy trong log readiness khi fault injection).
- Queue status được trả trong readiness (`pending`, `oldest_pending_age_sec`, `executor`, `fallback_open`).
- Audit log append-only (`audit_log=1446` dòng sau restore, `audit.test.js` PASS).
- Không đo được metrics endpoint Prometheus/queue lag vì không có trong phiên.

## 9. Trạng thái bảo mật

Đã xác minh bằng test thật: auth/session/rotation, RBAC + scope phòng ban, field-level salary,
CSRF, rate limit không bypass bằng header giả, webhook signature, agent key tách biệt, PII redaction log.
**Không còn P0/P1 đã biết trong phạm vi đã kiểm thử.** Không có cross-tenant leak trong các test đã chạy.

## 10. Production blockers

1. **Docker build + container smoke chưa chạy** (daemon không khả dụng) — bắt buộc cho acceptance.
2. **Coverage chưa đo được** (thiếu `@vitest/coverage-v8`, `c8`/`nyc`) → mục tiêu 85%/90% chưa xác minh.
3. **Soak 24h chưa chạy** (mới 3 phút); chưa stress test tới điểm gãy.
4. **E2E chỉ phủ RBAC**; các luồng nghiệp vụ qua browser chưa có spec.
5. **Không có LLM provider key thật** → chất lượng sinh câu trả lời của AI chưa được đánh giá end-to-end với model thật.
6. **Lint agent_svc còn 3 error** (nợ kỹ thuật, CI không chặn).
7. **CI chưa chạy cho thay đổi trong phiên** (không commit/push khi chưa được cho phép) → không có run CI xanh làm bằng chứng.

## 11. Trạng thái

`NOT READY FOR PRODUCTION` — mọi hạng mục đã chạy đều PASS, nhưng tiêu chí bắt buộc (Docker, coverage,
soak, CI) chưa hoàn tất. Không tự chuyển sang `PRODUCTION READY`.
