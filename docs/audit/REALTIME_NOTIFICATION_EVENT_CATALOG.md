# REALTIME NOTIFICATION — EVENT CATALOG

> Danh mục sự kiện thông báo **thực tế đang chạy trong mã nguồn**.
> Nguồn: `backend/src/common/notify.js` (định nghĩa hook) + các route gọi hook.
> Mọi số liệu trong tài liệu này đối chiếu được với file:dòng — không có mục nào
> là mô tả dự kiến.

## 0. Kiến trúc truyền tải

| Thành phần | File | Ghi chú |
|---|---|---|
| Hub kết nối | `backend/src/common/notify-hub.js` | `Map<UserId, Set<Subscriber>>` — mỗi user 1 "room" |
| Nghiệp vụ thông báo | `backend/src/common/notify.js` | resolve người nhận, lọc tùy chọn, ghi outbox |
| HTTP + SSE | `backend/src/routes/notifications.js` | REST + `GET /api/notifications/stream` |
| Bảng dữ liệu | `backend/src/db/migrations/014_notifications.postgres.sql` | `notifications`, `notification_preferences`, `notification_outbox` |
| Client | `frontend/src/hooks/useNotifications.js` | `EventSource`, chống trùng, backoff |
| UI | `frontend/src/components/NotificationCenter.jsx`, `frontend/src/tabs/NotificationsTab.jsx` | chuông + trang đầy đủ |

**Chọn SSE thay vì WebSocket** (quyết định có lý do, không phải mặc định):
- Repo **không có** `socket.io`/`ws` trong `package.json` (đã kiểm tra). Thêm
  socket server + client chỉ để đẩy 1 chiều sẽ tăng bề mặt tấn công và thêm
  2 dependency phải vá bảo mật.
- SSE chạy trên HTTP/1.1 sẵn có, dùng **cookie phiên httpOnly** như mọi API khác
  => không có token trong URL/query (không lộ qua log proxy).
- Trình duyệt **tự gửi lại `Last-Event-ID`** khi reconnect => phát lại sự kiện bị lỡ
  mà không phải tự viết logic resume.
- Hạn chế đã biết: 1 chiều (server → client). Mọi thao tác ghi vẫn đi REST, nên
  không cần kênh 2 chiều.

## 1. Định dạng sự kiện SSE

Mỗi frame theo chuẩn `text/event-stream`:

```
id: <notification.id>
event: notification
data: {"id":123,"event_type":"approval.created","category":"approval", ...}
```

| event | Khi nào | data |
|---|---|---|
| `ready` | Ngay sau khi mở kết nối | `{"unread": <số chưa đọc>, "userId": <id>}` |
| `notification` | Có thông báo mới cho user này | object đã `serialize()` (xem §2) |
| `session` | Phiên bị thu hồi / hết hạn | `{"reason": "..."}` → client đóng kết nối, chuyển về màn đăng nhập |
| `heartbeat` | ~25s/lần (comment `: ping`) | không có data — giữ kết nối sống qua proxy |

## 2. Hợp đồng dữ liệu một thông báo

| Trường | Kiểu | Ràng buộc |
|---|---|---|
| `id` | number | khoá chính, cũng là `Last-Event-ID` |
| `event_type` | string | xem §3, dạng `<domain>.<action>` |
| `category` | string | `approval` \| `order` \| `inventory` \| `hr` \| `cskh` \| `system` |
| `priority` | string | `low` \| `normal` \| `high` \| `urgent` (xếp hạng qua `PRIORITY_RANK`) |
| `title` | string | người dùng thấy; **luôn được escape khi render** |
| `body` | string \| null | chi tiết phụ |
| `entity_type` / `entity_id` | string / number \| null | để UI mở đúng bản ghi |
| `link` | string | đường dẫn nội bộ; qua `safeLink()` — chặn `javascript:`, `//host`, absolute URL |
| `read_at` | ISO \| null | null = chưa đọc |
| `created_at` | ISO | UTC |

## 3. Danh mục sự kiện (đã nối vào route — có bằng chứng)

| `event_type` | Category | Priority | Người nhận | Điều kiện scope | Hook | Gọi từ |
|---|---|---|---|---|---|---|
| `approval.created` | approval | `high` nếu cấp `board`/`ceo`, còn lại `normal` | User có `approvals.decide` **và** scope phòng ban **và** `canDecide(level)`; loại trừ chính người đề xuất | `resource_dept` của bản ghi `approvals` | `onApprovalCreated` | `gov-min.js:104` |
| `approval.approved` | approval | `normal` | **Chỉ người đề xuất** (`approval.requester`) | không mở rộng — đúng 1 người | `onApprovalDecided` | `gov-min.js:130` |
| `approval.rejected` | approval | `high` | **Chỉ người đề xuất** | như trên | `onApprovalDecided` | `gov-min.js:130` |
| `ticket.created` | cskh | `urgent` nếu ticket urgent, còn lại `normal` | User có `cskh.tickets.read` trong phòng ban của ticket (fallback `cskh`) | `resource_dept` của `tickets` | `onTicketCreated` | `helpdesk.js:65` |
| `shipment.completed` / `shipment.failed` / `shipment.status_changed` | inventory | `high` nếu `failed`, còn lại `normal` | User có `shipments.read` thuộc phòng `supply` | cố định `supply` | `onShipmentUpdated` | `supply.js:169` |
| `order.created` | order | `normal` | User có `orders.read` trong phòng ban của đơn (fallback `sales`); loại trừ người tạo | `resource_dept` của `orders` | `onOrderEvent` | `sales.js` — POST `/api/orders` ✅ |
| `order.approved` / `order.rejected` | order | `high` nếu `rejected` | như trên | như trên | `onOrderEvent` | hook sẵn sàng — route quyết định đơn chưa gọi |
| `order.paid` | order | `normal` | như trên | như trên | `onOrderEvent` | hook sẵn sàng — route thanh toán chưa gọi |

## 4. Hook đã hiện thực nhưng CHƯA nối route (tồn đọng đã biết)

Đây là phần **trung thực phải ghi rõ** — không tô hồng:

| Hook | Trạng thái | Việc cần làm |
|---|---|---|
| `onDebtDue` | Định nghĩa đầy đủ trong `notify.js`, **chưa** được route nào gọi | Nối vào scheduler nhắc nợ (`scheduler.js`) + `POST /api/debts/:id/remind` |
| `onStockLow` | Định nghĩa đầy đủ, **chưa** được route nào gọi | Nối vào luồng `stock/moves` khi tồn xuống dưới ngưỡng |

Đã kiểm chứng bằng `rg "notify\.on(DebtDue|StockLow)" backend/src` → không có kết quả
trong route. Hai hook này **không** được tính là "đã hoạt động" trong báo cáo nghiệm thu.

## 5. Chống trùng (idempotency) — 2 lớp

1. **Lớp DB**: `notifications` có `UNIQUE (user_id, idempotency_key)`. Khoá được
   sinh theo nghiệp vụ, ví dụ `approval.created:<id>`, `shipment.<id>:<status>`,
   `stock.low:<sku>:<stock>`. Gọi hook 2 lần (retry, double-submit) ⇒ không sinh
   bản ghi thứ hai.
2. **Lớp client**: `useNotifications` giữ `Set` id đã thấy. Cùng `id` đến 2 lần
   (reconnect phát lại) ⇒ badge không nhảy 2 lần.

## 6. Kiểm soát quyền & phạm vi (zero cross-department leakage)

`resolveRecipients(conn, { permission, deptCode, excludeUserId })`:

1. Lấy role của từng user từ DB (không tin client).
2. `roleHas(role, permission)` theo `roles-permissions.json` — sai quyền ⇒ loại.
3. `canAccessDept(scope, deptCode)` — **fail-closed**: thiếu `deptCode` hoặc
   người dùng không có phòng ban đó ⇒ loại. `allDepts` chỉ dành cho role được
   cấp toàn bộ (ceo/owner).
4. Loại trừ `excludeUserId` (người tự thao tác không tự nhận thông báo).

Kiểm chứng: `backend/tests/notifications.test.js` — test "không lộ thông báo
phòng ban khác" và "chỉ người đề xuất nhận kết quả duyệt".

## 7. Transactional outbox

```
BEGIN
  ... ghi nghiệp vụ (order/approval/ticket/shipment) ...
  INSERT INTO notifications (...)
  INSERT INTO notification_outbox (notification_id, status='pending')
COMMIT
→ notify.flushOutbox()  // sau commit mới đẩy SSE
```

Lý do: nếu đẩy SSE **trong** transaction rồi transaction rollback, người dùng đã
thấy thông báo cho một bản ghi không tồn tại. Ngược lại, nếu ghi nghiệp vụ mà
lỗi thông báo lại làm hỏng nghiệp vụ cũng sai. Tách outbox giải quyết cả hai:
nghiệp vụ là nguồn sự thật, thông báo là hệ quả có thể phát lại.

## 8. Phục hồi sau mất kết nối

| Tình huống | Hành vi |
|---|---|
| Mạng chập chờn | `EventSource` tự nối lại; server phát lại từ `Last-Event-ID` |
| Nối lại thất bại > 5 lần | Client đóng hẳn, chờ backoff `min(30s, 2s × lần)` rồi mở lại |
| Trạng thái UI | `live` / `connecting` / `retrying` / `offline` / `idle` — **không bao giờ im lặng** |
| Trình duyệt không hỗ trợ SSE (hoặc jsdom) | `state='offline'`, dữ liệu lấy qua REST; UI hiện "Chỉ tải lại tay" |
| Phiên bị thu hồi | Server bắn `session` → client đóng, chuyển về đăng nhập |
| Tab bị ẩn / mở nhiều tab | Mỗi tab 1 kết nối riêng, đóng khi unmount (không rò rỉ) |

## 9. Kiểm thử đang bảo vệ catalog này

| File | Số test | Nội dung |
|---|---|---|
| `backend/tests/notifications.test.js` | 13 | outbox, idempotency, room isolation, XSS, open-redirect, IDOR, mark-as-read, pagination, scope, order.created |
| `frontend/src/components/notifications.test.jsx` | 14 | badge, dropdown, Escape/click-ngoài, XSS escape, ưu tiên, relTime |
| `frontend/src/hooks/useNotifications.test.jsx` | 15 | SSE lifecycle, chống trùng, reconnect, đóng khi unmount, optimistic rollback, không mất dữ liệu form, reload hợp nhất |
| `frontend/src/components/motion.test.jsx` | 13 | CountUp (kể cả khi không có rAF), chọn dòng, highlight realtime, giữ trang |

Chạy:

```bash
cd backend && node scripts/run-tests.cjs
cd frontend && npx vitest run
```
