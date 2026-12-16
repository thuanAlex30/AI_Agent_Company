# V17.9 — DATA ARCHITECTURE & TRANSACTION INTEGRITY

---

## 1. Data ownership map

| Domain | Bảng | Repository / truy cập | Service | API |
|---|---|---|---|---|
| IAM | `users`, `refresh_tokens`, `login_throttles` | `common/auth.js` | auth | `/api/auth/*` |
| Scope | `resource_dept` | `common/scope.js` | mọi service ghi trong tx | (nội bộ) |
| Sales | `customers`, `orders`, `order_items`, `quotes`, `contracts` | `modules/sales/service.js` | sales | `/api/orders`, `/api/customers`, `/api/contracts` |
| Supply | `suppliers`, `purchase_orders`, `shipments`, `stock_moves`, `products` | `modules/supply/service.js` | supply | `/api/purchase-orders`, `/api/shipments` |
| Finance | `debts`, `payments`, `expenses`, `transactions` | `modules/finance/service.js` | finance | `/api/debts`, `/api/payments`, `/api/finance/*` |
| Governance | `approvals` | `modules/governance/approvals.js` | approvals | `/api/approvals` |
| Helpdesk | `tickets`, `service_requests`, `ratings` | `modules/helpdesk/service.js` | helpdesk | `/api/cskh/*` |
| AI | `ai_events`, `ai_plans`, `ai_tasks`, `ai_task_events`, `ai_actions`, `ai_fallback`, `ai_learnings`, `ai_context_snapshots` | `modules/ai/*` | orchestrator/worker/gateway | `/api/ai/*` |
| Notification | `notifications`, `notification_outbox` | `common/notify.js` | notify | `/api/notifications/*` |

**Kiểm tra ghi chéo domain:** `resource_dept` là bảng dùng chung có chủ đích (polymorphic), được ghi qua `setBusinessScope` trong transaction của service sở hữu. Không thấy module nào UPDATE bảng nghiệp vụ của domain khác ngoài contract (ví dụ `approvals.propagateApproval` gọi `salesService.releaseOrder` thay vì tự UPDATE `orders` — đúng hướng).

## 2. Transaction boundaries

| Thao tác | Bắt đầu | Kết thúc | Side effect trước commit? | Rollback một phần? |
|---|---|---|---|---|
| Tạo đơn (`createOrder`) | `withTx` | sau audit + scope + items | audit/scope cùng tx | không |
| Duyệt đơn (`decideApproval`) | `db.tx(runIn)` | sau `releaseOrder` + `emitOrder` | event trong cùng tx | không |
| Thanh toán (`recordPayment`) | `withTx` | sau cập nhật debt/expense + audit | audit cùng tx | không |
| AI tool (`gateway.execute`) | `db.tx` | sau `ai_actions` + evidence | tool + evidence cùng tx | không (tool lỗi → rollback cả tx) |
| Worker task | nhiều tx riêng | mỗi bước | claim tách khỏi execute | **CÓ** (xem §3) |
| Thông báo | outbox | `flushOutbox` sau commit | không (outbox) | n/a |

**Đúng nguyên tắc outbox:** `notify` ghi `notification_outbox` trong tx nghiệp vụ và chỉ `hub.publish` sau commit (`notify.js:162-181`, `gov-min.js:112`). Đây là điểm mạnh thật.

## 3. Distributed consistency

| Cơ chế | Có? | Bằng chứng |
|---|---|---|
| Outbox cho event AI | CÓ | `ai_events` + `emitEvent` trong tx nghiệp vụ, `ON CONFLICT(dedupe_key) DO NOTHING` |
| Outbox cho thông báo | CÓ | `notification_outbox` + `flushOutbox` claim nguyên tử |
| Deduplication | CÓ | `dedupe_key`, `idempotency_key UNIQUE` |
| Idempotency key | CÓ | `payments`, `ai_actions`, `ai_tasks`, `notifications` |
| Retry policy | CÓ | `ai_events.attempts` + backoff `noteFailure` (2/4/8 phút) |
| Dead letter | CÓ | `ai_events.status='dead'` + `ai_fallback` |
| Replay | CÓ (hạn chế) | `failover.js:201` đưa 'dead' về 'pending' sau phục hồi |
| Event ordering | Một phần | claim `ORDER BY id`; nhưng **không có version/fencing** cho task |
| Compensation | CÓ | `rejectOrder`, hoàn kho theo ledger, `queueUnallocatedRefund` |
| Reconciliation | CÓ | `runReconciliation` + `reconcilePlanStatus` |

**Không phát hiện silent data loss:** event bắt buộc trong tx ném lỗi để rollback nghiệp vụ (`orchestrator.js:94-104`).

## 4. Data lifecycle

| Giai đoạn | Thực tế |
|---|---|
| Create/Update | có audit (`audit_log` append-only, `agent_ro` không UPDATE/DELETE) |
| Soft delete | `audit_log` append-only; nghiệp vụ chủ yếu dùng trạng thái `cancelled` thay xoá |
| Archive/Retention | `cleanupRefreshTokens` (scheduler); các bảng AI khác **không thấy retention** |
| Export | không có route export |
| Backup/Restore | đã thực hiện ở V17.10–13: `pg_dump -Fc` → `pg_restore` sang DB mới, 72/72 bảng khớp số dòng |
| Migration | `db/migrate.js` chạy tuần tự migration SQL |

**Rủi ro cache/index lưu dữ liệu đã xoá:**
- `ai_context_snapshots` lưu payload context (tới 200000 ký tự) nhưng **không có ai đọc lại** (grep `ai_context_snapshots` chỉ thấy lệnh INSERT trong `context.js:370`). → dữ liệu nhạy cảm tồn tại vô hạn và không bao giờ bị vô hiệu khi quyền bị thu hồi (**F-08**, LOW–MEDIUM về privacy/retention, không rò rỉ vì không có route đọc).
- `kb_chunks` (RAG index) do job ingest ghi; agent đọc qua `agent_ro`. Chưa thấy cơ chế xoá chunk khi tài liệu nguồn bị xoá/thu hồi → nội dung đã thu hồi vẫn có thể được retrieve.

### F-04 (MEDIUM) — `resource_dept` thiếu cho nhiều bản ghi

Quét toàn bộ 24 bảng nghiệp vụ trên `bizops_v1710_test`:
```
customers         rows=120  scoped=20   thieu=100
order_items       rows=163  scoped=81   thieu=82
orders            rows=173  scoped=133  thieu=40
transactions      rows=18   scoped=9    thieu=9
reminder_log      rows=8    scoped=0    thieu=8
approvals         rows=71   scoped=64   thieu=7
contracts         rows=7    scoped=1    thieu=6
qa_checks         rows=4    scoped=0    thieu=4
expenses          rows=13   scoped=9    thieu=4
stock_moves       rows=169  scoped=166  thieu=3
it_incidents      rows=3    scoped=1    thieu=2
shipments         rows=96   scoped=94   thieu=2
TONG: rows=1544  thieu_resource_dept=267
```
**Đánh giá:** phần lớn bản ghi thiếu đến từ dữ liệu do test/seed chèn SQL trực tiếp (đã xác nhận 16 file test có `INSERT INTO customers|orders|order_items`), không phải từ service thật. Hệ quả khi thiếu là **fail-closed** (`assertBusinessScope` → 403 "Khong xac dinh duoc phong ban"), tức là từ chối hợp lệ chứ không rò rỉ. Đây là finding vận hành (dữ liệu cũ không truy cập được) chứ không phải lỗ hổng bảo mật.
Đề xuất: job backfill một lần + hook ghi scope bắt buộc cho mọi INSERT (hoặc trigger `BEFORE INSERT` kiểm tra sự tồn tại của dòng `resource_dept` sau commit).

### F-08 (LOW) — `ai_context_snapshots` ghi mà không đọc
9 dòng hiện tại; mỗi dòng có thể tới 200KB. Không có cơ chế retention. Đề xuất: hoặc dùng để đọc (cache thật), hoặc bỏ ghi/đặt TTL.

## 5. Trạng thái kiểm chứng
- Data ownership: ĐÃ XÁC MINH bằng đọc mã.
- F-04: ĐÃ XÁC MINH bằng truy vấn DB trực tiếp.
- F-08: ĐÃ XÁC MINH bằng grep + truy vấn DB.
- Transaction boundary: ĐÃ XÁC MINH bằng đọc mã (chưa stress lại đồng thời trong phiên này).
