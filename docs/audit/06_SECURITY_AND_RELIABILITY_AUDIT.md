# Security & reliability audit

Đây là kiểm tra có mục tiêu source/API contract, không phải penetration test hoặc chứng nhận bảo mật production. Không đọc secret, không sửa provider hoặc cấu hình sandbox; không phát sinh giao dịch thực.

## Biên tin cậy hiện có cần duy trì

- ERP `api.js`: cookie session, CSRF header, refresh single-flight, generation và abort guards. `App.jsx` menu/tab filter là UX để dẫn tới module có quyền, không phải ranh giới bảo mật. Backend scoped permissions và ownership vẫn là thẩm quyền.
- Storefront `services/http.js`: retry GET có giới hạn; POST không retry mù; public catalog cache allowlist, không cache request có header xác minh, order lookup no-store ở server. `services/customer.js` quản lý phiên khách riêng; `services/api.js` dùng server quote, idempotency và expected account cho đặt đơn. `/api/public/customer/orders` owner-filtered. Không lưu số điện thoại/email trong URL hoặc ghi token vào log.
- Các state machine order/fulfillment/payment, ledger và approval phải được backend quyết định. API response thất bại không chuyển thành 'thành công', 'không có dữ liệu' hay số 0 giả.

## Finding log (baseline review)

| ID | Severity | Bằng chứng | Ảnh hưởng và hướng xử lý |
|---|---|---|---|
| S01 | High | `storefront/src/services/checkout.js` forget attempt trước khi `Checkout.jsx` xác nhận mounted | Kết quả đơn thành công đến sau unmount làm mất proof trong khi giữ cart, có thể tạo đơn thứ hai. Acknowledge protocol phải so sánh attempt hiện tại; recovery server `/orders/reconcile`. |
| S02 | Medium | `Lookup.jsx` tự lấy `bizops-lookup:<code>` sessionStorage không phân biệt identity | Dùng lại proof của người dùng trước trong cùng tab; namespace account/guest, remount khi đổi phiên, không tự nhận token legacy. |
| S03 | High | `backend/docs/contract/approval-matrix.json:gate.contract_signed_requires` yêu cầu order pending đến lúc hợp đồng signed, nhưng `sales/service.js::orderNeedsApproval` chỉ tạo yêu cầu duyệt và `governance/approvals.js::propagateApproval` → `releaseOrder` chưa kiểm tra hợp đồng signed trước side effect | Có thể trừ kho, tạo debt và shipment trước thời điểm contract hợp lệ. Cần guard transaction đúng thứ tự khóa, không thay approval policy. |
| S04 | High | `backend/src/routes/sales.js` submit-approval cũ set pending bất kể trạng thái hợp đồng | Có thể làm mất trạng thái đã ký khi resubmit; chỉ cho transition hợp lệ, giữ contract lock và rollback. |
| S05 | High | `frontend/src/tabs/SalesTab.jsx` state key, `FinanceTab.jsx` payment key, `sales/service.js::createOrder` dedupe chỉ theo key | Nếu phản hồi mất, edit payload với key cũ có thể nhận kết quả của đơn trước; remount có thể mất key. Giữ cùng payload/key cho unresolved result, backend xác minh ngữ cảnh (actor/source/intent), không retry bất cứ thứ gì chưa được reconcile. |
| S06 | Medium | `frontend/src/hooks/useNotifications.js` xử lý `session` event như hết hạn; `notify-hub.js` gửi `reason=shutdown`; reconnect EventSource tạo lại không mang cursor | Deploy có thể gây logout sai, mất thông báo trong khoảng offline. Reconnect shutdown trong cùng identity, revocation fail-closed; REST resync/cursor. |
| S07 | High dependency | `backend/src/routes/notifications.js` heartbeat invalid kết thúc stream; `common/auth.js` session validation cần review riêng (auth contract) | Cần E2E chứng minh session expiry/revocation và không nhận sự kiện sau logout. Không thay cơ chế auth ngoài phạm vi hoặc tuyên bố đã khắc phục khi chưa kiểm chứng. |

### Backend: kết quả đã xác nhận bằng regression cô lập

S03/S04: thêm contract gate trong `backend/src/modules/sales/service.js`, `backend/src/modules/governance/approvals.js`, `backend/src/routes/sales.js`; khóa contract trước order khi approve, contract trước SKU khi tạo, kiểm tra link/customer và signed trước side effect; release phòng thủ kiểm tra lại mà không đảo thứ tự khóa. Chặn resubmit hợp đồng signed/rejected/terminated. Năm test connection-double mới xác nhận không có write khi bị từ chối; không chứng minh lock behavior PostgreSQL thật.

S05 (phần backend ERP): ba đường dedupe (lookup trước, sau khóa SKU, insert conflict) xác minh nguồn ERP, creator/employee/customer/contract, code được client chỉ định và tổng qty theo SKU. Retry cùng intent vẫn dedupe; intent khác với key cũ trả typed `409 CONFLICT`, không lộ đơn khác; skip notification/scheduler cho dedupe. Đã cập nhật test integration `order-stock-debt.test.js` từ behavior cũ (same key, changed qty được success) thành identical retry success và conflict cho intent đổi, bảo toàn count; test integration này chưa chạy. Ba test isolated mới kiểm tra từng branch.

Trạng thái áp dụng/kiểm thử thực tế xem `UX_IMPLEMENTATION_REPORT.md` và `UX_TEST_REPORT.md`; các finding không hoàn thành phải giữ là giới hạn production. Full backend DB concurrency, external payment, live RBAC, deployment và security scanning chưa được coi là đã kiểm chứng.
