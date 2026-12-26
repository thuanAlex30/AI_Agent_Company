# Technical debt register — phạm vi đợt nâng cấp

Các ID mô tả vấn đề có bằng chứng source hoặc blocker môi trường. Trạng thái khắc phục cuối cùng được ghi ở `UX_IMPLEMENTATION_REPORT.md`, không tự chuyển PASS tại baseline.

| ID | Severity | App & nguồn | Nguyên nhân / ảnh hưởng | Hướng khắc phục; bằng chứng cần có |
|---|---|---|---|---|
| TD-01 | High | ERP `App.jsx` tab state | URL không phản ánh tab, back/refresh không có deep link đáng tin cậy; có nguy cơ UX khi map từ notification. | URL/hash và permission-aware navigation; test forbidden, reload, history. |
| TD-02 | High | ERP `ApprovalsTab.jsx` | Search/sort trên lát phân trang; page có thể vượt tổng sau quyết định. | Pagination sau filter/sort trên tập tải, ghi rõ giới hạn server; test tìm item ở trang sau. |
| TD-03 | High | Storefront `services/checkout.js` + `Checkout.jsx` | Nếu response thành công và component unmount trước xác nhận, attempt bị xóa trong khi cart vẫn còn; lần sau có thể gửi key mới. | Chỉ acknowledge attempt khi UI còn live nhận kết quả, compare-and-remove, reconcile với proof; test unmount/race, không tạo đơn live. |
| TD-04 | Medium | Storefront `Lookup.jsx`, lookup token sessionStorage | Token tự dùng lại trong tab sau khi người dùng thay đổi session. | Phân vùng identity/guest và không tự sử dụng proof của identity khác; test cross-session; giữ API contract. |
| TD-05 | Medium | Storefront `Support.jsx` | Lead/contact thật phụ thuộc cấu hình/backend; không có endpoint demo được xác nhận. | CTA có đích thật; hiển thị giới hạn rõ. Không dựng success giả. |
| TD-06 | Medium | ERP shared DataTable, giới hạn `limit=...` | Client-side lọc tập dữ liệu đã tải có thể không đại diện toàn bộ dataset; giới hạn server là dependency. | Ghi rõ phạm vi, đánh giá endpoint pagination theo contract. Không tải toàn bộ vô hạn. |
| TD-07 | Medium | Cả hai ứng dụng | Graphify launcher không truy cập Python WindowsApps trong môi trường hiện tại. | Truy vấn graph artifact + kiểm tra source trực tiếp; refresh graph ở môi trường được cấp quyền, không sửa artifact tay. |
| TD-08 | Medium | Cả hai ứng dụng | Browser headless khởi động timeout; quyền origin trình duyệt local bị từ chối, không có xác nhận field CWV, full visual/accessibility. | Browser QA thực ở 360/390/430/768/1024/1280/1440/1920, screen reader, contrast, đo lab/field tách riêng. |
| TD-09 | High | Cả hai ứng dụng | E2E phụ thuộc backend/test database/demo accounts; checkout script có thể tạo đơn. | Chỉ chạy trên database cô lập có credential test, không thực hiện payment thực; chưa đủ điều kiện production cho đến khi qua gate. |
