# V17.957 · Domain Invariants

Mỗi invariant: định nghĩa, tầng thực thi, bảo đảm DB, bảo đảm ứng dụng, test, hành vi khi thất bại,
cơ chế giám sát.

| ID | Invariant | Tầng thực thi | Bảo đảm DB | Bảo đảm ứng dụng | Test | Khi thất bại | Giám sát |
|---|---|---|---|---|---|---|---|
| INV-01 | Worker ownership | `worker.js` | `WHERE id=? AND claimed_by=? AND claim_generation=?` | `fencedRun()` dùng chung cho mọi mutation | F01-001…015, F06-001…009 | Trả `{status:'stale'}`, không ghi state | `stale_attempts`, `lease_heartbeat_at` |
| INV-02 | Fencing | `worker.js` + migration 022 | `claim_generation` tăng đơn điệu, index `idx_ai_tasks_lease` | Mọi thao tác worker kiểm tra generation | F01-004, F01-005, F01-006, F01-015 | Không ghi đè, không xoá claim mới, không phát event success | Cảnh báo attempt stale |
| INV-03 | Task liveness | `tasks.js`, `scheduler.js` | CHECK `ai_tasks_queued_needs_deadline` | `reconcileUnownedTasks()` idempotent trong tick | F02-001…015 | Task unowned quá hạn → escalate `ai_fallback` | `idx_ai_tasks_unowned`, `ai_alerts` |
| INV-04 | Separation of duties | `approvals.js` | Không có (policy ở tầng ứng dụng + row lock) | `lockDocument` + SoD cấp chứng từ | F03-001…012, AI01-003…006 | 403 + audit event | `audit_log` (sodi_denied) |
| INV-05 | Approval integrity | `approvals.js` | PK approval; `status` CHECK | `SELECT ... FOR UPDATE` trước khi quyết định | F03-006, F03-007 | Quyết định thứ hai bị từ chối | Audit |
| INV-06 | Resource scope | `common/scope.js` | `resource_dept` PK `(table_name, record_id)`, FK `dept_code` | `assertBusinessScope` fail-closed; `reconcileResourceScope` | F04-001…010 | 403 (không rò rỉ) | Báo cáo `missing`/`unresolved` |
| INV-07 | Event durability | `orchestrator.js` | `ai_events.dedupe_key` UNIQUE, `status` CHECK | Lease claim `FOR UPDATE SKIP LOCKED`, retry → dead | F05-008, F09-007, F09-009 | Event giữ nguyên để xử lý lại | Canonical `# Subtest:`; `ai_alerts` |
| INV-08 | Event ordering | `event-integrity.js` | `aggregate_version`, `event_version` NOT NULL DEFAULT 1 | `validateEvent()` từ chối version lạ | F09-003, F09-008, F09-009 | `defer` (trả về pending), không xử lý mù | `last_error` |
| INV-09 | RAG lifecycle | `rag.js`, `kb-lifecycle.js` | `kb_chunks.status` CHECK, index `(scope,status)` | Tombstone + lọc active + cache theo chữ ký | AI02-001…013 | Chunk bị loại khỏi retrieval ngay | `kb-lifecycle.stats()` |
| INV-10 | Context integrity | `gateway.js`, `auth.js` | `ai_actions` provenance | Provenance do backend tính; dev header phải bật tường minh | AI01-001…009, F07-001…009 | Hành động bị chặn (`denied`/`requires_human`) | `ai_actions` |
| INV-11 | Audit integrity | `common/audit.js` | `audit_log` NOT NULL | `writeAudit` trong cùng transaction | p407 | Ném lỗi GOV → rollback | `audit_log` |
| INV-12 | Recovery | tất cả | CHECK + index + unique | retry, fallback, reconciliation, cleanup | Tất cả nhóm trên | Chuyển trạng thái quan sát được thay vì mất | `ai_fallback`, `ai_alerts`, `ai_context_snapshots.status` |

## Ghi chú về bằng chứng

- Các bất biến P1 (INV-01, INV-02, INV-03, INV-04, INV-06, INV-09, INV-10) đều có test tái hiện
  kịch bản lỗi cũ và PASS sau khi sửa.
- INV-08 ở mức envelope: payload theo từng `event_type` chưa có JSON Schema riêng (ghi nhận là
  rủi ro còn lại trong `V17_957_F09_EVENT_VERSIONING.md`).
- Notifications SSE và một số test chia sẻ DB có lỗi **có sẵn từ trước** trên `HEAD` (xem
  `V17_957_FINAL_REPORT.md` mục E) — không liên quan tới các invariant trên.
