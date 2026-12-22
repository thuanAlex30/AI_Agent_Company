# Báo cáo đại tu lõi dự án — tiến độ

> Cập nhật: 2026-12-22 · Nhánh `main` · Checkpoint trước đại tu: `3524532`

## Tóm tắt 1 trang

Repo đã được checkpoint (37 tệp: 22 sửa + 14 mới của bản v19.35) trước khi đo, để baseline của cuộc đại tu không trộn với thay đổi dở. Đo baseline chạy thật trên PostgreSQL local. Một lỗi **P0** làm chết toàn bộ đường gọi LLM đã được tìm ra bằng chạy thật, vá, và kiểm chứng lại; hai lỗi **P1** cùng vùng cũng đã vá. Bộ test agent từ đỏ (134 pass / 1 fail) chuyển xanh (135 pass / 0 fail), lint agent 0 error.

Còn mở: 3 test đỏ ở tầng notification (tranh chấp thiết kế, cần quyết định), và phần lớn các lát cắt L2–L9.

## Đã làm (có kiểm chứng)

| # | Mức | Vị trí | Phát hiện | Bằng chứng | Trạng thái |
|---|---|---|---|---|---|
| 1 | P0 | `agent_svc/src/ai/budget.js:6` | `require('./db')` trỏ vào `agent_svc/src/ai/db`, không tồn tại → mọi lần gọi `provider.chat()` ném `MODULE_NOT_FOUND` và crash process (không trả `{ok:false}`) | `node -e "require('./src/ai/budget')"` → `MODULE_NOT_FOUND: Cannot find module './db'`; gọi `chat()` thật → crash với require stack `budget.js → provider.js` | **Đã vá** (đổi sang `require('../db')`) + kiểm chứng `chat()` trả `{ok:true,data:'hi'}` |
| 2 | P1 | `agent_svc/src/ai/provider.js` (`chat`) | Dedupe không có tác dụng: `await budget.reserve()` chen giữa lúc kiểm tra `inflight` và lúc `inflight.set()`, nên 2 caller cùng prompt đều lọt → gọi provider 2 lần | test `pv16` đỏ: expected 1, actual 2 | **Đã vá**: promise được tạo và đăng ký `inflight` đồng bộ trước mọi await |
| 3 | P1 | `agent_svc/src/ai/budget.js` (`reserve`) | Reservation bị từ chối vì vượt hạn mức vẫn nằm trong `ai_token_usage_daily`, ăn hạn mức còn lại của cả ngày | thực nghiệm: `reserve2 ok=false used=16`, ledger còn `["req-1","req-2"]` | **Đã vá**: `RETURNING (xmax = 0) AS inserted`, caller trả lại chỉ dòng mới tạo |
| 4 | P2 | `agent_svc` lint | 3 biến thừa (`clusterCodes`, `crypto`, `pruneCache`) | `npm run lint` → 3 errors | **Đã dọn**: 0 error |

Commit: `271cdb7`.

## Baseline đo được (log tại `logs/baseline-*`)

| Bước | Kết quả |
|---|---|
| `backend npm run verify` | **PASS** — 1075 asserts |
| `backend npm test` | 315 pass / 3 fail (xem bảng dưới) |
| `backend npm run lint` | pass |
| `agent_svc npm test` | trước: 134 pass / 1 fail → sau vá: **135 pass / 0 fail** |
| `agent_svc npm run lint` | trước: 3 error → sau: **0 error, 1 warning** |
| `agent_svc npm run eval` | **PASS 100/100** |
| `frontend npm test` | **133 pass / 0 fail** (15 file) |
| `frontend npm run build` | pass (72 modules, 2.33s) |
| `storefront npm run build` | pass (90 modules, 2.68s) |
| `storefront check:bundle` | **PASS** — JS ban đầu 71.2 kB gzip ≤ 150 kB; tổng 190.0 kB ≤ 400 kB |
| `storefront check:ui` | không chạy được: cần server ở `127.0.0.1:5174` (`ERR_CONNECTION_REFUSED`) |
| Contract 3 bản (`docs/`, `backend/docs/`, `agent_svc/docs/`) | **khớp hash SHA-256** cả 9 tệp |

## Đang mở

### O1. P1 — 3 test notification đỏ: tranh chấp thiết kế

- Test đỏ: `notifications.test.js:39`, `notify-consistency.test.js:85` (NC-3), `:128` (NC-6). Cả 3 cùng gốc: mong `notification_outbox.status = 'sent'` ngay sau khi đẩy SSE, nhưng nhận `'pending'`.
- Nguyên nhân: `notify-bridge.deliverIds()` cố ý giữ `pending` (comment I.2: "transport accepted the payload, NOT client receipt; the client's read ack promotes it"), còn `routes/notifications.js:95` mới là nơi đặt `sent` khi client đánh dấu đã đọc.
- Hệ quả phụ: thông báo đã gửi nhưng chưa đọc sẽ nằm `pending` mãi → outbox phình vô hạn (comment trong `outboxHealth()` đã ghi backlog ~4e5 dòng).
- Cần quyết định: **(A)** giữ thiết kế ack-based và cập nhật 3 test cho đúng ngữ nghĩa mới, hay **(B)** đánh `sent` khi transport nhận thành công (đúng như test) và dùng trạng thái khác cho ack.
- Đây là lỗi có trước khi đại tu (baseline-test.log 2026-12-16 cũng có 2 fail), không liên quan bản vá agent.

### O2. Chưa đạt tiến độ đầy đủ

Đã xong L0 (baseline) và một phần L1 (vá P0/P1 ở agent_svc). Chưa thực hiện: L2 (hạ tầng đo), L3 (hợp nhất hợp đồng), L4 (backend lõi), L5 (agent lõi còn lại: RAG eval/rerank/HNSW), L6 (frontend lõi), L7 (storefront lõi), L8 (nâng toolchain), L9 (dọn nợ).
