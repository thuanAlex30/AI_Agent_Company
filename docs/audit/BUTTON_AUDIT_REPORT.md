# BUTTON AUDIT REPORT
## Phase 1 — Tổng kiểm kê button toàn hệ thống BizOps AI

**Ngày:** 2026-12-13
**Phạm vi:** `frontend/` (Internal Enterprise ERP) · `storefront/` (Public Marketing & SaaS Storefront)
**Branch:** `main`

---

## 1. Tổng quan số lượng

| Ứng dụng | `<button>` literal | `<Button>` component | Tổng điểm tương tác |
| --- | --- | --- | --- |
| `frontend/` (ERP) | 98 | — (dùng `.btn` class trực tiếp) | **98** |
| `storefront/` | 50 | 50 | **100** |
| **Tổng** | **148** | **50** | **198** |

Ghi chú phương pháp: ngoài đếm literal, mỗi button được truy vết tới component dùng chung
(`ui.jsx`: `DataTable`, `Pager`, `ConfirmDialog`, `Drawer`, `Tabs`, `ErrorState`;
`shell.jsx`: `AppSidebar`, `CommandBar`; `NotificationCenter.jsx`: `NotificationRow`, `NotificationBell`;
storefront: `Button.jsx`, `Modal.jsx`, `Toast.jsx`, `QuantityInput.jsx`, `States.jsx`).
Vì các component này được render lại ở nhiều tab/trang, số điểm tương tác thực tế khi chạy
lớn hơn nhiều so với 198.

## 2. Phân loại theo chức năng

| Nhóm | ERP | Storefront |
| --- | --- | --- |
| Primary / submit form | 22 | 12 |
| Secondary / ghost (nav, hành động phụ) | 46 | 22 |
| Icon-only | 14 | 8 |
| Floating action | 0 | 3 |
| Dropdown / popover trigger | 5 | 12 |
| Table action | 9 | 5 |
| Modal / drawer action | 4 | 4 |
| Pagination | 2 | 4 |
| AI interaction (chat, agent) | 2 | 6 |
| CTA / pricing / auth | 2 | 18 |
| Mobile navigation | 3 | 6 |

## 3. Button hoạt động tốt

Phần lớn button ERP đã đúng ngay từ đầu:

- Mọi mutation nghiệp vụ (tạo đơn, ghi thanh toán, nhập/xuất kho, duyệt/từ chối, chấm công,
  tạo PO, nhập hàng) đều đi qua `useMutation` và được khóa bằng `disabled={m.busy}`.
- Các thao tác nhạy cảm đều qua `ConfirmDialog` với nội dung xác nhận đối tượng cụ thể
  (mã đơn, số tiền, SKU, chứng từ) trước khi gọi API.
- Thanh toán dùng `Idempotency-Key` sinh một lần mỗi lần mở hộp xác nhận; retry giữ nguyên key.
- Phân quyền phía giao diện phản ánh đúng quyền server trả về (nút Duyệt/Từ chối chỉ render khi
  `canDecide`), và backend vẫn là nơi quyết định cuối cùng.
- Tạo đơn hàng ERP sinh `Idempotency` theo dialog; storefront checkout dùng `submitLock` ref +
  `idemKey` giữ nguyên khi retry.

## 4. Button có vấn đề (đã xác định)

### 4.1 Nghiêm trọng

| # | Vị trí | Vấn đề | Trạng thái |
| --- | --- | --- | --- |
| B-01 | `frontend/src/components/ui.jsx` → `useMutation` | Chống gửi lặp dựa trên **state** `busy`. Hai cú click trong cùng một tick đều đọc `busy === false` (React chưa flush setState) → gửi **2 request**. Ảnh hưởng mọi mutation: tạo đơn, ghi thanh toán, nhập/xuất kho, duyệt chứng từ. | **ĐÃ SỬA** |
| B-02 | `storefront/src/pages/Services.jsx` | Form gửi yêu cầu báo giá chỉ kiểm tra `busy` state → có thể tạo 2 yêu cầu trùng. | **ĐÃ SỬA** |
| B-03 | `storefront/src/components/VietQrBox.jsx` | Nút "Sao chép nội dung" dùng class `btn-sm` **không tồn tại** (class thật là `ui-btn-sm`) → nút không có kích thước nhỏ như ý, lệch khỏi hệ thống. | **ĐÃ SỬA** |
| B-04 | `storefront/src/pages/Cart.jsx` | CTA "Thanh toán" là `<Link>` với `aria-disabled` + class `disabled`, nhưng **không có CSS nào** cho `.ui-btn.disabled` → khi hết hàng nút trông vẫn bấm được. Người dùng phải click mới biết là bị chặn. | **ĐÃ SỬA** |

### 4.2 Trung bình

| # | Vị trí | Vấn đề | Trạng thái |
| --- | --- | --- | --- |
| B-05 | `frontend/src/tabs/OpsTab.jsx:107-108` | "Nhập kho"/"Xuất kho" nằm trong `<form>` nhưng thiếu `type` → mặc định là **submit**, có thể kích hoạt cả form ngoài ý muốn. | **ĐÃ SỬA** |
| B-06 | `frontend/src/components/NotificationCenter.jsx:142` | Nút "Xem tất cả thông báo" dùng `role="menuitem"` trong `role="menu"` nhưng không hỗ trợ điều hướng bằng phím mũi tên. | GHI NHẬN |
| B-07 | `storefront/src/components/Layout.jsx` → `NavMenu` | Escape đóng menu nhưng focus rơi về `<body>`; `onMouseLeave` đóng menu cả khi bàn phím đang focus bên trong; click sau hover lại đóng menu (toggle trên state chung). | **ĐÃ SỬA** |
| B-08 | `storefront/src/components/Layout.jsx` → drawer | Drawer `role="dialog"` không đóng được bằng Esc, thiếu `aria-modal`. | **ĐÃ SỬA** |
| B-09 | `storefront` — nhiều control nhỏ (`xbtn`, `quickq`, `toast-close`, `ui-qty-btn`) | `min-height: 32px` ghi đè luật 44px chung → vùng chạm dưới ngưỡng WCAG 2.2 AA trên mobile. | **ĐÃ SỬA** |
| B-10 | `frontend/src/components/ui.jsx` → `ConfirmDialog` | Nút xác nhận đổi nhãn sang "Đang gửi…" khi busy → **chữ nhảy**, không có spinner, kích thước nút thay đổi. | **ĐÃ SỬA** |
| B-11 | `frontend/src/App.jsx` → `toast()` | Timer tự đóng không được lưu/hủy → rò rỉ timer khi unmount hoặc khi người dùng đóng tay. | **ĐÃ SỬA** |
| B-12 | `storefront/src/components/ui/Toast.jsx` | Cùng vấn đề B-11. | **ĐÃ SỬA** |
| B-13 | `storefront/src/components/ErrorBoundary.jsx` | Hiển thị **hai** CTA "thử lại" trùng chức năng (một trong `ErrorState`, một bên dưới). | **ĐÃ SỬA** |

### 4.3 Nhẹ / ghi nhận

| # | Vị trí | Vấn đề | Trạng thái |
| --- | --- | --- | --- |
| B-14 | `storefront/src/styles/motion.css:305` | CSS `.ui-btn:hover svg.is-arrow` là **dead rule** — không nơi nào gắn class `is-arrow`. | **ĐÃ SỬA** (Button.jsx nay gắn `is-arrow`/`is-lead`) |
| B-15 | `storefront/src/components/ui/Modal.jsx` | Chuỗi `FOCUSABLE` thiếu `[contenteditable]`; các phần tử ẩn vẫn lọt vào focus trap. | **ĐÃ SỬA** |
| B-16 | `frontend` | 5 nút icon trong danh sách thông báo chỉ 22px (`.icon-btn.tiny`) — chấp nhận được trên desktop nhưng nhỏ trên cảm ứng. | **ĐÃ SỬA** (mở rộng vùng chạm bằng pseudo-element) |
| B-17 | `frontend/src/tabs/*` | Nhiều nút `<button className="btn ...">` không khai báo `type` (mặc định `submit`). Hiện không nằm trong `<form>` nên chưa gây lỗi, nhưng là rủi ro tiềm ẩn khi component được tái sử dụng trong form. | ĐÃ SỬA ở OpsTab; còn lại GHI NHẬN |
| B-18 | `frontend/src/tabs/ApprovalsTab.jsx` | Khi `canDecide = false`, cột "Thao tác" biến mất hoàn toàn, không có thông báo giải thích. Người dùng không biết vì sao không có nút. | GHI NHẬN (đã có KPI "Quyền quyết định: Chỉ xem") |

## 5. Button trùng lặp hoặc không nhất quán

1. **Hai hệ thống button song song trong ERP**: `.btn` (styles.css) và `.ui-btn` (storefront).
   ERP không dùng component `Button` trừu tượng mà rải class khắp nơi → dễ lệch.
   *Hướng xử lý:* không tạo component mới (theo yêu cầu Phase 2), thay vào đó bổ sung lớp
   `buttons.css` chuẩn hóa mọi biến thể của `.btn`.
2. **Thiếu biến thể ở cả hai app**: không có `outline`, `success`, `warning`, `icon`,
   `floating`, `link` hoàn chỉnh. Đã bổ sung.
3. **Thang size không đầy đủ**: chỉ có mặc định + `small` (ERP) / `sm`-`md`-`lg` (storefront).
   Đã bổ sung XS/XL.
4. **Không có size `xs`** cho nút trong bảng dày → các bảng phải dùng button 32px không đúng ngữ cảnh.

## 6. Các lỗi nghiêm trọng cần sửa (ưu tiên)

1. B-01 — double-submit ở mọi mutation ERP (rủi ro tạo dữ liệu trùng: đơn hàng, thanh toán).
2. B-02 — double-submit form dịch vụ storefront.
3. B-04 — CTA disabled không có phản hồi thị giác.
4. B-07/B-08 — menu và drawer không dùng được bằng bàn phím.
5. B-09 — vùng chạm dưới ngưỡng trên mobile.

Tất cả đã được xử lý trong cùng phiên làm việc; xem `BUTTON_EXPERIENCE_2_REPORT.md`.
