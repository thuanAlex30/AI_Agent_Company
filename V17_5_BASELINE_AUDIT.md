# V17.5 — Baseline Audit (Phase A)

- Thời điểm: 2026-12-15 20:34 UTC+7
- Branch: `main`
- HEAD trước khi bắt đầu: `189d3288bbf66852a542b274f7005b387e87bff9` (`ai-agent`)
- Trạng thái trước khi bắt đầu: working tree sạch. Các thay đổi v17.4 (order outbox, playbook, timeline, test) đã được commit ở HEAD.
- Không reset / force-push / đổi lịch sử. Không commit/push khi chưa được yêu cầu.

## Phạm vi đã audit (truy vết API → service → DB → event → agent → frontend)

- Backend: 14 domain modules (`ai`, `finance`, `governance`, `helpdesk`, `hr`, `iam`, `it`, `marketing`, `product`, `qa`, `risk`, `sales`, `supply`), 21 migrations PostgreSQL.
- AI core: `orchestrator.js`, `order-playbook.js`, `order-timeline.js`, `tasks.js`, `worker.js`, `verification.js`, `gateway.js`, `policy.js`, `tools.js`, `context.js`, `planning.js`, `replan.js`, `realtime.js`, `scope-guard.js`, `business-graph.js`, `decision.js`, `failover.js`, `registry.js`, `workforce.js`, `diagnose.js`, `reasoning.js`.
- Outbox/scheduler/notify: `common/order-events.js`, `common/scheduler.js`, `common/notify.js`, `common/notify-hub.js`.
- Auth/RBAC: `common/scope.js`, `modules/iam/`, `docs/contract/roles-permissions.json`, `approval-matrix.json`.
- Frontend: `frontend/src/tabs/*`, `components/*`, `hooks/useNotifications.js`, `App.jsx`; storefront `storefront/src`.
- Test: 65 file backend, `backend/scripts/verify.js`, `agent_svc` suite.

## Điều đã có và hoạt động thật

1. **Transactional outbox cho đơn hàng** — `common/order-events.js` + `orchestrator.emitEvent(conn,…)` ghi `ai_events` cùng transaction của business mutation. Storefront, ERP, approval, payment, cancel, refund, shipment, ticket đều đã phát event; `dedupe_key` + `ON CONFLICT DO NOTHING`.
2. **Playbook đơn hàng xác định** — `order-playbook.js` tạo plan/task có idempotency key ổn định, không đi qua LLM.
3. **Task lifecycle có state machine + lease + retry + fallback** — `tasks.js` `TASK_FLOW`, `worker.js` claim/lease, `ai_fallback` khi thiếu executor.
4. **Policy/RBAC/scope** — `policy.js` + `gateway.js` + `scope-guard.js`; Level 3 (`approval.decide`, payments, IAM) bị cấm tự động; `NEVER_AUTONOMOUS`.
5. **Realtime hiện tại là SSE** — `routes/notifications.js:141-229` + `common/notify-hub.js`; auth bằng Bearer/cookie httpOnly, heartbeat kiểm tra session mỗi 25s, revocation gửi `session` event; `Last-Event-ID` replay; persistence qua `notifications` + `notification_outbox`; multi-tab sync bằng BroadcastChannel.
6. **Observability cơ bản** — `/api/ready` và control tower có `queueStatus()` (pending events, oldest, executor); structured logger có `request_id`.

## P0 — phải sửa trước khi nhận V17.5 hoàn thành

### P0-1. Approval task có thể bị xác minh sai (false completion)
- `order-playbook.js:194-202`: task `:approval` dùng `tool`/`verification = order.check_fulfillment`.
- `order-playbook.js:38,63`: với `fulfillment_status='pending_approval'`, `needsRelease=false` ⇒ `gaps=[]`, `ok=true`.
- `verification.js:83-97` trả `verified:true` mà không đọc bảng `approvals`.
- Hệ quả: worker (`worker.js:183-197`) có thể đưa task thành `completed` dù chưa có quyết định duyệt. Vi phạm trực tiếp nguyên tắc "không hoàn thành khi chưa có bằng chứng".
- Fix tối thiểu: tách tool/verification `order.approval_state`, đọc approval record + decided_by + authority + entity state + audit; task approval dùng verifier này.

### P0-2. Verification handler nuốt lỗi DB thành "không có dữ liệu / count 0"
- `order-playbook.js:30-36`: `.catch(() => ({c:0}))`, `.catch(() => [])`, `.catch(() => ({s:0}))`.
- Lỗi DB trong lúc xác minh được báo là business-gap hoặc business-success, không phân biệt được `db_error` với "thực sự không có dữ liệu".
- Fix: để lỗi propagate hoặc trả `{db_error}`; verification trả `verification_error` (retry có giới hạn / human handoff), không trả success.

### P0-3. Verifier không khớp action cho nhiều event
- `order-playbook.js:216-260`: `order_rejected`, `order_cancelled`, `order_refunded`, `ticket_created`, `shipment_status` đều dùng chung `order.check_fulfillment`.
- Với đơn bị hủy/từ chối, `needsRelease=false` ⇒ verifier "đạt" dù chưa chứng minh hoàn kho/hoàn tiền/phản hồi ticket. `order_paid` lại thất bại khi task chỉ yêu cầu đối chiếu.
- Fix: verification theo action (`order.reversal_state`, `order.refund_state`, `ticket.state`, `shipment.state`, `payment.reconcile_state`).

## P1 — cần thiết cho production readiness

1. **Outbox ngoài transaction** — `notify.js` phát một số event best-effort ngoài `conn`; cron `scheduler.js` emit event không có transaction nghiệp vụ. Đơn hàng/approval/payment thì đã đúng. Cần rà từng callsite và đưa vào transaction hoặc ghi rõ là "notification-only" (không phải business event).
2. **Worker retry sau crash** — `worker.js:161-197`: action commit rồi verification nằm ngoài transaction. Lease reclaim (`worker.js:222-232`) chạy lại task; gateway dedupe theo `task:${id}:${tool}` nên không ghi trùng, nhưng attempts tăng và có thể bị đẩy sang human dù action đã thành công. Cần kiểm tra `ai_actions` executed trước khi thực thi lại.
3. **Generic verification path** — `verification.js:120-129` chấp nhận `entity.verified===true` là success cho mọi tool chưa có case riêng; `gateway.verifyEntity` (`gateway.js:105-127`) default chỉ kiểm tra tồn tại row. Cần fail-closed: tool chưa có business verifier ⇒ `verified:false`.
4. **Reminder verifier** — `verification.js:69-75`: đếm mọi reminder_log trong 1 giờ, không lọc theo debt/action. Có thể xác minh nhầm.

## Realtime: hiện trạng so với yêu cầu V17.5

- **Có**: SSE authenticated, in-memory hub, outbox persistence, per-user isolation, session revocation, replay `Last-Event-ID`, unread count, multi-tab sync, notification center/toast.
- **Không có**: Socket.IO/WebSocket, Redis adapter, room `user:/department:/role:/entity:/approval:/task:`, event version/correlation id trên socket frame, delivery ack/metrics, cross-instance fan-out, storefront realtime, live dashboard updates (hiện vẫn reload tay).
- Đánh giá: triển khai Socket.IO là hạng mục kiến trúc lớn, không thể làm "thêm vài event" an toàn trong một lượt. Cần giữ SSE làm transport chuẩn đã được kiểm chứng, chuẩn hóa event contract + scope + delivery/replay trên nền tảng hiện có trước, rồi mới xem xét adapter nếu có nhiều instance. Không tự thêm Redis khi compose hiện tại chỉ có 1 backend và chưa có nhu cầu vận hành được chứng minh.

## Dependency map (tóm tắt)

```
POST /api/public/orders ──┐
POST /api/orders (ERP) ───┼→ orders mutation + ai_events (tx)
approval decide ──────────┤       │
payment/cancel/refund ────┘       ↓
                       setImmediate kick / cron 5' → orchestrator.runOnce
                                ↓
                       handleOrderEvent (deterministic)
                                ↓
                       ai_plans + ai_tasks (idempotent)
                                ↓
                       worker → policy/gateway → ai_actions
                                ↓
                       verification.js (DB re-read) → ai_tasks state
                                ↓
                       notify/flushOutbox → SSE hub → frontend
```

## Kết luận Phase A

Kiến trúc nền đã có đủ để mở rộng: không tạo orchestrator mới, không đưa SQLite lại, không rebuild module chạy tốt. Ưu tiên Phase B là sửa P0-1/P0-2/P0-3 (execution integrity), sau đó mới chuẩn hóa event/context trace và realtime contract. Mọi thay đổi phải giữ nguyên RBAC/scope/PostgreSQL-only và có regression test thật.
