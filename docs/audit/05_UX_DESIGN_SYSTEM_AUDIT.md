# UX / design system audit

## Phương hướng

Giữ riêng hai thương hiệu: ERP là workspace nghiệp vụ (độ rõ, khả năng đọc bảng, hành động theo quyền, không làm dashboard template); BizOps AI marketing là trang B2B; khu BizOps Café là trải nghiệm mua hàng demo có ngữ cảnh riêng. Không tạo page/component giả hoặc thay đổi nghiệp vụ để đạt mỹ thuật.

| Nền tảng | Source hiện có | Quyết định |
|---|---|---|
| ERP tokens | `frontend/src/styles/tokens.css`, `styles.css`, `styles/buttons.css`, `luxury.css`, `motion.css` | Giữ semantic color, type scale, spacing, elevation, focus; các fix responsive dùng token có sẵn. |
| ERP primitives | `components/ui.jsx`, `components/ui/`, `shell.jsx` | Cải thiện DataTable, FormField, Drawer/ConfirmDialog, PageHeader và shell ở tầng dùng chung; không copy/paste cho 15 tab. |
| Storefront tokens | `storefront/src/styles/tokens.css`, `ui.css`, `premium.css`, `landing.css`, `commerce.css`, `cafe.css` | Giữ marketing/café layout riêng; thống nhất controls, tap targets, ảnh, spacing và mobile safe area trong từng zone. |
| Storefront primitives | `components/ui/`, `Layout`, `CafeHeader`, `ProductCard`, `ProductMedia`, `Basket`, `CartDrawer` | Tránh tái tạo bộ design system; giữ state/query/cart ownership. |
| Animation | `motion.css`, 3D assets/canvas hiện có | Giữ reduced-motion, không chặn CTA hoặc workflow; không thêm hình minh họa năng lực chưa có thật. |

## Các ma sát xác nhận bằng source

- **ERP** — nhóm menu có gate quyền riêng; chỉ tab state không giúp quay lại trang, reload và điều hướng từ thông báo ổn định. Danh sách approval bị cắt trước tìm kiếm/sort. Kết quả tìm kiếm trên dữ liệu load giới hạn không được hiểu nhầm với toàn bộ database. Các actions tài chính và approve/reject cần trạng thái xử lý, xác nhận và lỗi thật.
- **Marketing** — landing/support phải dẫn tới demo/contact đang tồn tại; Support xác nhận chưa có public lead form chung. Không thêm button trang giả. Metadata route cần tách từng trang, không giữ mô tả cũ hoặc canonical của homepage cho mọi đường dẫn.
- **Commerce** — catalog/detail dùng API sản phẩm, cart/checkout phải sử dụng quote server. Phục hồi khi user đi khỏi checkout trong khi request vẫn chạy là critical friction: khách có thể đặt lại đơn đã được tạo. Checkout, lookup và account cần UI state chính xác, không lộ proof qua URL và không gán paid chỉ vì có QR.

## Acceptance criteria cho các batch triển khai

1. Mọi hành động chính có đích thật, visible focus và trạng thái disabled/loading rõ. Với form lỗi giữ input, không false success.
2. Responsive từ 360 đến 1920px, bảng lớn chỉ scroll trong vùng bảng, không làm tràn body; mobile menu/modal đóng/khôi phục focus, bottom CTA không che input/đối tượng.
3. Heading/landmark, keyboard navigation, labels, alert/status announcements, reduced motion và dialog focus; WCAG 2.2 AA chưa thể khẳng định chỉ qua code review.
4. Tất cả KPI/trạng thái giao dịch liên kết nguồn API; null/empty/error tách biệt. Không thêm quyền API, không bật quyền chỉ vì menu hiển thị.
5. Không tăng dependency; route splitting hiện có, tối ưu trên ngân sách bundle có đo được. Không đánh giá Core Web Vitals field dựa trên kích thước bundle.

Do quyền truy cập origin local không được cấp trong phiên này, visual/viewport, contrast và screen-reader vẫn là **NOT VERIFIED**. Chi tiết thay đổi source/test nằm ở các báo cáo tổng hợp cuối.

Kiểm tra tính toán có giới hạn trên giá trị CSS tĩnh: ERP `--workspace-muted #58687d` trên `--surface #FFFDFA`, `--surface-2 #FBF9F4`, `--canvas #F5F2EC` lần lượt 5,60:1; 5,41:1; 5,09:1. Màu thông tin hero B2B `#a7c6ff`, `#c1d2ed`, `#92b8ff` nếu đặt trên nền phẳng `#0a1628` cho 10,50:1, 11,84:1, 9,08:1. Đây chỉ là tỷ lệ màu danh nghĩa, không xác minh computed style, gradient/overlay, focus hoặc toàn bộ WCAG.
