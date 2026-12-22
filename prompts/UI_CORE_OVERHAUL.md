# PROMPT: Quét sâu lõi 2 giao diện và tái tạo (frontend/ + storefront/)

> Dán toàn bộ khối dưới đây vào một agent chạy được lệnh shell trên repo D:/Du_An_2026.

---

## NHIỆM VỤ

Bạn là kỹ sư frontend principal. Hãy quét sâu vào lõi kiến trúc của HAI ứng dụng giao diện trong repo này:

- `frontend/` — nội bộ BizOps (React, 11 tab CEO/Sales/Finance/Ops/CSKH/Marketing/HR/IT/Legal/QA/Product)
- `storefront/` — web bán hàng công khai cho khách

Mục tiêu không phải là sửa vặt, mà là **tái tạo lõi**: nâng cấp kiến trúc, hiệu năng cảm nhận, khả năng truy cập, khả năng mở rộng, và trải nghiệm thị giác bằng những công nghệ tốt nhất còn tồn tại lâu dài. "Như thay da đổi thịt" — nhưng mỗi thay đổi phải chứng minh giá trị bằng số đo hoặc lợi ích UX cụ thể. Không chạy theo công nghệ only vì nó mới.

## BỐI CẢNH KỸ THUẬT HIỆN TẠI (hãy xác nhận lại bằng cách đọc package.json và mã nguồn)

- Cả hai app: React 18.3, Vite 5, three 0.169. storefront thêm react-router-dom 6.
- frontend: vitest + testing-library + playwright + eslint.
- storefront: presets kiểm thử thật: `check:bundle`, `check:ui`, `lh`, `lh:median`, `bench`, `e2e:browser`, `e2e:idempotency`, subset font.
- Đây mới là điểm khởi đầu. Hãy tự đọc mã thật, không tin mô tả.

## QUY TẮC LÀM VIỆC

1. **Đo trước, đổi sau.** Ghi lại baseline: `npm test`, `npm run build`, `check:bundle`, `check:ui`, `lh:median`, `bench` (storefront); test + build (frontend). Không có số baseline thì không được tuyên bố cải tiến.
2. **Đọc lõi trước khi phán xét.** Bắt đầu từ entry point, router, state, lớp gọi API, các module AI/3D/chat, i18n, theme tokens. Đệ quy đến từng thành phần được import từ các nhánh đó. Ghi rõ `file:line` cho mỗi phát hiện.
3. **Mỗi công nghệ phải tự bào chữa.** Trước khi thêm bất kỳ thư viện/framework nào, trả lời: nó giải quyết vấn đề gì đo được? chi phí bundle, độ học, rủi ro bảo trì? phương án đơn giản hơn đã bị loại vì lý do gì? Không đạt thì loại.
4. **Không làm gãy thứ đang chạy.** Không có bản viết lại nào được merge thiếu test parity. Giữ hai app luôn build được. Feature flag cho mọi thay đổi lớn.
5. **Giao diện tiếng Việt, chuẩn truy cập AA tối thiểu.** Không hy sinh a11y, không hy sinh mobile.
6. **Ngân sách hiệu năng là hợp đồng** (điều chỉnh theo baseline đo được, nhưng không nới): LCP < 1.8s trên 3G nhanh, INP < 200ms, CLS < 0.1, JS chính < 150KB gzip mỗi app trừ phần tải lười.

## QUY TRÌNH 4 PHA

### PHA 1 — Bản đồ lõi (không sửa code)
Vẽ ra: luồng khởi động, cây route, luồng dữ liệu (server state / client state / cache), luồng render quan trọng nhất trong mỗi tab, điểm nóng bundle (dùng `vite build --analyze` hoặc tương đương), điểm nóng hiệu năng (Lighthouse trace, Profiler), nợ kỹ thuật, chỗ trùng lặp giữa hai app. Xuất bảng: `vấn đề | bằng chứng file:line | mức nghiêm trọng | đề xuất`.

### PHA 2 — Kiến trúc đích + chọn công nghệ
Đề xuất kiến trúc đích cho từng app và bảng quyết định công nghệ. Hãy đánh giá nghiêm túc, ở mức phiên bản hiện hành tại thời điểm chạy, ít nhất các hướng sau (giữ hay loại, đều phải có lý do):

- **Runtime/compiler**: React 19 (Actions, `use()`, form actions) vs giữ 18; React Compiler; bật chế độ dev nghiêm ngặt.
- **Build**: Vite 7 / Rolldown (hoặc bundler thay thế), chunk splitting, preload, module preload, nén brotli.
- **Routing**: giữ react-router-dom 6/7 vs TanStack Router (type-safe), file-based route, code-split theo route.
- **Server state**: TanStack Query (hoặc tương đương) vs fetch tự viết; cache, optimistic update, suspense.
- **Client state**: Zustand/Jotai/Signals vs context hiện tại; tách server/client state.
- **Styling**: Tailwind v4 (engine mới) vs CSS layers thuần; design tokens (`frontend/src/styles/tokens.css`, `storefront/src/styles/tokens.css`) thành nguồn sự thật duy nhất; container queries.
- **Chuyển động/UX**: Motion (formerly Framer Motion), View Transitions API, scroll-driven animations, `scheduler.yield`, `content-visibility`.
- **Đồ họa 3D**: three 0.169 → bản mới nhất, WebGPURenderer (nếu thiết bị hỗ trợ), instancing, draco/meshopt, lazy mount, fallback 2D.
- **Tải dữ liệu/thông minh**: Speculation Rules API, fetch priority hints, streaming/Suspense, Service Worker + PWA (offline shell), background sync.
- **AI phía client**: streaming responses, Web Worker / WASM cho tính toán, on-device inference nếu phù hợp, prompt caching phía server.
- **Kiểm thử**: component test, visual regression (Playwright screenshot), a11y tự động (axe), contract/e2e.
- **Chia sẻ mã**: tách package dùng chung (design system, api client, types) giữa 2 app thay vì copy-paste.

### PHA 3 — Thực thi theo lát cắt
Chia việc thành các lát cắt nhỏ, mỗi lát cắt: (a) có test/đo trước, (b) thay đổi, (c) test/đo sau, (d) chứng minh không hồi quy. Thứ tự gợi ý: hạ tầng đo → tách server/client state → design tokens hợp nhất → route-level code splitting → nâng cấp build toolchain → nâng cấp React/compiler → các trang nặng (3D, AI, chat) → PWA/offline → tổng dọn nợ.

### PHA 4 — Báo cáo
Xuất `docs/ui-core-overhaul-report.md` gồm: bảng trước/sau cho mọi metric (bundle, LCP/INP/CLS, số test, thời gian build), danh sách công nghệ đã thêm/loại kèm lý do, rủi ro còn lại, việc tiếp theo. Kèm diff tóm tắt cho từng lát cắt.

## TIÊU CHÍ NGHIỆM THU

- Hai app build sạch, toàn bộ test hiện có xanh, không giảm độ phủ.
- Mọi metric hiệu năng trong ngân sách ở trên, có bảng trước/sau.
- Không có tab/trang nào mất chức năng (đối chiếu checklist từng tab và từng trang storefront).
- Không có thư viện nào được thêm mà thiếu phần "tự bào chữa" trong báo cáo.
- Báo cáo đọc được bởi một người bận rộn trong một lần đọc.

## CÁCH TRẢ LỜI

Trả lời ngắn gọn tiếng Việt. Không tuyên bố đã xong nếu chưa có số đo. Nếu bị chặn (thiếu quyền, thiếu dữ liệu, phụ thuộc người dùng), nêu rõ: đang ở đâu, chặn cái gì, bước tiếp theo khả dĩ nhất.
