# V17.9 — EVENT-DRIVEN SYSTEM INTEGRITY

---

## 1. Kiến trúc sự kiện thực tế

Hệ thống dùng **outbox trong PostgreSQL** (`ai_events`) + poll/claim, không dùng message broker ngoài.
Ngoài ra có **SSE** (`notify-hub`) cho realtime một chiều, và **notification_outbox** cho thông báo.

```
Nghiệp vụ (trong tx) ──emitEvent──► ai_events (pending, dedupe_key UNIQUE)
                                        │
                          claimEvents (FOR UPDATE SKIP LOCKED + lease)
                                        ▼
                              orchestrator.handleEvent
                                        │
                     ┌──────────────────┴──────────────────┐
                     ▼                                     ▼
              ai_plans → ai_tasks                     ai_fallback (người)
                     │
              worker.claimTask (lease) → gateway.execute → verification
```

## 2. Event contract

| Thuộc tính | Thực tế | Đánh giá |
|---|---|---|
| Producer ownership | `common/order-events.js` là điểm phát duy nhất cho đơn; `orchestrator.emitEvent` tổng quát | TỐT (một cửa) |
| Consumer ownership | `orchestrator.handleEvent` là consumer duy nhất | TỐT |
| Schema version | Không có `event_version` trong payload | **HẠN CHẾ** — đổi payload có thể phá consumer cũ |
| Dedupe | `dedupe_key UNIQUE` + `ON CONFLICT DO NOTHING` | TỐT |
| Event authorization | `dept_code` lưu cùng event; khi tạo plan/task dùng `dept_code` đó | Ổn, nhưng không kiểm lại quyền người nhận tại thời điểm xử lý |
| Event replay | Chỉ replay 'dead' trong `failover` sau phục hồi | HẠN CHẾ nhưng có |

## 3. Các kịch bản phục hồi bắt buộc

| # | Tình huống | Hành vi thực tế | Kết luận |
|---|---|---|---|
| 1 | Event phát nhưng consumer chưa nhận | Event nằm `pending` trong DB, cron `*/5` sẽ claim | AN TOÀN |
| 2 | Consumer nhận nhưng chưa commit | `claimEvents` set `processing` + lease; nếu tx rollback, lease hết hạn → trả `pending` (`orchestrator.js:115-118`) | AN TOÀN |
| 3 | Consumer commit nhưng chưa ack | `handleEvent` chạy xong mới `finishEvent`; lặp lại thì phải idempotent. Task có `idempotency_key`, plan/task tạo qua key ổn định | AN TOÀN CÓ ĐIỀU KIỆN |
| 4 | Event xử lý hai lần | dedupe theo `idempotency_key` của task; nhưng `handleEvent` có thể tạo plan mới nếu plan cũ không còn 'running' | CẦN THEO DÕI |
| 5 | Event cũ đến sau event mới | Không có version/thứ tự nghiệp vụ; xử lý theo `id` | **HẠN CHẾ** |
| 6 | Người nhận không còn quyền khi event gửi | Task vẫn được tạo; khi thực thi `policy.decide` + `worker.executorFor` kiểm lại quyền → fail-closed sang người | AN TOÀN |

## 4. Findings

### F-05 (MEDIUM) — Backlog `ai_events` không có cảnh báo theo tuổi
Trạng thái thật trên `bizops_v1710_test`:
```
done|141   pending|41
oldest pending: 2026-12-16 08:37:38+07  →  newest: 2026-12-16 12:42:25+07
```
`queueStatus` **có tính** `oldest_pending_age_sec` (`orchestrator.js:560`) và trả về ở `/api/ready` và control-tower, nhưng **không có ngưỡng, không có cảnh báo, không có ai_fallback nào** khi backlog già đi. Nghĩa là event có thể tồn đọng hàng giờ mà không ai bị đánh thức; chỉ có log khi cron claim được việc.

Đề xuất: ngưỡng cảnh báo (ví dụ > 15 phút → `notify` cho orchestrator owner + `ai_fallback` severity high), và đưa `oldest_pending_age_sec` vào health check của control tower với trạng thái degraded.

### F-02 liên quan (HIGH) — task không bao giờ tới tay ai
154 task `queued`, `assignee_agent IS NULL`, `assignee_user IS NULL`, `ai_fallback` liên quan = **0**. Worker chỉ lấy task có `assignee_agent IS NOT NULL`, nên các task này bị treo vĩnh viễn trong khi hệ thống báo "không có lỗi". Đây là dạng "event được xử lý nhưng hệ quả không được thực thi" — mất mát âm thầm ở tầng sự kiện dù `ai_events` đã `done`.

### F-01 liên quan (HIGH) — fencing thiếu ở consumer cuối (worker)
Đã tái hiện: worker hết lease ghi đè claim của worker mới. Với event outbox thì lease được tôn trọng (`claimEvents` UPDATE có điều kiện và `finishEvent` theo id), nhưng với `ai_tasks` thì thiếu điều kiện `claimed_by`. Chi tiết ở `V17_9_CORE_ARCHITECTURE.md` §5.

## 5. Nguồn sự thật cho mỗi trạng thái nghiệp vụ

| Trạng thái | Nguồn có thẩm quyền | Ghi chú |
|---|---|---|
| Đơn hàng | `orders.fulfillment_status` + `payment_status` | `status` cũ là giá trị dẫn xuất |
| Duyệt | `approvals.status/decided_by/decided_at` | |
| Task AI | `ai_tasks.status` + `ai_task_events` | |
| Hành động AI | `ai_actions` | |
| Thông báo | `notifications` (+ outbox) | |
| Realtime UI | SSE — chỉ là bản sao, không phải nguồn | `notify-hub` không giữ trạng thái nghiệp vụ |

Frontend/worker/backend không thấy tự giữ trạng thái xung đột: frontend đọc lại qua REST; worker cập nhật qua state machine.

## 6. Trạng thái kiểm chứng
- Kiến trúc event: ĐÃ XÁC MINH (đọc mã + DB).
- F-05: ĐÃ XÁC MINH bằng truy vấn DB (41 pending, có tuổi backlog).
- F-01: ĐÃ TÁI HIỆN.
- F-02: ĐÃ XÁC MINH bằng truy vấn DB.
- Kịch bản 4/5 (double-delivery, out-of-order): đánh giá bằng đọc mã, CHƯA có test tái hiện.
