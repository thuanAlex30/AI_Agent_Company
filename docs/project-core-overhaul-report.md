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
| 5 | P1 | `agent_svc/src/rag.js` (`keywordSearch`) | Contract hứa `score` chuẩn hoá 0..1 nhưng đường keyword trả thang điểm thô của ranker cũ (đo được `4.470`) → caller so ngưỡng/hiển thị đều sai | probe in ra `public/bao-mat.md@4.470` với `MIN_SCORE=0.30` | **Đã vá**: trả `x.s` (overlap chuẩn hoá), cùng thang với đường vector |
| 6 | P1 | `agent_svc/src/brain/{public,cskh,guard}.js` | Danh sách cụm từ injection/nhạy cảm bị chép ở 3 nơi, không test đối chiếu; `"gia nhap hang"`, `"chi phi nguyen lieu"`, `"bien loi nhuan"`, `"liet ke tat ca khach hang"` lọt hoàn toàn và được trả lời như câu hỏi menu | `scripts/probe-injection.js`: 8/15 biến thể lọt, `intent=info` không ticket | **Đã vá**: một nguồn duy nhất `brain/guard.js` (`detectInjection` / `detectSensitiveAsk` / `isSalaryAsk`), 3 brain chỉ còn hành vi; probe lại: mọi biến thể bị chặn + ticket |

Commit: `271cdb7` (vá agent P0/P1), `20143bf` + `9e8ab22` (index L4), L5 guard/RAG chưa commit.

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

### L5 — Agent lõi: RAG + guardrail (đo được)

| Phép đo | Trước | Sau |
|---|---|---|
| `agent_svc npm test` | 135 pass / 0 fail | **141 pass / 0 fail** (+6 test adversarial) |
| `agent_svc npm run lint` | 0 error | **0 error** |
| RAG eval `recall@3` / `wrong@3` | 100.0% / 10.0% | 100.0% / 10.0% (không đổi — xem ghi chú) |
| RAG eval `MRR` | 0.919 | 0.919 |
| Injection probe: số biến thể lọt | 8/15 | **0/15** |

**Quét ngưỡng (`scripts/eval-threshold-sweep.js`)** trên 40 câu eval, để chọn `RAG_MIN_SCORE` bằng số đo thay vì cảm tính:

| Ngưỡng | recall@3 | MRR | wrong@3 |
|---|---|---|---|
| 0.20 | 100.0% | 0.919 | 40.0% |
| 0.25 | 100.0% | 0.919 | 20.0% |
| **0.30 (hiện tại)** | **100.0%** | **0.919** | **10.0%** |
| 0.35 | 95.2% | 0.871 | 10.0% |
| 0.40 | 87.1% | 0.820 | 10.0% |
| 0.45 | 75.8% | 0.707 | 0.0% |

→ 0.30 đúng là điểm trên "khuỷu" đường cong: giữ 100% recall. Đưa wrong về 0% cần 0.45 nhưng mất 24 điểm recall. **Giữ 0.30**; nếu sau này có embedding thật thì phải quét lại (đường vector đổi phân bố điểm).

**Giới hạn phải nói rõ:** `kb_chunks` chưa có embedding trong môi trường này, nên "hybrid" thực chất vẫn là keyword + ngưỡng. Các con số recall/MRR ở trên **không** chứng minh được gì về chất lượng vector search; chúng chỉ đo nhánh keyword. Đường vector (`retrieve` với `hasVectors`) vẫn chưa có phép đo thật cho tới khi có `EMBEDDING_*` và dữ liệu đã embed.

## Đang mở

### O1. ĐÃ GIẢI QUYẾT — 3 test notification đỏ

Chọn hướng **(A)**: giữ thiết kế ack-based (`sent` = client đã nhận), sửa 3 test cho đúng ngữ nghĩa. Lý do: transport chỉ biết "đã đẩy payload", không biết client đã nhận; đánh `sent` sớm sẽ làm mất khả năng phân biệt "đã gửi nhưng chưa đọc".

Hệ quả phụ đã ghi nhận: thông báo gửi mà chưa đọc nằm `pending` → outbox phình. Đã vá phần index (`033_v1936_outbox_user_index`): sweep query từ **7.0ms → 0.84ms** trên 759k dòng. Việc dọn backlog dữ liệu (retention) vẫn còn mở.

### O2. Chưa đạt tiến độ đầy đủ

Đã xong L0 (baseline), L1 (vá P0/P1 ở agent_svc), L4 (backend lõi: index + đo hiệu năng), và L5 (agent lõi: RAG ngưỡng + guardrail adversarial). Chưa thực hiện: L2 (hạ tầng đo), L3 (hợp nhất hợp đồng), L6 (frontend lõi), L7 (storefront lõi), L8 (nâng toolchain), L9 (dọn nợ).
