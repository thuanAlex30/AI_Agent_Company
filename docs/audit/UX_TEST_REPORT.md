# Test report — Enterprise Product Transformation

Ngày 2026-12-26. Phân biệt kiểm thử local mocked/static với xác minh integration production. Không dùng kết quả lịch sử làm bằng chứng cho source hiện tại.

## Build và tests baseline

| Ứng dụng | Lệnh chạy từ thư mục tương ứng | Kết quả baseline |
|---|---|---|
| ERP | `node node_modules/vite/bin/vite.js build` | PASS, 72 modules |
| ERP | `node node_modules/vitest/vitest.mjs run` | PASS, 15 files, 136/136 tests |
| Storefront | `node node_modules/vite/bin/vite.js build` | PASS |
| Storefront | `node --test test` | PASS, 23/23 tests |
| Storefront | `node scripts/check-bundle.cjs` | PASS, entry JS 75.0 kB gzip ≤ 150 kB; tổng 221.9 kB theo công thức script ≤ 400 kB |

RTK 1.4.0 đã kiểm tra help/version; npm shim và Graphify launcher có lỗi đường dẫn/quyền của môi trường Windows; dùng Node CLI cục bộ và truy vấn graph JSON trực tiếp. Không cập nhật package/hạ tầng không cần thiết.

## Evidence sau thay đổi

Backend: root chạy độc lập `node --test backend/tests/order-contract-gate.test.js backend/tests/erp-order-idempotency.test.js`, **8/8 PASS**. Năm test contract kiểm tra unsigned/terminated/mismatched contract, lock order, release guard, terminal contract resubmit và positive invariant; ba test idempotency phủ initial lookup, post-SKU lock và insert conflict, same intent vs changed actor/source/SKU. `node --check` 3 file backend sửa đạt. Targeted ESLint reported PASS trên 6 file. Chưa chạy database integration (`order-stock-debt.test.js` được cập nhật nhưng không chạy vì chưa xác nhận DB cô lập).

### Storefront final — xác minh độc lập bởi orchestrator

| Lệnh (cwd `storefront/`) | Kết quả |
|---|---|
| `node node_modules/vite/bin/vite.js build` | PASS, 108 modules transformed, build 3.75s; route chunks xuất hiện đầy đủ |
| `node --test test` | PASS, 25/25 (baseline 23), không skip; 6,29s |
| `node node_modules/eslint/bin/eslint.js .` | Exit 0; 0 errors, 10 warnings React hooks. Không che warning hoặc suy đoán mọi warning là baseline. |
| `node scripts/check-bundle.cjs` | PASS, 75.3 kB entry gzip / 150 kB, tổng 229.0 kB theo script / 400 kB; CSS inline 131.1 kB chưa gzip. |

Entry gzip tăng khoảng 0,3 kB so với baseline (75,0→75,3); tổng script tăng 7,1 kB (221,9→229,0), vẫn trong budget. Test bổ sung/điều chỉnh phủ response thành công sau unmount, same-key reconcile, stale acknowledgment không xóa proof mới, ambiguous conflict giữ proof, quote rejection xác định mới bỏ proof, receipt scope theo account. Không gọi payment/backend thật.

### ERP final — xác minh độc lập 2026-12-27

| Lệnh (cwd `frontend/`) | Kết quả |
|---|---|
| `node node_modules/vite/bin/vite.js build` | PASS, 74 modules, 7,59s, route chunks giữ tách biệt |
| `node node_modules/vitest/vitest.mjs run` | PASS, 16 files, 145/145 tests (baseline 136); 19,63s |
| `node node_modules/eslint/bin/eslint.js src` | Exit 0, không lỗi/cảnh báo |

Entry JS 218,76 kB raw / 71,45 kB gzip, CSS 83,28 kB raw / 16,77 kB gzip; chunk lazy `deptGraph` 477,25 kB raw / 120,79 kB gzip. Không suy luận LCP/INP từ bundle. Năm ca regression thêm gồm link theo quyền/back/search, denied link, đồng bộ bell/full page, tìm ngoài trang đầu và approval history, deploy reconnect/REST resync; mở rộng ca bàn phím Sales và Finance retry qua remount với key/payload cũ. Tổng local tests cuối 145 + 25 + 8 = **178 PASS**. Không phải full backend suite, không bao gồm E2E/DB integration.

Bốn ca regression bổ sung `src/tabs/dataCompleteness.test.jsx` đều PASS riêng và trong suite: tìm sự cố ngoài trang đầu và chỉ hiện transition hợp lệ; tìm toàn bộ nhật ký kiểm tra đã tải và mở chi tiết; lỗi audit 500 không che dữ liệu rủi ro; mở rộng/thu gọn Kanban và giữ stage chưa biết. Không xác nhận phân trang server ngoài giới hạn API.

## Browser, integration và production

- Chrome headless với sandbox giữ nguyên khởi động timeout; fixture chỉ đọc phục vụ local được bind thành công nhưng in-app browser không được cấp quyền origin local, đã dừng và không đi vòng. **NOT VERIFIED**: toàn bộ screenshot/visual regression/device matrix 360–1920, screen reader/contrast/WCAG 2.2 AA, browser console/network.
- Playwright RBAC hiện trỏ backend thực và dùng tài khoản có thật; Storefront `e2e-browser` và `e2e:idempotency` tạo order. Không chạy nếu chưa xác nhận môi trường DB cô lập. **NOT VERIFIED**: E2E login thật, order/approval/payment live, scope/access bằng DB, concurrency transaction Postgres.
- Không có field Web Vitals hoặc Lighthouse đo trên phiên browser được cấp quyền. Bundle budget không thay thế CWV; không báo LCP/INP/CLS fabricated.
- Không có bằng chứng deploy/payment sandbox/production monitoring/penetration test. Hệ thống chưa thể tuyên bố production-ready chỉ bằng build/unit tests.
