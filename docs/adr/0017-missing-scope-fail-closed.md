# ADR-0017: Bản ghi thiếu `resource_dept` — fail-closed kể cả với `allDepts`

Ngày: 2026-12-10 | Trạng thái: chấp nhận | Liên quan: [L1], ADR-0013, ADR-0014

## Bối cảnh

`assertBusinessScope` tra 403 khi bản ghi chưa có dòng trong `resource_dept`
(fail-closed). Câu hỏi đặt ra khi rà lại: với vai `owner`/`ceo` (`allDepts = true`),
có nên cho qua khi thiếu dòng không?

## Quyết định

**Không.** `owner`/`ceo` vẫn bị 403 khi bản ghi chưa gán phòng ban.

Lý do:

1. Thiếu dòng `resource_dept` là **bug dữ liệu**, không phải "phạm vi rộng". Cho
   owner/ceo qua sẽ biến bug đó thành trạng thái bình thường, và bug chỉ lộ ra khi
   một user thường gặp 403.
2. `allDepts` là quyết định về **phạm vi đọc**, không phải về **tính toàn vẹn dữ
   liệu**. Hai khái niệm này phải tách (ADR-0014 §2 fail-closed).
3. Nếu cho qua, `scopedList` (JOIN `resource_dept`) và `assertBusinessScope`
   (theo id) sẽ **bất nhất**: owner thấy danh sách rỗng nhưng GET theo id lại 200.

## Cách phát hiện

- Invariant `I9` trong `docs/contract/invariants.sql`: bảng nghiệp vụ có dòng mà
  không có `resource_dept` (giới hạn ở dữ liệu do luồng storefront ghi: `orders`
  có `source='storefront'`, `order_items` của các đơn đó, `tickets`,
  `service_requests`) ⇒ fail.
- `verify.js` kiểm tra `invariants.sql` có `I9` và có kiểm tra `NOT EXISTS`.
- `tests/scope-public-writes.test.js` ([L1]) khoá hành vi: mọi bản ghi tạo từ
  storefront/helpdesk phải có dòng scope.

## Hệ quả

- Migration `010_backfill_scope_gaps` (cả 2 dialect) lấp các dòng thiếu.
- Mọi luồng ghi mới phải gọi `setBusinessScope` trong cùng transaction; `createTicket`
  tự gán scope nên không phụ thuộc nơi gọi.
- **Rủi ro**: dữ liệu cũ chưa backfill ⇒ 403 với mọi vai, kể cả CEO. Đây là chủ ý:
  lỗi phải lộ ra thay vì im lặng.
