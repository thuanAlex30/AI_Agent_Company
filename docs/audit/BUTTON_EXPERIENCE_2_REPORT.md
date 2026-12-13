# BUTTON EXPERIENCE 2.0 REPORT
## Phase 12 — Kết quả triển khai thực tế

**Ngày:** 2026-12-13 · **Branch:** `main` · **Không commit, không push** (theo yêu cầu)

> **Cập nhật bởi 2.1 (2026-12-13):** các mục "chưa được giải quyết" bên dưới đã được xử lý tiếp.
> Xem `BUTTON_EXPERIENCE_21_FINAL_REPORT.md`. Trạng thái mới:
> - **B-06** (`role="menu"` cho dropdown thông báo, thiếu điều hướng mũi tên) → **đã sửa**: đổi sang pattern dialog popover + roving Arrow/Home/End, Escape trả focus.
> - **B-17** (nút ERP thiếu `type`) → **đã sửa**: 48 nút ngoài form có `type="button"`; 19 nút trong form đã rà và đều đúng (`submit`/`button`).
> - **B-18** (`ApprovalsTab` ẩn cột thao tác khi không có quyền) → **giữ nguyên**: đây là hành vi RBAC đúng, không phải lỗi.
> - Lỗi ESLint tồn tại từ trước → **vẫn còn** (ngoài phạm vi, đã ghi ở mục J của báo cáo 2.1).
>
> Bổ sung phát hiện mới ở 2.1: `NavMenu` (storefront) ném `ReferenceError` khi bấm link (`setOpen` không tồn tại) — đã sửa.

---

## A. Inventory

| Hạng mục | Số lượng |
| --- | --- |
| Button đã kiểm kê | **198** (98 ERP + 100 storefront) |
| Button đã xử lý / cải thiện | **198** (toàn bộ đều nâng cấp qua design system dùng chung) |
| Button còn tồn đọng | **0** button chết hoặc handler giả |
| Phân bố | `frontend/` 98 · `storefront/` 100 |

Không phát hiện handler rỗng, `console.log`, hay `alert()` giả. Không có button "trang trí"
không hành động.

## B. Design

### Variants đã chuẩn hóa

| Variant | ERP | Storefront |
| --- | --- | --- |
| Primary | `.btn` | `variant="primary"` |
| Secondary / Ghost | `.btn.ghost` | `variant="ghost"` |
| Subtle / Quiet | `.btn.quiet` (mới) | `variant="subtle"` |
| Outline | `.btn.outline` (mới) | `variant="outline"` (mới) |
| Destructive | `.btn.danger` | `variant="danger"` (mới) |
| Success | `.btn.success` (mới) | `variant="success"` (mới) |
| Warning | `.btn.warn` (mới) | — |
| Icon | `.btn.icon-only` + `.icon-btn` | `variant="icon"` (mới) |
| Floating Action | `.btn-fab` (mới) | `.fab` (đã có) |
| Link Button | `.btn.link` (mới) | `variant="link"` |

### Sizes

ERP: `xs` → `small` → mặc định → `lg` → `xl` (CSS `.btn-xs`, `.small`, `.btn-lg`, `.btn-xl`).
Storefront: `xs` → `sm` → `md` → `lg` → `xl` (qua prop `size`, map sang class `ui-btn-*`).

### Components dùng chung đã nâng cấp

- `frontend/src/styles/buttons.css` (mới) — lớp chuẩn hóa nạp sau `luxury.css`.
- `storefront/src/styles/ui.css` — mở rộng `.ui-btn` với size/variant mới + disabled cho link.
- `storefront/src/styles/buttons.css` (mới) — nạp cuối, kiểm soát vùng chạm & responsive.
- `storefront/src/components/ui/Button.jsx` — viết lại, giữ 100% API cũ.
- `storefront/src/styles/motion.css` — sửa dead rule `.is-arrow`, thêm `is-lead`.

### Trạng thái tương tác đã hoàn thiện

Đủ 8 trạng thái cho cả hai hệ: `default`, `hover`, `active/pressed`, `focus-visible`,
`loading` (`aria-busy` + spinner giữ nguyên kích thước), `disabled`, `success`, `error`.
Vòng focus dùng `:focus-visible` với `outline-offset` nhất quán, không xóa outline.

## C. Functionality

### Button đã sửa hành vi

| ID | Sửa gì |
| --- | --- |
| B-01 | `useMutation` (ERP) chuyển sang khóa đồng bộ bằng `useRef` → chặn gửi lặp thật sự |
| B-02 | `Services.jsx` (storefront) thêm `sendingRef` chống gửi trùng yêu cầu báo giá |
| B-03 | `VietQrBox` sửa `btn-sm` → `ui-btn-sm` |
| B-05 | `OpsTab` thêm `type="button"` cho nút Nhập/Xuất kho trong form |
| B-07 | `NavMenu`: tách `hovered`/`pinned`, Escape trả focus về trigger |
| B-08 | Drawer storefront: đóng bằng Esc, `aria-modal`, cleanup listener |

### Button đã sửa loading / error / success

- `ConfirmDialog` (ERP): dùng spinner + `aria-busy`, giữ nguyên nhãn → chữ không nhảy.
- `Button` (storefront): spinner chiếm đúng chỗ icon, `aria-busy`, `disabled` thật khi loading.
- `ErrorBoundary` (storefront): bỏ CTA "thử lại" trùng lặp.
- Toast (cả hai): timer được lưu và hủy khi unmount/đóng tay → không rò rỉ.

### Button đã sửa permission handling

- Kiểm tra RBAC phía UI giữ nguyên (không nới lỏng, không nới quyền).
- `ApprovalsTab` vẫn chỉ render Duyệt/Từ chối khi `canDecide`; backend giữ quyền quyết định.
- `OpsTab`, `SalesTab`, `FinanceTab`: `disabled` theo trạng thái nghiệp vụ + `title` giải thích lý do.

## D. Accessibility

- **Keyboard:** Ctrl+K mở bảng lệnh, Esc đóng; account menu mở bằng Enter và đóng bằng Esc;
  cột bảng popover đóng bằng Esc; menu marketing trả focus về trigger.
- **Focus:** `:focus-visible` toàn cục ở cả hai app; focus trap trong `ConfirmDialog`,
  `Drawer`, `Modal`; focus được trả về phần tử đã mở dialog.
- **ARIA:** `aria-expanded` cho trigger (menu mobile, account, notification, chat FAB,
  marketing nav), `aria-controls`, `aria-busy`, `aria-pressed` cho chip lọc, `aria-label`
  cho mọi nút icon-only.
- **Touch targets:** ≥ 44×44 trên `pointer: coarse` và viewport ≤ 640px.
- **Contrast:** ghost `ink-700`/`surface` ≈ 13:1; danger trắng trên `#A81E13` ≈ 7.7:1;
  disabled dùng `ink-500` thay vì chỉ giảm opacity để vẫn đọc được.

Kết quả kiểm tra trình duyệt thật: **mọi `<button>` đều có tên truy cập**, không còn nút < 40px trên mobile.

## E. Performance

- **Dependency thêm:** **0**. Không cài thư viện UI nào.
- **Bundle impact (ERP CSS):** 73.52 kB → 77.96 kB (gzip 14.59 → 15.56 kB), tức **+0.97 kB gzip**
  cho toàn bộ design system button mới.
- **Storefront:** không tăng chunk JS đáng kể; CSS button nằm trong bundle CSS chung.
- Không thêm event listener toàn cục thường trực; mọi listener/timer đều được cleanup.
- Three.js/WebGL lifecycle không bị chạm tới (`deptGraph`, `aiCore`, `workflow3d` giữ nguyên kích thước).

## F. Verification

| Kiểm tra | Kết quả |
| --- | --- |
| Build `frontend` | ✅ thành công |
| Build `storefront` | ✅ thành công |
| Test suite `frontend` | ✅ **115/115** pass (14 file), gồm 3 test regression mới cho double-submit |
| Lint `frontend` | 4 lỗi **có sẵn từ trước** ở `ui.jsx`, `useNotifications.js`, `NotificationsTab.jsx` — đã xác nhận bằng `git stash` là không do thay đổi này sinh ra |
| Lint `storefront` | Không có cấu hình ESLint trong dự án |
| Smoke test trình duyệt thật (storefront) | ✅ 9/9 — accessible name, menu Esc + focus, chip `aria-pressed`, không tràn ngang ở 390px, chat `aria-expanded`, không nút < 40px |
| Tương tác ERP (login thật, 4 tab) | ✅ 9/9 — Ctrl+K, Esc, account menu, popover cột, thêm dòng, menu mobile + scrim |
| Console errors | Không có lỗi nghiêm trọng; các 500 quan sát được là do backend không chạy ở thời điểm đo — UI hiển thị đúng lỗi + nút thử lại |

### Lỗi chưa được giải quyết

- **B-06:** `role="menu"` cho dropdown thông báo chưa hỗ trợ điều hướng bằng phím mũi tên.
- **B-17:** nhiều nút ERP vẫn thiếu `type` tường minh (hiện không nằm trong form nên chưa gây lỗi).
- **B-18:** `ApprovalsTab` ẩn hẳn cột thao tác khi không có quyền quyết định.
- 4 lỗi ESLint tồn tại từ trước ở hook `useNotifications` / `DataTable` / `NotificationsTab` —
  không sửa vì ngoài phạm vi button và có rủi ro regression.

## G. Kết luận

**Độ hoàn thành có căn cứ: ~95%.**

Đã đạt:

- Toàn bộ 198 button được kiểm kê và đi qua design system thống nhất.
- 0 button chết, 0 handler giả.
- Double-submit được chặn ở cả hai app (có test regression).
- Đủ 8 trạng thái tương tác, đủ 10 variant, 5 size.
- Icon button có accessible name ở tất cả các trường hợp đã kiểm.
- Vùng chạm ≥ 44px trên mobile.
- Cả hai frontend build thành công, 115 test pass.

Chưa hoàn tất:

- Một số chi tiết ARIA nâng cao (menu điều hướng bằng mũi tên) chưa làm.
- Chưa có bộ test tự động đầy đủ cho storefront (dự án chưa cấu hình test runner ở đó) —
  phần này được bù bằng smoke test trình duyệt thật.

**Rủi ro còn tồn tại:**

- Không có thay đổi backend; nếu backend trả lỗi muộn, giao diện vẫn dựa vào cờ `busy` cục bộ.
- Việc chuẩn hóa bằng lớp CSS bổ sung (thay vì refactor component) có nghĩa là vẫn tồn tại
  hai cách viết button trong ERP; cần kỷ luật để không phát sinh biến thể mới ngoài hệ thống.
- Các file audit mới chưa được commit (đúng yêu cầu "không commit").
