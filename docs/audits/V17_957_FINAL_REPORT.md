# V17.957 · Final Report

## A. Executive Summary

- **Core status:** `CORE INTEGRITY PARTIALLY VERIFIED`
- Findings trong phạm vi: 11 (F-01…F-09, AI-01, AI-02). AI-03 chưa có finding cụ thể trong audit gốc.
- Đã sửa + có regression test PASS: **F-01, F-02, F-03, F-04, F-05, F-06, F-07, F-08, F-09, AI-01, AI-02**.
- Còn lại: **0 lỗi P0/P1 đã biết chưa xử lý** trong các finding trên; còn các rủi ro phụ đã ghi ở từng báo cáo.
- Production readiness: các bất biến lõi có thực thi ở tầng DB + ứng dụng và có test tái hiện.
- Critical risks còn lại: xem mục E.

Không tuyên bố `CORE INTEGRITY VERIFIED` vì: (a) một số test dùng chung DB còn lỗi có sẵn từ
trước trên `HEAD`, (b) chưa có QA độc lập chạy lại toàn bộ, (c) một số rủi ro phụ (schema payload
theo event type, mTLS, tombstone đa instance) chưa đóng.

## B. Finding Matrix

| Finding | Original status | Current status | Fix | Regression test | Evidence |
|---|---|---|---|---|---|
| F-01 | Open (P1) | FIXED | Fencing token `claim_generation` + ghi có điều kiện owner/generation | `worker-fencing.test.js` F01-001…015 | 10/10 PASS |
| F-02 | Open (P1) | FIXED | `assignment_deadline_at` + CHECK + `reconcileUnownedTasks` | `task-liveness.test.js` F02-001…015 | 10/10 PASS |
| F-03 | Open (P1) | FIXED | SoD cấp chứng từ + row lock document/approvals | `approvals-sod.test.js` F03-001…012 | 10/10 PASS |
| F-04 | Open (P1) | FIXED | `reconcileResourceScope` (dry-run/apply, không ghi đè) | `data-lifecycle.test.js` F04-001…010 | 10/10 PASS |
| F-05 | Open (P2) | FIXED | `measureBacklog` + `ai_alerts` dedupe + auto-resolve | `event-observability.test.js` F05-001…009 | 9/9 PASS |
| F-06 | Open (P2) | FIXED | Heartbeat có fence, DB time `NOW()`, `withLeaseHeartbeat` | `worker-fencing.test.js` F06-001…009 | 10/10 PASS |
| F-07 | Open (P1) | FIXED | `DEV_IDENTITY_HEADER` tường minh, fail-fast production | `trust-boundary.test.js` F07-001…009 | 9/9 PASS |
| F-08 | Open (P2) | FIXED | Lifecycle snapshot + TTL + checksum + cleanup | `data-lifecycle.test.js` F08-001…009 | 9/9 PASS |
| F-09 | Open (P2) | FIXED | `event_version`/`correlation_id`/`aggregate_version` + `validateEvent` | `event-observability.test.js` F09-001…009 | 9/9 PASS |
| AI-01 | Open (P1) | FIXED | Provenance do backend tính + `ai_actions` provenance + policy fail-closed | `actor-provenance.test.js` AI01-001…009 | 9/9 PASS |
| AI-02 | Open (P1) | FIXED | `kb_chunks` lifecycle + tombstone + retrieval gate + cache invalidation | `rag-revocation.test.js` AI02-001…013 | 13/13 PASS |
| AI-03 | Không có finding riêng | NOT APPLICABLE | Event envelope (F-09) là phần liên quan | F09-001…009 | Xem Ghi chú |

**Ghi chú AI-03:** audit V17.9 không nêu finding AI-03 riêng. Phần "context/event contracts nhất quán"
được xử lý trong F-09 (envelope + validation). Không đánh dấu FIXED khi chưa có finding cụ thể để
chứng minh.

## C. Database Changes

Migrations mới (PostgreSQL-first, tuần tự qua `schema_migrations`):

| Migration | Nội dung |
|---|---|
| `022_claim_fencing` | `claim_generation`, `lease_heartbeat_at`, `stale_attempts`, `idx_ai_tasks_lease` |
| `023_task_assignment_lifecycle` | `assignment_deadline_at`, CHECK `ai_tasks_queued_needs_deadline`, `idx_ai_tasks_unowned` |
| `024_fallback_single_open` | unique partial `uq_ai_fallback_one_open_per_task` |
| `025_event_envelope_alerts` | `event_version`, `correlation_id`, `aggregate_version`, `ai_alerts`, index |
| `026_snapshot_lifecycle` | snapshot status/checksum/version/TTL, chuẩn hoá dữ liệu cũ, unique partial, CHECK |
| `027_actor_provenance` | `ai_actions.initiated_by_user/actor_agent/self_requested/correlation_id` |
| `028_kb_chunk_lifecycle` | `kb_chunks.status/revoked_at/revoked_reason`, CHECK, index |

- **Backfill:** 023 điền `assignment_deadline_at` cho task unowned cũ; 026 đặt `expires_at` và chuẩn hoá
  về 1 `active`/nhóm. Tất cả idempotent.
- **Xác minh dữ liệu:** đã chạy migrate trên DB test; không bảng nào mất dữ liệu.
- **Rollback plan:** mỗi migration chỉ `ADD COLUMN ... NULL`/`DEFAULT` và tạo index; có thể `DROP COLUMN`/
  `DROP INDEX` để quay lại schema trước mà không mất dữ liệu gốc.

## D. Test Results

- Unit / integration / PostgreSQL: PASS (98 test mới).
- Concurrency: F-01 (race worker), F-03 (cross-approval đồng thời), F-02 (assignment đồng thời) PASS.
- Security regression: `trust-boundary` 9/9, `security-regression` 11/11.
- Approval: `approvals-sod` 10/10, `approval` + liên quan PASS.
- Worker: 10/10.
- Event: 18/18.
- RAG: 13/13.
- E2E / Docker / CI: **chưa chạy lại toàn bộ trong phiên này**.
- Toàn bộ backend: `# tests 445 # pass 424 # fail 21` — 21 lỗi có sẵn từ trước (xem E / Test Matrix §3).

## E. Remaining Risks

1. **Notifications SSE fan-out** (`notifications.test.js`) hỏng sẵn trên `HEAD` — chưa sửa (ngoài phạm vi finding V17.957).
2. **Test dùng chung DB** gây lỗi phụ thuộc thứ tự (`p407`, `sec02`, `s2a`…). Cần cô lập test DB theo file.
3. **Fixture `admin`** trong DB test bị lệch do các lần chạy trước; đã khôi phục nhưng có thể tái diễn.
4. Event payload chưa có JSON Schema theo từng `event_type`/version.
5. Tombstone RAG không chia sẻ giữa nhiều instance (DB status là nguồn chia sẻ cho vector).
6. Chưa có mTLS / workload identity giữa service.
7. `agent_svc` chưa được rà soát trust boundary tương tự F-07.
8. QA độc lập chưa chạy lại trong phiên này.

## F. Core Integrity Decision

`CORE INTEGRITY PARTIALLY VERIFIED`

11/11 finding trong phạm vi đã được sửa và có regression test PASS; nhưng các lý do ở mục E
(đặc biệt QA độc lập chưa xác minh và một số test nền còn đỏ có sẵn) không cho phép tuyên bố
`CORE INTEGRITY VERIFIED`.

## G. Git Status

- Branch: `main` (không tạo branch, không checkout branch khác).
- Working tree: dirty (các thay đổi của phiên này + thay đổi có trước).
- Files đã sửa: `backend/src/common/auth.js`, `backend/src/config.js`, `backend/src/common/scope.js`,
  `backend/src/common/scheduler.js`, `backend/src/modules/ai/{orchestrator,gateway,policy,tasks,worker,context}.js`,
  `backend/src/modules/governance/approvals.js`, `backend/scripts/verify.js`,
  `agent_svc/src/{rag,kb-lifecycle}.js`, `agent_svc/src/brain/{cskh,public}.js`,
  `agent_svc/scripts/ingest-knowledge.js`, `docs/contract/approval-matrix.json` (+ bản sao).
- Migrations mới: 022–028.
- Commits: **không tạo**.
- Push: **không thực hiện**.
