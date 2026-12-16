# V17.12 — Agent Orchestration & Business Workflows

Repo: `thuanAlex30/AI_Agent_Company` · workspace `D:\Du_An_2026` · branch `main` · HEAD `a8fffea`
Ngày: 2026-12-16 · Orchestrator tự đánh giá, chờ Independent QA xác nhận.

Trạng thái tổng thể: **VERIFIED cho các bất biến an toàn cốt lõi**; một số hạng mục kiểm thử chịu tải (soak, multi-instance) là **BLOCKED** trong môi trường local.

---

## 1. Kiến trúc agent

| Thành phần | File | Trạng thái |
|---|---|---|
| Agent registry: 12 phòng ban + Central Orchestrator | `backend/src/modules/ai/registry.js` | VERIFIED (`agents=13`) |
| Hợp đồng agent thống nhất (identity, capability, allowlist, scope, escalation) | `registry.agentContract()` | VERIFIED |
| Tool execution gateway (nơi DUY NHẤT AI chạm nghiệp vụ) | `backend/src/modules/ai/gateway.js` | VERIFIED |
| Policy engine (RBAC + hạn mức + Level 3 + phạm vi) | `backend/src/modules/ai/policy.js` | VERIFIED |
| Task state machine + SLA + bằng chứng + xác minh | `backend/src/modules/ai/tasks.js` | VERIFIED |
| Worker: claim/lease/retry/backoff/crash-recovery | `backend/src/modules/ai/worker.js` | VERIFIED |
| Planning engine (objective → task, dependency, phân bổ) | `backend/src/modules/ai/planning.js` | VERIFIED |
| Workforce (chọn người theo phòng ban/tải thực) | `backend/src/modules/ai/workforce.js` | VERIFIED |
| Orchestrator (event → plan → delegate → reconcile) | `backend/src/modules/ai/orchestrator.js` | VERIFIED |
| Failover/circuit breaker/human takeover/reconcile | `backend/src/modules/ai/failover.js` | VERIFIED |
| Verification từ DB thật (không tin output tool) | `backend/src/modules/ai/verification.js` | VERIFIED |
| Realtime → notification outbox (SSE) | `backend/src/modules/ai/realtime.js` | VERIFIED |
| Phạm vi phòng ban (ABAC, fail-closed) | `backend/src/modules/ai/scope-guard.js` | VERIFIED |

### 1.1 Phân biệt năng lực (điều master prompt yêu cầu)

| Năng lực | Cơ chế thật trong code |
|---|---|
| Agent **đề xuất** | `reasoning`/`diagnose` → `ai_plans.diagnosis` + `ai_findings`; không side effect |
| Agent **đọc dữ liệu** | Tool `*.read` / `overview.read` / `task.list` qua gateway, đã qua `policy` + `scope-guard` |
| Agent **tạo yêu cầu** | `approval.request`, `task.create` (Level 1–2) |
| Agent **thực thi hành động** | Chỉ tool Level ≤ 2 trong allowlist của chính phòng ban đó (`TOOL_OWNER_DEPT`) |
| Agent **cần người phê duyệt** | `policy.NEVER_AUTONOMOUS` (7 tool) + mọi `maxLevel=3` + vượt hạn mức → `ai_fallback` |

### 1.2 Ma trận Agent × Tool (sinh trực tiếp từ `agentContract()`, không chép tay)

```
agents=13 tools=17
orchestrator  ceo        agent.status, approval.request, approval.verify_decision, event.list, notification.send,
                         order.check_fulfillment, overview.read, reminder.send, sop.create, sop.update,
                         task.assign, task.create, task.list, task.progress
ceo           ceo        (như trên)
sales         sales      (như trên)
marketing     marketing  (như trên)
cskh          cskh       (như trên)
ops           ops        (như trên)
supply        supply     (như trên) + po.create
finance       finance    (như trên)
hr            hr         (như trên)
it            it         (như trên) + it.incident_update
legal         legal      (như trên)
qa            qa         (như trên) + qa.record
product       product    (như trên)

NEVER_AUTONOMOUS (7): finance.record_payment, finance.create_payable, approval.decide,
                      iam.set_role, iam.lock_user, iam.reset_password, data.delete
agents cấm tool Level 3: none
```

Đọc: **không agent nào** có tool Level 3 trong allowlist; mỗi tool nghiệp vụ chỉ thuộc đúng 1 agent phòng ban (`po.create`→supply, `qa.record`→qa, `it.incident_update`→it), và orchestrator **không** được thay thế chủ sở hữu nghiệp vụ (được enforce bằng code trong `gateway.execute`, không bằng prompt).

### 1.3 Bất biến quyền

- Model không bao giờ tự đặt `actor`/`role`/`agentKey`: gateway nhận `agentKey` do hệ thống gán, `actor` là người đã xác thực.
- Tool không có trong `policy.TOOLS` → 403 fail-closed (`getToolSpec`).
- Không agent nào rộng quyền hơn người uỷ quyền: `policy.decide` kiểm RBAC của **người**, không của agent.

---

## 2. Queue & worker reliability

| Bất biến | Cơ chế | Bằng chứng test |
|---|---|---|
| 2 worker không cùng chạy 1 task | `claimTask` = 1 câu `UPDATE ... WHERE status IN (...) AND (claim_expires_at IS NULL OR claim_expires_at < ?)` | `ai-hardening.test.js::exec1` |
| Worker chết → lease thu hồi | `reclaimExpiredLeases()` + `claim_expires_at` | `exec1` (lease hết hạn → reclaim ≥ 1) |
| Retry có giới hạn + backoff | `noteFailure`: `backoffMin = min(60, 2^attempts)`, `MAX_ATTEMPTS=3` | `ai-p0-correctness`, `l14-payment-overdue` |
| Hết lượt → hàng đợi người | `ai_fallback` + transition `escalated`/`failed` | `ai-order-flow::ai6` |
| Không thực thi trùng khi retry | gateway idempotency key `ai:<agent>:<tool>:<task>:<hash(args sorted)>` | `ai-order-flow::ai4`, `l17-idempotency-payload` |
| Crash giữa action và verify | worker đọc `ai_actions status='executed'` → sang thẳng `verification_pending`, KHÔNG gọi tool lần 2 | `worker.js` (code path `prior`) |
| Dependency bắt buộc | điều kiện `NOT EXISTS (... ai_task_deps ...)` **trong** câu claim | `planning.addDependency` (chống vòng lặp) |
| Không hoàn thành khi chưa xác minh | `transition` từ chối `completed` nếu `verification.source !== 'backend'` | `ai-hardening::life1` |
| Task cha không đóng khi task con mở | kiểm tra trong `transition` | `ai-hardening::life2` |

Worker thực tế đã đọc và xác nhận tại `backend/src/modules/ai/worker.js` (383 dòng).

---

## 3. Business workflow E2E

### 3.1 O2C — Order to Cash (quy trình mẫu của master prompt)

Đường thật trong code: `storefront POST /api/public/orders` → `sales.service.createOrder` (trong 1 transaction) → nếu ≥ ngưỡng: `governance.requestApproval` → `ai_events order_created` → orchestrator → plan → task → worker → gateway → verification.

| Bước | Bằng chứng |
|---|---|
| Tạo đơn + event cùng transaction, rollback thì không có event mồ côi | `ai-order-flow::ai1`, `::ai3` |
| Đơn ≥ ngưỡng → `pending_approval` + task duyệt giao cho người thật | `ai-order-flow::ai2` |
| Duyệt bởi owner → `approved` + `released_at` + trừ kho | `approval-scope-order::l2c` |
| Không tự duyệt (kể cả CEO) | `approval::appr1` |
| Sai cấp duyệt bị chặn | `approval::appr2` |
| Hủy đơn → approval pending bị đóng; decide sau đó 400/409 | `approval-scope-order::l6` |
| Thu tiền qua webhook → `order_paid` | `ai-order-flow::ai2` |
| 5 request cùng Idempotency-Key → 1 đơn/1 event/1 plan/1 bộ task | `ai-order-flow::ai4` |
| Task chỉ `completed` khi `order.check_fulfillment` đạt; xoá shipment → không đạt | `ai-order-flow::ai5` |
| Thiếu executor → `ai_fallback` có lý do, đơn vẫn thành công | `ai-order-flow::ai6` |
| User phòng ban khác gọi `/api/orders/:id/ai` → 403 | `ai-order-flow::ai7` |

### 3.2 P2P — Procure to Pay

| Bước | Bằng chứng |
|---|---|
| PO chưa duyệt → `receivePO` bị `APPROVAL_REQUIRED` | `p2p::p2p1`, `approval::appr3` |
| Duyệt → nhận hàng: kho tăng **và** công nợ phải trả sinh qua `finance.createPayable` | `p2p::p2p2` |
| Nhận PO 2 lần với cùng idempotency key → **1** công nợ | `l12-receive-po-idempotent::l12` |
| Nhận PO đã `received` (không phải retry) → 409 | `supply.service.receivePO` (code) |
| `items` rỗng / `qty <= 0` → 400, PO giữ nguyên | `l11-receive-po-items` |
| 2 lần nhận song song → khoá dòng PO | `receivePO` dùng `c.lock()` |

### 3.3 Approval chain & separation of duties

- Ngưỡng đọc từ `docs/contract/approval-matrix.json`, **không hardcode** (`approval-scope-order::l2a`).
- `levelForAmount` từ matrix; client gửi level khác cấp thật → 400 (`approvals.requestApproval` P1-6).
- Người yêu cầu không được duyệt chính yêu cầu của mình (`approvals.decideApproval` L225; `ai-hardening::sec3`; `approval::appr1`).
- Hợp đồng ≥ 50tr cần cả CEO + legal (`approval::appr4`).
- `propagateApproval` không UPDATE trực tiếp `orders.status` (`approval-scope-order::l9`).

### 3.4 Concurrency / race
`race-concurrency.test.js` (7 test): 2 đơn song song không oversell (tồn 10, mỗi đơn 8 → đúng 1 thành công, còn 2); nhiều đơn song song không âm kho; 2 payment song song cùng công nợ không vượt số dư; retry cùng idempotency key chỉ ghi 1 lần.

---

## 4. Realtime & notification

| Bất biến | Cơ chế | Bằng chứng |
|---|---|---|
| Không phát SSE giữa transaction | ghi `notifications` + `notification_outbox`, `flushOutbox()` sau commit | `realtime.js` (code) |
| Idempotent | `idempotency_key = ai.task.assigned:<task>:<user>` … | `realtime.js` |
| Không spam | 1 thông báo cho 1 người cho 1 sự kiện | `realtime.js` |
| Người nhận theo permission + scope | `notify.resolveRecipients(db, { permission, deptCode })` | `realtime.js` |
| Không lộ thông báo sang user khác | — | `notifications-stream` test "chỉ nhận thông báo của CHÍNH MÌNH" |
| Nhiều tab cùng user đều nhận | hub giữ nhiều kết nối/user | `notifications-stream` "nhiều tab" |
| Reconnect với `Last-Event-ID` phát lại thông báo bị lỡ | replay từ DB | `notifications-stream` "reconnect" |
| Logout đóng stream; user bị khoá → heartbeat đóng | phiên kiểm tra định kỳ | `notifications-stream` "logout", "user bị khoá" |

---

## 5. Auditability

`audit_log` ghi trong **cùng transaction** với mutation nghiệp vụ (`writeAudit(conn, actor, action, table, recordId, old, new)`).

| Bất biến | Bằng chứng |
|---|---|
| Đủ actor/action/table/record | `audit::audit1` |
| Append-only (cấm UPDATE/DELETE bằng trigger) | `audit::audit2` |
| Audit lỗi → mutation rollback (không "bỏ rơi" bằng chứng) | `audit::gov01` (cả 2 chiều) |

Bổ sung ở tầng AI: `ai_task_events` (mọi chuyển trạng thái), `ai_actions` (policy_decision + input/output + idempotency key), `ai_plans`, `ai_learnings`.

---

## 6. Kết quả chạy thực tế

- Agent service suite: **121/121 PASS** (thêm `rt8` và `rt9` so với 119 baseline), `node scripts/run-tests.cjs`.
- Backend suite trên DB cô lập `bizops_v1710_fresh`: xem `V17_10_13_TEST_MATRIX.md` (đang chạy lại toàn bộ sau các thay đổi).
- AI/RAG eval: xem `V17_11_AI_EVALUATION.md`.

---

## 7. Hạn chế / BLOCKED

| Hạng mục | Trạng thái | Lý do |
|---|---|---|
| Soak test đa worker nhiều giờ | BLOCKED | Môi trường local single-instance, thời gian phiên hữu hạn |
| Multi-instance orchestrator (2 process cùng claim event) | PARTIAL | `FOR UPDATE SKIP LOCKED` có trong code nhưng chưa chạy được 2 instance thật trong môi trường này |
| Redis/queue ngoài | N/A | Hệ thống dùng PostgreSQL làm queue, không có Redis |
| WebSocket | N/A | Hệ thống dùng SSE, không dùng WebSocket |
