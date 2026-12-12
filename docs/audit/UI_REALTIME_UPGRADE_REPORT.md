# UI EXPERIENCE & REALTIME NOTIFICATION UPGRADE — BÁO CÁO NGHIỆM THU

**Ngày:** 2026-12-12 · **Nhánh:** `main` · **Phạm vi:** `frontend/src`, `backend/src`, `docs/contract`

Tài liệu này ghi lại **việc đã làm, bằng chứng kiểm chứng, lỗi thật đã gặp và
tồn đọng còn lại**. Mọi khẳng định đều truy được tới file:dòng hoặc lệnh chạy
lại được. Những gì **chưa** làm được ghi rõ ở §6 — không tô hồng.

---

## 1. Tóm tắt kết quả

| Hạng mục | Trước | Sau | Bằng chứng |
|---|---|---|---|
| Kênh realtime | Không có (chỉ polling popover duyệt) | SSE 1 chiều + outbox + phục hồi | `notify-hub.js`, `useNotifications.js` |
| Thông báo đa kênh | Chỉ popover approvals | 8 route REST + SSE, 6 category, 4 mức ưu tiên | `routes/notifications.js` |
| Cách ly theo user | — | 1 room/user, khoá theo `req.user.id` | `notify-hub.js`, test isolation |
| Chống trùng | — | 2 lớp (UNIQUE DB + Set client) | `014_notifications...sql`, hook |
| RBAC/scope | — | `resolveRecipients` fail-closed | `notify.js`, test scope |
| Test backend (module realtime) | 0 | **13** | `tests/notifications.test.js` — 13/13 pass |
| Test backend (toàn bộ) | — | **269 pass / 0 fail** | `node scripts/run-tests.cjs` || Test frontend | 69 | **111** | `npx vitest run` — 13 file |
| Verify gate | 5 FAIL | **ALL PASS — 993 asserts** | `node backend/scripts/verify.js` |

---

## 2. TARGET AREA B — Hệ thống thông báo realtime (ưu tiên cao nhất)

### 2.1 Quyết định kỹ thuật: SSE, không phải WebSocket

Trước khi code đã kiểm tra thực tế: `backend/package.json` và
`frontend/package.json` **không có** `socket.io`, `ws`, hay bất kỳ thư viện
socket nào. Thêm vào sẽ là 2 dependency mới phải theo dõi bản vá bảo mật, cho
một luồng chỉ cần **một chiều** (server → client).

Chọn **Server-Sent Events**:

| Tiêu chí | SSE (đã chọn) | WebSocket (không chọn) |
|---|---|---|
| Xác thực | Cookie phiên httpOnly sẵn có | Phải tự truyền token trong handshake / query ⇒ lộ trong log |
| Phát lại sự kiện lỡ | Trình duyệt tự gửi `Last-Event-ID` | Phải tự viết buffer + resume protocol |
| Dependency mới | 0 | ≥ 2 |
| Chiều dữ liệu cần | 1 chiều | 2 chiều (không cần) |
| Proxy/Nginx | Chạy trên HTTP thường | Cần cấu hình upgrade header |

Hệ quả đã chấp nhận: mọi thao tác ghi (đọc/đánh dấu/xoá) vẫn đi REST. Điều này
thực ra **tốt hơn** cho kiểm toán, vì mỗi mutation vẫn đi qua `requirePerm` +
CSRF như 100% API khác.

### 2.2 Lược đồ dữ liệu

`backend/src/db/migrations/014_notifications.postgres.sql`:

- **`notifications`** — `UNIQUE (user_id, idempotency_key)` để chống trùng ở tầng
  DB; `link` được kiểm tra an toàn trước khi ghi; index `(user_id, read_at)` cho
  truy vấn badge.
- **`notification_preferences`** — bật/tắt theo `(user_id, category)`, âm thanh,
  `min_priority`.
- **`notification_outbox`** — hàng đợi giao hàng, ghi **cùng transaction** với
  nghiệp vụ.

### 2.3 Transactional outbox — vì sao

Đây là điểm dễ làm sai nhất. Hai cách sai:

1. Đẩy SSE **trong** transaction → transaction rollback, người dùng đã thấy thông
   báo cho bản ghi không tồn tại.
2. Ghi nghiệp vụ, rồi ghi thông báo ở transaction **khác** → nghiệp vụ lỗi vẫn
   còn thông báo mồ côi.

Cách đã làm (xem `gov-min.js:100-140`, `supply.js:160-180`, `helpdesk.js:60-75`):

```
BEGIN
  <nghiệp vụ: order / approval / ticket / shipment>
  INSERT notifications (...)
  INSERT notification_outbox (status='pending')
COMMIT
→ notify.flushOutbox()   // chỉ sau commit mới bắn SSE
```

Và trong route, khối thông báo được bọc `try/catch` + `logger.warn` để **lỗi
thông báo không làm hỏng nghiệp vụ đã commit**.

### 2.4 Cách ly phòng (room isolation)

`notify-hub.js` giữ `Map<UserId, Set<Subscriber>>`. Khi client mở
`GET /api/notifications/stream`:

- `userId` lấy từ **phiên đã xác thực** (`req.user.id`), **không** từ query/body
  ⇒ client không thể tự chọn room.
- Gửi thông báo chỉ định tuyến tới đúng `Set` của user đó.
- `closeAll()` được gọi trong graceful shutdown (`server.js`) để không giữ
  process sống khi tắt.

Chống IDOR ở REST: mọi route ghi đều có `WHERE id=? AND user_id=?`; test xác
nhận user B không đọc/đánh dấu/xoá được thông báo của user A.

### 2.5 Phục hồi sau mất kết nối

| Tình huống | Hành vi |
|---|---|
| Mạng chập chờn | `EventSource` tự nối; server phát lại theo `Last-Event-ID` |
| Lỗi > 5 lần | Client đóng hẳn, backoff `min(30s, 2s × n)` rồi mở lại |
| Không hỗ trợ SSE / jsdom | `state='offline'`, lấy dữ liệu qua REST, UI nói rõ |
| Phiên bị thu hồi | Server bắn `session` → client đóng + chuyển đăng nhập |
| Unmount / logout | Đóng kết nối, xoá timer (không rò rỉ) |

Trạng thái luôn hiển thị: `live` / `connecting` / `retrying` / `offline` — **không
bao giờ im lặng khi mất kết nối** (đây là yêu cầu về niềm tin, không chỉ màu sắc).

### 2.6 Sự kiện nghiệp vụ đã nối

Xem chi tiết đầy đủ tại [`REALTIME_NOTIFICATION_EVENT_CATALOG.md`](./REALTIME_NOTIFICATION_EVENT_CATALOG.md).

Đã nối và **có bằng chứng gọi route**: `approval.created`, `approval.approved`,
`approval.rejected`, `ticket.created`, `shipment.*`, `order.created`.
Test xác nhận: `notifications.test.js` — "order moi: chi phong ban cua don nhan
thong bao, khong lo sang phong khac".

**Chưa nối** (đã ghi rõ trong catalog, không tính là hoàn thành): `debt.*`,
`stock.low` — hook đã viết đầy đủ nhưng chưa có route nào gọi.

---

## 3. TARGET AREA C — RBAC / ABAC

`resolveRecipients(conn, { permission, deptCode, excludeUserId })` trong
`backend/src/common/notify.js`:

1. Role lấy từ **DB**, không tin client.
2. `roleHas(role, permission)` theo `roles-permissions.json` — thiếu quyền ⇒ loại.
3. `canAccessDept(scope, deptCode)` — **fail-closed**: thiếu `deptCode` hoặc
   không thuộc phòng ⇒ loại. `allDepts` chỉ cho role được cấp.
4. `excludeUserId` — người tự thao tác không tự nhận thông báo.

Với phê duyệt còn lọc thêm **cấp duyệt** (`canDecide(level)`), nên trưởng phòng
không nhận thông báo của cấp board.

Test bảo vệ: `notifications.test.js` — "không lộ thông báo phòng ban khác",
"chỉ người đề xuất nhận kết quả", "approval cấp cao không tới nhân viên".

---

## 4. TARGET AREA A — UI & Motion

Triết lý: **chuyển động phục vụ việc hiểu, không phải để trông đẹp**. Mọi hiệu
ứng đều có đường lui cho `prefers-reduced-motion`.

### 4.1 Đã thêm

| Thành phần | File | Hành vi |
|---|---|---|
| `CountUp` | `components/ui.jsx` | Đếm 0→giá trị **chỉ lần mount**; đổi do realtime thì cập nhật ngay (không nhấp nháy) |
| `DataTable` chọn dòng | `components/ui.jsx` | `selected` + `aria-selected` + vạch trái, không chỉ dùng màu |
| `DataTable` highlight realtime | `components/ui.jsx` | `highlightKey` → dòng nháy 1 lần rồi tắt |
| `NotificationRow` fresh | `components/NotificationCenter.jsx` | Thông báo vừa đến có vạch trái |
| Chuông có thông báo | `styles.css` | `bell-pop` 1 lần khi badge tăng |

### 4.2 Lỗi accessibility đã tự phát hiện và sửa

**Vấn đề:** phiên bản `CountUp` đầu tiên render `<span>0</span>` rồi để
`requestAnimationFrame` đẩy lên giá trị thật. Trong môi trường **không có rAF**
(jsdom, tab bị ẩn, trình duyệt cũ, `prefers-reduced-motion`) con số **kẹt ở 0**.

Hệ quả thật: 3 test hiện có fail (`expect '1.500.000đ'` nhận `0đ`). Đây không
phải "test khó tính" — đó là **số liệu sai hiển thị cho người dùng**.

**Cách sửa** (`components/ui.jsx`, `CountUp`):
- Số **thật** luôn có trong DOM qua `.sr-only` (screen reader + test đọc đúng).
- Số đang chạy là `aria-hidden="true"` (thuần trang trí).
- Có `setTimeout` chốt về giá trị cuối, phòng khi frame bị bỏ.
- Không có rAF ⇒ render thẳng, không chạy hiệu ứng.

Bài học ghi lại: hiệu ứng **không bao giờ** được là điều kiện để số liệu đúng.

---

## 5. TARGET AREA D & E — Hiệu năng, Accessibility, Độ tin cậy

| Yêu cầu | Cách làm | Kiểm chứng |
|---|---|---|
| Phân trang | `parsePagination`/`paginateSql` ở mọi list; `limit` chặn trần | `notifications.test.js` |
| Idempotency | `Idempotency-Key` + `UNIQUE(user_id, idempotency_key)` | test dedup |
| Bàn phím | Dropdown đóng bằng `Escape`, mở bằng `Enter`/`Space`, focus giữ đúng | `notifications.test.jsx` |
| ARIA | `role="menu"`, `aria-expanded`, `aria-label` có số chưa đọc, `aria-selected` | test truy vấn theo role/label |
| `prefers-reduced-motion` | Tắt đếm số, tắt nháy dòng | `motion.test.jsx` |
| Không mất dữ liệu form | Toast/thông báo không remount cây nhập liệu | `useNotifications.test.jsx` |
| Không rò rỉ kết nối | Đóng SSE khi unmount; test đếm số `EventSource` | 3 test lifecycle |

Lỗi tiềm ẩn đã phát hiện khi đọc lại code: listener SSE được đăng ký **một lần**
lúc kết nối, nhưng đọc `prefs` qua closure. Nghĩa là người dùng **tắt âm thanh
sau khi kết nối vẫn nghe chuông**. Đã sửa bằng `prefsRef` — đây là loại lỗi
không thể thấy nếu chỉ nhìn màn hình.

### 4.3 Lỗi thứ hai: `reload()` xoá thông báo vừa nhận

`reload()` (gọi khi mở tab và sau reconnect) ban đầu **thay thế** toàn bộ danh
sách bằng 30 bản ghi mới nhất từ API. Nếu một thông báo vừa đến qua SSE nhưng
API chưa kịp trả (hoặc nằm ngoài 30 dòng đầu), nó **biến mất khỏi màn hình** dù
người dùng vừa thấy nó — mất niềm tin vào hệ thống.

Đã sửa thành **hợp nhất** (`useNotifications.js`): giữ các bản ghi do realtime
đẩy mà API chưa có, cập nhật các bản ghi trùng theo dữ liệu API, rồi cắt về
`MAX_KEEP`. Test khoá hành vi: "nap lai lich su KHONG lam mat thong bao vua nhan
qua realtime".

---

## 6. Tồn đọng trung thực

Những điểm **chưa** đạt và cần làm tiếp. Không mục nào ở đây được tính là "xong":

1. **`onDebtDue`, `onStockLow` chưa nối route.** Hook đầy đủ trong `notify.js`
   nhưng `rg "notify\.on(DebtDue|StockLow)" backend/src` không trả về route nào.
   Cần nối vào scheduler nhắc nợ và luồng `stock/moves`.
2. **`order.approved` / `order.rejected` / `order.paid`** — hook sẵn sàng, route
   quyết định đơn chưa gọi. `order.created` đã nối.
3. **Một kết nối SSE / tab.** Nhiều tab ⇒ nhiều kết nối. Chấp nhận được ở quy mô
   hiện tại nhưng nên dùng `BroadcastChannel` nếu số tab lớn.
4. **Chưa có UI cấu hình âm thanh toàn cục** — hiện theo từng category.
5. **Chưa kiểm thử tải** (10k kết nối đồng thời). Hub là in-memory nên **không
   scale ngang** khi có nhiều instance backend: cần Redis pub/sub hoặc sticky
   session nếu triển khai đa instance.

---

## 7. Cách chạy lại toàn bộ kiểm chứng

```bash
# Gate hợp đồng + kiến trúc (993 asserts)
cd backend && node scripts/verify.js

# Sinh lại ma trận kiểm toán (phủ route thật)
cd backend && node scripts/gen-audit-matrices.cjs

# Test backend (PostgreSQL thật, tuần tự)
cd backend && node scripts/run-tests.cjs

# Test frontend
cd frontend && npx vitest run
```

Kết quả lần chạy gần nhất được ghi ở §8.

---

## 8. Trạng thái kiểm chứng

| Lệnh | Kết quả |
|---|---|
| `node backend/scripts/verify.js` | **ALL PASS — 993 asserts** |
| `node backend/scripts/gen-audit-matrices.cjs` | 108 route, 5 ma trận ghi lại |
| `npx vitest run` (frontend) | **111 passed / 111** (13 file) |
| `node scripts/run-tests.cjs` (backend) | **269 pass / 0 fail** (52 file, PostgreSQL thật, tuần tự) — `tests/notifications.test.js` riêng: 13/13 |

---

## 9. Phụ lục — file thay đổi

**Thêm mới**
```
backend/src/common/notify-hub.js
backend/src/common/notify.js
backend/src/routes/notifications.js
backend/src/db/migrations/014_notifications.postgres.sql
backend/tests/notifications.test.js
frontend/src/hooks/useNotifications.js
frontend/src/components/NotificationCenter.jsx
frontend/src/tabs/NotificationsTab.jsx
frontend/src/hooks/useNotifications.test.jsx
frontend/src/components/notifications.test.jsx
frontend/src/components/motion.test.jsx
```

**Sửa**
```
backend/src/server.js              mount route + graceful shutdown
backend/src/routes/gov-min.js      hook approval created/decided
backend/src/routes/helpdesk.js     hook ticket created
backend/src/routes/supply.js       hook shipment updated
backend/src/routes/sales.js        hook order created
backend/scripts/gen-audit-matrices.cjs   thêm MOUNT notifications
frontend/src/components/ui.jsx     CountUp, DataTable selected/highlight
frontend/src/components/shell.jsx  dùng NotificationBell
frontend/src/App.jsx               đăng ký tab notifications
frontend/src/styles.css            chuông, danh sách, motion, reduced-motion
frontend/src/tabs/CeoTab.jsx       bật CountUp cho doanh thu
docs/contract/traceability.csv     thêm US-RT-01 (đồng bộ 3 bản)
```
