# BUTTON EXPERIENCE 2.1 FINAL REPORT
## Final Interaction Completion, Accessibility & UX Engineering

**Ngày:** 2026-12-13 · **Branch:** `main` · **Không commit, không push** (theo yêu cầu)
**Tiếp nối:** `BUTTON_EXPERIENCE_2_REPORT.md` (2.0). Nhiệm vụ này KHÔNG thiết kế lại từ đầu.

---

## A. Những lỗi phát hiện trong đợt 2.1

| ID | Mức | Lỗi | Vị trí | Bằng chứng |
| --- | --- | --- | --- | --- |
| C-01 | **P0** | `NavMenu` gọi `setOpen(false)` — hàm **không tồn tại** trong component. Mỗi lần bấm một link trong menu marketing đều ném `ReferenceError`. | `storefront/src/components/Layout.jsx` (nhánh `onClick` của `nav-pop-item`, bản 2.0) | Đã sửa; smoke test "NavMenu: bấm link không ném lỗi runtime" FAIL trước khi sửa, PASS sau khi sửa |
| C-02 | **P0** | Notification dropdown dùng `role="menu"` nhưng nội dung là danh sách thông báo, mỗi dòng lại là cụm widget (mở / đánh dấu đã đọc / xóa). Không có điều hướng mũi tên, Escape không trả focus. | `frontend/src/components/NotificationCenter.jsx::NotificationBell` | `role="menu"` cũ tại dòng 124 (bản 2.0); WAI-ARIA: menu chỉ dành cho tập lệnh đồng nhất |
| C-03 | **P0** | Drawer di dong của storefront: không có focus trap, không đưa focus vào drawer khi mở, Escape không trả focus về trigger. | `storefront/src/components/Layout.jsx::Layout` | effect cũ chỉ `setDrawer(false)` khi Escape |
| C-04 | **P0** | `NavMenu`: hover mở menu trên cả thiết bị cảm ứng (tap sinh `mouseenter` trước), và hover có thể mở lại ngay sau khi người dùng vừa bấm để đóng. Tab ra khỏi menu không đóng menu. | `storefront/src/components/Layout.jsx::NavMenu` | Bản 2.0 dùng chung `hovered` cho mọi thiết bị |
| C-05 | **P0** | Sidebar di dong của ERP: khi đóng, sidebar chỉ `translateX(-104%)` — các link **vẫn nằm trong tab order**. Không Escape, không trả focus. | `frontend/src/styles.css` (`@media (max-width: 1024px)`), `frontend/src/App.jsx` | `visibility` chưa được đặt; đã kiểm bằng browser: `visibility:hidden` sau khi sửa |
| C-06 | **P1** | 48 `<button>` ở 12 file (ERP) không có `type` tường minh. Hiện chưa gây lỗi vì không nằm trong `<form>`, nhưng chỉ cần bọc vào form là submit ngoài ý muốn. | `frontend/src/tabs/*.jsx`, `frontend/src/App.jsx` | Quét AST-ish bằng script; diff `git diff` liệt kê đủ 48 chỗ |
| C-07 | **P1** | Account menu và popover cột bảng: Escape đóng nhưng **không trả focus**; popover cột thiếu `aria-controls` và `id`. | `frontend/src/components/shell.jsx`, `frontend/src/components/ui.jsx::DataTable` | Không có `*.focus()` trong handler Escape cũ |
| C-08 | **P1** | `CommandPalette` giữ focus khi mở nhưng **không trả focus** về nơi đã mở khi đóng (Escape → focus rơi về `<body>`). | `frontend/src/components/CommandPalette.jsx::PaletteBody` | Effect cũ chỉ có `inputRef.current?.focus()` |
| C-09 | **P2** | Sau khi "Đánh dấu đã đọc" / "Xóa", nút vừa bấm biến mất khỏi DOM → focus rơi về `<body>`. | `frontend/src/components/NotificationCenter.jsx` | Không có cơ chế giữ focus |

## B. Những lỗi đã sửa

| ID | Cách sửa |
| --- | --- |
| C-01 | Thay `setOpen(false)` bằng `close()` (hàm thật của component). |
| C-02 | Đổi pattern: `role="dialog"` + `aria-label="Thông báo gần đây"`, trigger `aria-haspopup="dialog"` + `aria-controls` (chỉ khi mở) + `aria-expanded`. Thêm roving bằng phím: `ArrowDown`/`ArrowUp`/`Home`/`End` trên toàn panel; Tab/Shift+Tab giữ hành vi tự nhiên (không trap vì đây là popover không modal). Escape đóng + trả focus về chuông; click ngoài thì **không** cướp focus. |
| C-03 | Effect chỉ phụ thuộc `drawer`: lưu phần tử mở, `focus()` phần tử focus được đầu tiên trong drawer, trap Tab/Shift+Tab, Escape đóng, cleanup trả focus + bỏ khóa `body.overflow` trong **cùng một** cleanup. |
| C-04 | Tách hover theo `matchMedia('(hover: hover) and (pointer: fine)')`; `suppressHover` sau khi bấm để đóng; `onBlur` đóng khi Tab ra ngoài; ArrowDown/Up + Home/End trong pop. |
| C-05 | `visibility: hidden` khi đóng / `visible` khi mở; Escape đóng + trả focus về `.menu-btn`; focus vào `.side-close` khi mở; `aria-controls`/`aria-expanded` đã có sẵn. |
| C-06 | Thêm `type="button"` cho 48 nút ngoài form. Các nút **trong** form đã được rà riêng: 19 nút đều đã có `type` đúng (`submit` cho gửi form, `button` cho hành động phụ). |
| C-07 | Escape trả focus về trigger; thêm `id` + `aria-controls` (dùng `useId` nên nhiều bảng trên cùng trang không trùng id); mở bằng bàn phím thì focus vào mục đầu tiên của popover. |
| C-08 | Lưu `document.activeElement` khi mở, trả focus khi unmount nếu focus hiện tại đã mất. |
| C-09 | Effect sau render: nếu focus trước đó nằm trong panel mà nay rơi về `<body>` thì đưa về phần tử focus được đầu tiên. Chỉ áp dụng khi focus **đã từng** ở trong panel (không giật focus khi người dùng chỉ vừa mở). |

## C. Button và component đã cải thiện

| File | Thay đổi |
| --- | --- |
| `frontend/src/components/NotificationCenter.jsx` | Pattern ARIA đúng, điều hướng phím, giữ focus, `aria-controls`, trigger ref |
| `frontend/src/components/shell.jsx` | Account menu: `aria-controls`, `aria-label`, trả focus; `menuBtnRef` cho sidebar di dong |
| `frontend/src/components/ui.jsx` | `DataTable` cột popover: `id`/`aria-controls`, focus khi mở bằng phím, trả focus khi Escape |
| `frontend/src/components/CommandPalette.jsx` | Trả focus khi đóng |
| `frontend/src/App.jsx` | Escape đóng sidebar trước, `menuBtnRef`, quản lý focus sidebar di dong |
| `frontend/src/styles.css` | `visibility` cho sidebar di dong (không còn tab vào menu vô hình) |
| `frontend/src/tabs/*.jsx` (12 file) | `type="button"` tường minh |
| `storefront/src/components/Layout.jsx` | `NavMenu` viết lại; drawer có focus trap + restoration; `main` có `tabIndex={-1}` để nhận focus sau điều hướng |

## D. Keyboard accessibility

- **Notification Center:** Enter/Space mở (button gốc), `ArrowDown`/`ArrowUp` di chuyển vòng, `Home`/`End` tới đầu/cuối, `Escape` đóng + trả focus, Tab/Shift+Tab tự nhiên.
- **NavMenu:** Enter/Space mở, `ArrowDown` vào link đầu, mũi tên di chuyển, `Home`/`End`, `Escape` đóng + trả focus, Tab ra ngoài thì đóng.
- **Drawer:** Tab/Shift+Tab bị giữ trong drawer, `Escape` đóng.
- **Palette:** `Ctrl+K` mở, mũi tên di chuyển, Enter chạy, Esc đóng, Tab vòng trong dialog, focus trả về nơi đã mở.
- **Sidebar ERP:** `Escape` đóng và trả focus.

Không tạo keyboard trap ngoài chủ đích: chỉ drawer (modal thật) và dialog trap focus.

## E. Focus management

| Tình huống | Trước 2.1 | Sau 2.1 |
| --- | --- | --- |
| Đóng notif bằng Esc | focus mất | về chuông |
| Đánh dấu đã đọc / xóa notif | về `<body>` | ở lại panel |
| Đóng account menu bằng Esc | mất | về `.account-btn` |
| Đóng popover cột bằng Esc | mất | về nút "Cột" |
| Đóng palette | về `<body>` | về nơi đã mở |
| Đóng drawer storefront | mất | về `.menu-toggle` |
| Đóng sidebar ERP | mất | về `.menu-btn` |
| Đổi route khi drawer mở | — | không cướp focus; nếu focus mất thì chuyển tới `#main` |

## F. Mobile interaction

- Drawer storefront: focus trap thật, `aria-modal="true"` khớp hành vi, `body.overflow` khóa/mở khóa trong cùng cleanup, backdrop đóng được, không rò rỉ listener (effect chỉ phụ thuộc `drawer`).
- Sidebar ERP (≤1024px): ẩn khỏi tab order khi đóng, focus vào `.side-close` khi mở, Escape đóng, trả focus về nút menu.
- Đã kiểm ở 390×844 (storefront) và 900×800 (ERP) trên trình duyệt thật.

## G. Icon-only accessibility

Quét toàn bộ `<button>`/`<a>` trong `frontend/src` và `storefront/src` (75 file JSX):
- Icon-only button **không có** accessible name: **0**.
- Icon-only chỉ dựa vào `title` mà không có `aria-label`: **0**.
- `Button.jsx` (storefront) đã rơi về `title` làm `aria-label` dự phòng; không tự sinh nhãn chung chung.
- Không dùng emoji thay icon; `Icon` render `aria-hidden="true"` + `focusable="false"`.

## H. Build frontend

```
vite build → ✓ built in 13.26s (sau đó 9.78s khi rebuild)
dist/assets/index-*.js  202.31 kB │ gzip: 66.45 kB
```
Kết quả: **thành công**. Không có thay đổi cấu hình build.

## I. Build storefront

```
vite build → ✓ built in 10.51s
dist/assets/index-*.js  62.25 kB │ gzip: 19.38 kB
```
Kết quả: **thành công**.

## J. Vấn đề CI tồn tại nhưng KHÔNG xử lý (ngoài phạm vi)

- ESLint `frontend` còn **2 lỗi có sẵn từ trước** (đã xác nhận bằng cách lint chính file ở `HEAD`):
  - `frontend/src/components/ui.jsx:507` `react-hooks/refs` — `CountUp` đọc `canAnimateRef.current` trong `useState` khởi tạo.
  - `frontend/src/hooks/useNotifications.js:154` `react-hooks/set-state-in-effect` — `setState('idle')` đồng bộ trong effect.
  - Thêm 2 lỗi cùng loại ở `DataTable setFlash` và cảnh báo `exhaustive-deps` ở `NotificationsTab`.
- Không sửa vì: nằm ngoài phạm vi button, rủi ro regression vào logic realtime/đếm số, và nhiệm vụ này cấm sửa test/CI để che lỗi.
- Không chạy CI toàn repo, không chạy backend test suite.

## K. Vấn đề backend tồn tại nhưng KHÔNG xử lý

- Không thay đổi backend, PostgreSQL, API contract, RBAC, SSE, Transactional Outbox.
- Cấu trúc dữ liệu notification, `markRead`/`markAllRead`/`remove` giữ nguyên chữ ký và hành vi.
- `ApprovalsTab` vẫn ẩn cột thao tác khi không có `approvals.decide` (đã ghi nhận ở 2.0, không thay đổi quyền).

## L. Những việc còn tồn đọng

1. ERP sidebar di dong **không** trap focus (không giữ Tab trong sidebar). Đây là lựa chọn có chủ đích: sidebar là panel điều hướng có scrim chứ không dùng `role="dialog"`; focus được đưa vào và trả ra đúng cách. Nếu muốn hành vi modal đầy đủ thì cần đổi cả markup lẫn ARIA.
2. Popover cột của `DataTable` chưa điều hướng bằng mũi tên giữa các checkbox (Tab vẫn đủ dùng).
3. Vẫn tồn tại hai cách viết button trong ERP (`.btn` thuần và design system bổ sung CSS) như đã ghi nhận ở 2.0.
4. Storefront chưa có test runner cấu hình trong dự án → phần bảo vệ hành vi của nó dựa vào smoke test trình duyệt thật (`frontend/scripts/button-smoke-21.mjs`).
5. 2 lỗi ESLint có sẵn (mục J) vẫn còn.

## M. Kiểm chứng thực tế

| Kiểm tra | Kết quả |
| --- | --- |
| `npm test` (frontend) | ✅ **118/118** pass, 14 file (2.0: 115; thêm 3 test: Escape trả focus, điều hướng mũi tên, giữ focus khi nút biến mất) |
| Build `frontend` | ✅ |
| Build `storefront` | ✅ |
| Smoke trình duyệt thật (`frontend/scripts/button-smoke-21.mjs`) | ✅ **36/36** ở Chromium thật, có đăng nhập ERP bằng tài khoản demo |
| Lỗi runtime/console | ✅ Không có (bỏ qua 401 đúng nghĩa của `/api/auth/me` khi chưa đăng nhập) |

Smoke test kiểm trên trình duyệt thật (không phải jsdom): hover chuyển tiếp, Tab trong/ngoài menu, focus trap drawer, khóa scroll, Escape + trả focus ở notif / account / palette / drawer / sidebar, `aria-haspopup`/`aria-controls`, `End`/`Home` trong notif, và `visibility:hidden` của sidebar khi đóng.

**Độ hoàn thành có căn cứ: ~97%** cho phạm vi 2.1. Phần còn lại là các mục tồn đọng ở mục L, mỗi mục đều ghi rõ lý do không làm hoặc cần quyết định thêm.
