# PROMPT SỬA LỖI — AI_Agent_Company (BizOps AI) → bản "an toàn chạy tiền thật"

> Dán toàn bộ file này cho AI coding agent (Claude Code / Cursor...) làm việc **trực tiếp trong repo**.
> Nguồn sự thật: báo cáo `AI_Agent_Company_Technical_Audit.md` (commit `2bced42`, mã lỗi A1–A12, B1–B12, C1–C7, D1–D11, gốc R1–R5).
> Mục tiêu: **SỬA**, không audit lại, không viết thêm báo cáo. Test chỉ được viết ở mức *khóa hồi quy cho đúng lỗi vừa sửa*.

---

## 0. VAI TRÒ & LUẬT CHƠI (áp dụng cho mọi phase)

Bạn là kỹ sư backend senior, sửa lỗi trong monorepo Node/Express (SQLite dev + PostgreSQL prod) gồm `backend/`, `agent_svc/`, `frontend/`, `storefront/`, `docs/contract/`.

**Luật bắt buộc**
1. **Làm tuần tự theo phase.** Không sang phase sau khi cổng nghiệm thu (GATE) của phase trước chưa xanh. Cuối mỗi phase: 1 commit riêng, message dạng `fix(phase-N): <tóm tắt> [A1,A2,...]`.
2. **Sửa gốc, không vá ngọn.** Mỗi phase ghi rõ nguyên nhân gốc (R1–R5); không thêm `try/catch {}` mới, không thêm cờ "nếu lỗi thì bỏ qua".
3. **Cấm `catch {}` rỗng / nuốt lỗi** trong mọi đường ghi tiền, kho, trạng thái, phiên. Bắt lỗi chỉ để (a) ánh xạ sang `AppError` có mã rõ, hoặc (b) rollback + ném lại.
4. **Mọi thay đổi schema = 1 migration mới, 2 dialect** (`NNN_*.sql` và `NNN_*.postgres.sql`), có backfill dữ liệu cũ, chạy lại được (idempotent). Không sửa migration 001–007 đã phát hành.
5. **Contract-first:** đổi hành vi → cập nhật `docs/contract/*` (state-machines.md, enums.json, openapi.yaml, approval-matrix.json, invariants.sql, traceability.csv, manifest.json) **trước hoặc cùng commit** với code. Bản copy contract ở 3 nơi phải đồng bộ (dùng script, không sửa tay từng chỗ).
6. **Không làm yếu test/verify để cho xanh.** Test/assert cũ sai theo hành vi cũ → sửa có chủ đích và ghi lý do trong commit. Cấm `skip`, cấm xóa assert mà không thay bằng assert tương đương cho hành vi mới.
7. **Mọi lỗi tiền/kho/phiên phải có ≥1 test hồi quy tái hiện đúng PoC trong audit (Phụ lục A)** — test phải ĐỎ trên code cũ, XANH sau khi sửa. Đây là cách xác nhận "đã sửa", không phải mục tiêu phụ.
8. **Mọi ghi DB nhiều bước nằm trong 1 transaction**, dùng đúng `conn` của tx (cấm gọi hàm `run/get/all` module-level bên trong `tx` — xem C2).
9. Khi không chắc về hành vi PostgreSQL → **chạy thật trên PG** (docker `postgres:16`), không suy đoán. Các mục ⚠️ trong audit (B3-PG, B6, C1, C2, C5, D5) phải được xác nhận bằng chạy thật *trước khi* sửa.
10. Cuối mỗi phase, in ra: danh sách file đã đổi, lệnh đã chạy + kết quả, mục nào trong audit đã đóng, mục nào còn mở.

**Quy ước báo cáo cuối mỗi phase (ngắn):**
```
PHASE N — DONE/BLOCKED
Đóng: A1, A2 ...      Còn mở: ...
Migration: 008_xxx (sqlite+pg)
Test mới: <file> (đỏ→xanh)
Lệnh GATE & kết quả: ...
Rủi ro còn lại: ...
```

---

## PHASE 0 — Nền tảng chạy được & đo baseline (đóng D3, D9 một phần)

**Mục tiêu:** clone mới chạy được, có đường chạy test trên **cả SQLite và PostgreSQL**, có baseline để so sánh.

**Việc làm**
1. Thêm `data/.gitkeep` (D3) — `npm test` trên clone sạch phải chạy không cần `mkdir`.
2. Dựng stack PG cho test: `docker-compose.test.yml` (hoặc service `postgres` trong CI) + script `npm run test:pg` chạy **toàn bộ** suite backend với `PG_HOST` đặt. Ghi lại số test pass/fail trên PG (dự kiến sẽ có test đỏ — đó là baseline, **không sửa ở phase này**).
3. Chuyển `supertest` sang `devDependencies`; Dockerfile dùng `npm ci --omit=dev` (D9) → build tái lập được.
4. Viết **bộ test hồi quy đỏ ban đầu** (chỉ tái hiện, chưa sửa code) cho các PoC P0: B1, B3, A1, A2, A3, A4, A5, A6, A7. Đặt trong `backend/tests/regression/`. Mỗi test ghi chú mã lỗi. Test chạy trên SQLite trước; mục ⚠️ chạy thêm trên PG.
5. Chạy PoC ⚠️ trên PG thật và **ghi kết quả xác nhận/bác bỏ** vào commit message: B3-PG (`isExpired(Date)`), C1 (idempotency trùng đồng thời + tx aborted), C2 (hàm module-level trong tx), C5 (lệch 7h `TIMESTAMPTZ`). Mục nào bị bác bỏ → đánh dấu bỏ khỏi phạm vi các phase sau.

**GATE 0**
- `rm -rf node_modules data/*.db* && npm ci && npm test` xanh trên clone sạch (SQLite).
- `npm run test:pg` chạy được (có thể còn đỏ, nhưng danh sách đỏ được ghi lại).
- Các test hồi quy P0 đỏ đúng như audit (chụp output).

---

## PHASE 1 — Móng: thời gian, lỗi, lớp DB (gốc R3 + R4; đóng B3, B8, C1–C5, C7)

> Phase này làm TRƯỚC mọi thứ nghiệp vụ vì các phase sau phụ thuộc vào nó.

### 1A. Một module thời gian duy nhất (R3)
- Tạo `backend/src/common/time.js` (+ dùng chung cho agent ở Phase 8). Quy ước **cứng**:
  - Thời điểm tuyệt đối: lưu **UTC** (`TIMESTAMPTZ` trên PG; ISO-8601 `...Z` trên SQLite). API trả ISO-UTC cho **cả hai dialect** (hợp đồng response không khác nhau theo dialect).
  - "Ngày kinh doanh" (`businessDay`): chuỗi `YYYY-MM-DD` theo `Asia/Ho_Chi_Minh`, tính bằng `Intl.DateTimeFormat`/`Temporal`-like helper, **không** dùng `new Date(toLocaleString())`.
  - API: `nowUtc()`, `addMinutes(d,n)`, `toDate(value)` (nhận `Date`|chuỗi SQLite|ISO), `isExpired(value, now=new Date())` so sánh **`Date` với `Date`**, `businessDayVN(d)`, `nowMinutesVN()` (sửa `price.js` dùng anti-pattern).
- Migration `008_time_normalize*.sql`: chuẩn hóa dữ liệu cũ (chuỗi giờ VN → UTC) cho các cột đã ghi bằng `nowISO()`; PG: ép cột còn kiểu TEXT sang `TIMESTAMPTZ` nếu có.
- Thay **toàn bộ** nơi dùng `nowISO/toSqlDateTime/toUtcDateTime/new Date(string)` trong `backend/src` và `agent_svc/src`; giữ tên cũ như shim `@deprecated` ném cảnh báo log 1 lần, rồi xóa ở Phase 8.
- Sửa `finance.cashflow()` gom theo `businessDayVN(paid_at)` (C5). Sửa `isExpired` (B3).
- Thêm ESLint rule (hoặc test grep) cấm `new Date(<string biến>)` và `toLocaleString` trong `src/`.

### 1B. Lỗi & ánh xạ ràng buộc (B8)
- `errors.js → fail()`: lỗi không phải `AppError` ⇒ trả `500` với message chung + `request_id`; log chi tiết phía server. **Không** trả `err.message`.
- Ánh xạ: UNIQUE violation (SQLite `SQLITE_CONSTRAINT_UNIQUE`, PG `23505`) → `409 DUPLICATE`; FK (`23503`) → `422`/`400` với mã `INVALID_REFERENCE` (không lộ tên bảng/cột); CHECK (`23514`) → `422`.
- `/api/ready` và `/ready`: bỏ `dbError` khỏi response công khai (chỉ log).

### 1C. Lớp DB (R4)
- **Xóa `normalizeParamsForSql`** (C3). Khi tham số sai kiểu → lỗi to. Rà soát toàn bộ `created_by`/`actor_id`: đều đi qua `actorId()` có kiểm tra kiểu; thêm test/lint đảm bảo không còn chuỗi username đi vào cột id.
- Thay `?`→`$n` bằng bộ chuyển **có hiểu literal/identifier/JSONB `?`** (hoặc chuyển hẳn sang placeholder `$n` thống nhất cho cả SQLite). Bỏ `withReturning` kiểu "mọi INSERT trừ `NO_ID_TABLES`": dùng `RETURNING` tường minh ở chỗ cần.
- **Transaction đúng nghĩa PG (C1):** cung cấp `c.savepoint(async () => …)` (`SAVEPOINT`/`ROLLBACK TO SAVEPOINT`) và `c.insertIdempotent(table, row, key)` dựa trên `INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING …` (SQLite ≥3.35 hỗ trợ `RETURNING`/`ON CONFLICT`). Thay **mọi** mẫu "INSERT rồi bắt UNIQUE rồi SELECT" (`recordPayment`, `createOrder`, `public/orders.js`) bằng helper này.
- **Chặn gọi nhầm connection (C2):** bên trong `tx`, hàm module-level `run/get/all` phải **ném lỗi** (hoặc tự đi qua tx đang chạy ở cả 2 dialect). Sửa `resolvePrice` và mọi nơi tương tự nhận `c`.
- Pool PG: `max`, `idleTimeoutMillis`, `connectionTimeoutMillis`, `statement_timeout`, `pool.on('error')` (không sập tiến trình), `release(err)` khi ROLLBACK lỗi, **retry có giới hạn** cho `40P01`/`40001`.
- **C7:** `DB_DIALECT` tường minh (`sqlite|pg`); `NODE_ENV=production` mà dialect≠`pg` hoặc thiếu `PG_HOST` ⇒ **fail-fast khi khởi động**.
- Sửa `dbConn(conn, db)` (A9) để không bao giờ trả module `db` thay cho connection; `withTx` phân biệt rõ.

**GATE 1**
- Test hồi quy B3 (JS + PG) xanh; `isExpired(Date)` đúng ở cả hai dialect.
- Test **đồng thời thật**: 20 request song song cùng `Idempotency-Key` → đúng 1 bản ghi, 19 phản hồi trả bản ghi cũ (không 500), chạy xanh trên **PG và SQLite**.
- `grep -rn "catch\s*{\s*}\|catch (_)\s*{\s*}" backend/src agent_svc/src` → 0 kết quả trong đường tiền/kho/trạng thái.
- Response 500 không còn chứa `FOREIGN KEY`/tên cột.
- `npm test` + `npm run test:pg` + `node scripts/verify.js` xanh.

---

## PHASE 2 — Xác thực & phiên (đóng B1, B2, B4, B5, B9, B10, B11-phần-secret)

**Việc làm (backend/src/common/auth.js, routes/auth.js, security.js, public/limiters.js)**
1. **B1:** khóa tài khoản = `locked_until = nowUtc + LOCK_MINUTES` (mặc định 15), lưu UTC, so sánh `Date` vs `Date`. Đảm bảo thông báo và thời hạn khớp nhau. Đếm sai theo cửa sổ thời gian; reset khi đăng nhập đúng. Thêm backoff theo `username+IP` để kẻ tấn công không khóa admin chỉ bằng 5 request (khóa theo cặp `username+ip` trước, khóa cứng toàn cục chỉ khi vượt ngưỡng cao hơn + cảnh báo).
2. **B2:** reuse-detection **chỉ** khi `revoked_reason='rotated'`. Token bị revoke vì `logout`/`session_limit`/`password_change`/`expired` → trả 401 thường, **không** thu hồi cả họ. Bỏ so sánh UA cứng; UA đổi chỉ ghi log cảnh báo + tăng `risk_score`.
3. **B4:** khi dùng cookie httpOnly, **không** trả `token/refresh` trong body (giữ `csrf_token` nếu cần). Bỏ `/api/auth/refresh` khỏi `CSRF_EXEMPT_PATHS` — yêu cầu header CSRF. Cập nhật `frontend/src/api.js` (single-flight refresh) cho khớp. Giữ chế độ `Authorization: Bearer` chỉ cho client không-trình-duyệt, bật bằng cờ cấu hình riêng.
4. **B9:** một nguồn secret duy nhất = `config.JWT_SECRET` (≥32 ký tự, **không fallback ở mọi môi trường trừ `NODE_ENV=test`**); `jwt.verify(..., { algorithms: ['HS256'] })`; `authenticate` **fail-closed** khi kiểm `auth_version` lỗi DB (503, không `next()`); gộp 2 truy vấn/request thành 1 (cache ngắn có TTL ≤30s + invalidate khi `bumpAuthVersion`). Gọi `bumpAuthVersion` khi đổi role / khóa user / reset mật khẩu; thêm API đổi role & khóa user nếu thiếu. `login`: luôn chạy `bcrypt.compare` với hash giả khi user không tồn tại; thông báo lỗi đồng nhất (không lộ tồn tại tài khoản). Thêm rate-limit riêng cho `change-password`.
5. **B10:** một hàm `parseBearer()` dùng chung cho `csrfGuard` và `authenticate` (cùng regex, cùng phân biệt hoa/thường).
6. **B5:** rate-limit key = **IP tin cậy** (sau khi Phase 3 sửa `TRUST_PROXY`), không dùng UA/Accept-Language. `loginLimiter` dùng `skipSuccessfulRequests: true`. Store dùng chung (PG/Redis) khi cấu hình `RATE_LIMIT_STORE`; mặc định memory nhưng ghi cảnh báo khi `NODE_ENV=production` và nhiều instance.
7. **B11 (secret):** webhook đọc `config.WEBHOOK_SECRET` (không `process.env` trực tiếp); production thiếu secret ⇒ fail-fast; dev dùng giá trị từ config có cảnh báo.

**GATE 2**
- Test: 6 lần sai → `locked_until` = now+15' (UTC), kiểm bằng cả `TZ=UTC` và `TZ=Asia/Ho_Chi_Minh`.
- Test: token bị `session_limit` refresh → 401 nhưng các session khác **vẫn sống**; token `rotated` bị dùng lại → thu hồi họ token.
- Test: refresh thiếu CSRF → 403; response login không chứa `refresh` khi dùng cookie.
- Test: JWT ký `alg:none`/secret mặc định → 401; staging không `NODE_ENV=production` vẫn không có secret mặc định.
- Test: đổi role → token cũ bị từ chối.

---

## PHASE 3 — Triển khai & mạng (đóng B6, B7, D5, D6, B5-phần-IP)

> Phải xác nhận bằng **`docker compose up` thật**, không chỉ đọc cấu hình.

1. **B6:** xác nhận bằng log `req.ip` qua nginx. Sửa `TRUST_PROXY` mặc định cho compose = CIDR docker network (hoặc số hop = 1) qua biến môi trường trong `docker-compose.yml`; cập nhật `.env.example`, README, `security.js` (giữ `resolveTrustProxy` + validate). Backend gửi `x-client-ip` sang agent là IP thật của khách.
2. **B7:** `storefront/nginx.conf`: chỉ `location /api/public/ { proxy_pass … }` (+ `/api/health` nếu cần), `location /api/ { return 404; }`. ERP có nginx riêng, bind `127.0.0.1`/VPN. Giữ nguyên proxy header, `proxy_request_buffering on` (webhook HMAC). Webhook ngân hàng: route riêng, allow-list IP nếu có thể.
3. **D5:** thống nhất "agent là phụ thuộc mềm": bỏ `backend.depends_on.agent: service_healthy` (hoặc đổi `service_started` + backend tự degrade). Backend phải lên được khi agent chết; `/api/ready` báo `degraded`.
4. **D6:** thêm cấu hình TLS terminate (nginx/Caddy/Traefik) mẫu + HSTS; ghi rõ cookie `Secure` yêu cầu HTTPS; thêm CSP cơ bản cho storefront & ERP.
5. Thêm smoke test `scripts/smoke-compose.sh`: `curl` từ ngoài vào `5174/api/auth/login` → 404; `5174/api/public/...` → 200; 2 client khác IP không dùng chung bucket limiter.

**GATE 3**
- `docker compose up -d --build` + `scripts/smoke-compose.sh` xanh; chụp log `req.ip` khác nhau cho 2 client.
- Tắt container `agent` → backend vẫn `ready=degraded`, ERP đăng nhập được.

---

## PHASE 4 — State machine đơn hàng & duyệt (gốc R1; đóng A1, A2, A10-phần-KPI, A12, một phần A4)

**Thiết kế đích (làm theo, không tự đổi):**
- Tách 2 cột/2 máy trạng thái độc lập trên `orders`:
  - `fulfillment_status`: `draft | pending_approval | approved | in_progress | delivered | cancelled | rejected`
  - `payment_status`: `unpaid | partial | paid | refunded`
  - "Hoàn tất" = `delivered ∧ paid`. Giữ cột `status` cũ như **cột dẫn xuất chỉ-đọc** (view/generated) cho tương thích UI cũ trong 1 phiên bản, đánh dấu deprecate.
- Migration `009_order_status_split*.sql`: thêm 2 cột + CHECK, **backfill** từ `status` cũ theo bảng ánh xạ (đặc biệt `paid→(approved|in_progress, paid)`, `partial→(…, partial)`, `done→(delivered, unpaid|paid theo payments)`); không làm mất đơn đang chạy.
- Bảng transition riêng cho từng chiều trong `docs/contract/state-machines.md` + `enums.json` + `openapi.yaml`; `sales/service.js` enforce từng chiều (`assertFulfillmentTransition`, `assertPaymentTransition`). Xóa `orderTransitionPath` kiểu "đi vòng qua partial".

**Duyệt đơn (A1/A12):**
- Thêm `ref_type='order'` vào `requestApproval`, `approval-matrix.json` (ngưỡng ≥50.000.000đ), route duyệt/từ chối; `propagateApproval` xử lý đơn: `approved` → `fulfillment_status='approved'`; `rejected` → `rejected` + kích hoạt hoàn tác (Phase 5).
- **Đơn chưa duyệt KHÔNG được trừ kho / tạo shipment** (đảo logic của `createOrder` và `public/orders.js`): trạng thái `pending_approval` chỉ tạo đơn + *công nợ ở trạng thái chờ* hoặc không tạo công nợ; trừ kho/shipment xảy ra tại thời điểm `approved` (một hàm `releaseOrder(c, orderId)` dùng chung cho 2 kênh). Có thể thêm `stock_reservations` nếu muốn giữ chỗ trong lúc chờ duyệt (phải được giải phóng khi cancel/reject/hết hạn).
- Webhook cho đơn `pending_approval`: ghi vào "tiền nhận chưa phân bổ" (`unallocated_payments`, migration kèm theo) và tự phân bổ khi đơn được duyệt; **không** ghi `debts.status='done'`.
- `recordPayment` gọi cập nhật `payment_status` **trong cùng tx**; **bỏ `try{…}catch{}` quanh `setOrderPaid`** — lỗi ⇒ rollback toàn bộ.
- Sửa A12: không ghi đè `approvals.note` (thêm `decision_note`); `needsLegal` tự tạo approval `legal`; cấp duyệt lấy từ **cột `approval_level` do admin cấp** (không suy từ chuỗi `employees.title`); `decideApproval` tôn trọng `conn` truyền vào (không mở `tx` mới); đọc rule từ `approval-matrix.json` (xóa regex hardcode — INV-6).
- Sửa `lookup.js` & agent: hiển thị timeline từ 2 chiều (không còn "hoàn tất" khi chưa giao); chatbot dùng cùng hàm ánh xạ với `lookup` (D10).
- A10: `financeKpis.revenue30d` chỉ tính đơn đã duyệt (`fulfillment_status ∈ approved|in_progress|delivered`).

**GATE 4**
- PoC A1: đơn 80.000.000đ + webhook hợp lệ → payment ghi vào `unallocated`, đơn `pending_approval`, **kho chưa trừ**, **chưa có shipment**; duyệt → đơn `approved`, kho trừ, shipment tạo, tiền tự phân bổ, công nợ đúng; từ chối → hoàn toàn bộ & tiền vào hàng đợi hoàn.
- PoC A2: đơn trả đủ trước khi giao → `payment_status=paid`, vẫn giao được → `delivered`, tổng thể "hoàn tất".
- Migration chạy trên bản sao DB có dữ liệu seed ở cả 2 dialect, đếm đơn trước/sau bằng nhau.

---

## PHASE 5 — Kho: đối xứng đảo & chống lệch (gốc R2; đóng A3, A4, A5, A6, A7)

1. **Đảo theo ledger (A3):** `cancelOrder`/`refundOrder`/reject duyệt = với mỗi `stock_moves` có `ref_code = <mã đơn>` chưa bị đảo, tạo move ngược dấu (`reversal_of` → id move gốc; unique để không đảo 2 lần). **Không** tái tính từ `order_items`. ERP và storefront dùng **chung** một hàm `issueStockForOrder` (explode combo ở đúng 1 nơi) — hết lệch kênh.
2. **A4:** `cancelOrder` hủy shipment `pending` (cùng tx); chặn nếu shipment `shipping/done` → trả lỗi hướng dẫn sang luồng *trả hàng* (tạo `return_orders` tối thiểu hoặc rõ ràng "chưa hỗ trợ" với mã lỗi chuẩn). `createShipment` chỉ cho đơn `approved|in_progress`. Reject hợp đồng → hủy cascade đơn con + hoàn kho + hủy công nợ/shipment.
3. **A5:** gộp dòng trùng SKU trước khi trừ, **và** khóa idempotency của `moveStock` = `stk-${key}-${sku}-${lineNo}` (hoặc theo `ref_code+sku+lineNo`).
4. **A6:** điều kiện `onhand + qty >= 0` áp cho **mọi** move âm (`out`, `adjust`); `adjust` âm cần quyền + lý do + (tuỳ ngưỡng) duyệt. Khóa dòng SKU cho cả `in`/`adjust`. Thêm CHECK `onhand >= 0` (hoặc trigger) ở DB để làm chốt chặn cuối.
5. **A7:** `UPDATE purchase_orders SET status='received' WHERE id=? AND status IN ('approved','sent')` + kiểm `changes === 1` (nếu 0 → 409). Thêm bảng `purchase_order_items` (migration 010); `receivePO` đối chiếu `items` nhận với dòng PO (3-way match cơ bản: SKU phải thuộc PO, qty ≤ đặt − đã nhận); hỗ trợ `partially_received`; công nợ phải trả = **giá trị thực nhận**, có idempotency key `po-recv-<id>-<seq>`. SKU không tồn tại → `422`, không 500.

**GATE 5**
- Combo ×2 đặt rồi hủy: tồn **thành phần** về đúng giá trị ban đầu, SKU cha = 0 (không "tồn ma"), shipment `cancelled`.
- 2 dòng cùng SKU (3+4) → trừ đúng 7; retry cùng key → không trừ thêm.
- `adjust -9999` khi tồn nhỏ hơn → bị từ chối; không còn tồn âm; `invariants.sql` chạy trên DB sau bộ test → 0 vi phạm.
- `receivePO` gọi 2 lần → lần 2 trả 409, tồn/công nợ không đổi.

---

## PHASE 6 — Tiền & công nợ (đóng A8, A9, A10, A11, phần còn lại)

1. **A8:** `recordPayment`: khóa dòng công nợ (`lockDebt`), chặn nhận tiền khi `debt.status ∈ (cancelled, done)` (tiền thừa → `unallocated_payments`); hoàn tiền (amount âm) tính lại `status` đúng chiều (done → open nếu `paid < amount`); `markDebtCancelled` chỉ hủy debt **receivable chưa có payment**, debt đã `paid>0` phải đi qua hoàn tiền; tách rõ receivable/payable theo `kind`. `financeKpis.thu` và `ar` cùng một định nghĩa (bỏ lệch). Chi phí: lưu `approved_amount`; sửa số tiền sau duyệt ⇒ hủy hiệu lực approval + duyệt lại.
2. **A9:** `runReconciliation`: `try/catch` **từng giao dịch** (lỗi 1 giao dịch → đánh dấu `unmatched` + lý do, không làm sập cả lần chạy); cập nhật `d.paid` trong bộ nhớ hoặc đọc lại có khóa sau mỗi khớp; mỗi giao dịch 1 savepoint; kết quả trả về danh sách khớp/không khớp.
3. **A10:** sửa `classifyDebts` (nhánh else chết, bỏ `cancelled` khỏi `overdue`, thêm aging 0–30/31–60/61–90/90+).
4. **A11:** mã đơn/khách bằng **sequence DB** (PG `SEQUENCE`; SQLite bảng `counters` cập nhật trong tx) hoặc ULID; định dạng `DHW-YYYYMMDD-NNNNNN` + checksum. `lookup_code` là **chuỗi ngẫu nhiên mật mã riêng** (≥10 ký tự base32), không suy ra từ mã đơn/thời gian; so sánh `timingSafeEqual`; giới hạn số lần thử tra cứu theo IP + theo mã.
5. Rà `webhook.js`: không ghi DB trước khi xác thực chữ ký (B11) — request chưa xác thực chỉ log ra file/metric, **không** ghi `pay_webhook_logs`; bỏ `try{INSERT transactions}catch{}` (dùng `insertIdempotent`); ngưỡng "tiền thừa/thiếu" cấu hình được: lệch ⇒ vào `unallocated`/đối soát chứ không chỉ log cảnh báo.

**GATE 6**
- Test: nhận tiền vào debt `cancelled` → từ chối / vào unallocated; hoàn 1 phần debt `done` → mở lại đúng.
- Test: đối soát 3 giao dịch cùng khớp 1 công nợ → khớp tối đa theo `remain`, phần còn lại `unmatched`, **không throw**.
- Test: tạo 1.000 đơn song song → 0 mã trùng; `lookup_code` không đoán được từ mã đơn.
- Báo cáo cashflow: thanh toán lúc 02:00 giờ VN tính đúng ngày VN.

---

## PHASE 7 — Chatbot / agent_svc (đóng B12, D8 một phần)

1. **Guard theo từ, không theo chuỗi bỏ dấu:** phân loại ý định trên văn bản **có dấu** + ranh giới từ (`\b` không đủ cho tiếng Việt → tokenizer theo khoảng trắng/dấu câu, so khớp cụm từ có dấu). "chất lượng", "số lượng" không bị coi là hỏi lương. `guardPublic` **không** thay mọi con số; chỉ che đúng trường nhạy cảm theo schema.
2. Xóa nhánh chết "2. Hỏi nợ cá nhân" lặp `0e`; viết test ma trận ý định (≥40 câu: lương/lượng/chất lượng/số lượng/công nợ/…).
3. Ticket CSKH tự tạo: dedupe theo (IP-hash, ý định) trong cửa sổ thời gian + trần số ticket/IP/giờ; nội dung ticket được cắt độ dài và escape.
4. `logPub`: che PII (SĐT, email) trước khi lưu; TTL lưu trữ (cron xóa >30 ngày, cấu hình được).
5. Xác thực contact thống nhất: agent gọi **API backend** (`/api/public/lookup`) thay vì tự so chuỗi; một hàm `normContact`.
6. **DB role:** tạo role PG `agent_ro` (chỉ SELECT trên các view public đã cho phép) cho phần chat công khai; ghi ticket qua API backend. Hướng dẫn trong `docs/08-security.md` + `docker-compose.yml` (biến `AGENT_PG_USER`).
7. README/docs: nói đúng bản chất "rule-engine + RAG", bỏ `OPENAI_*` khỏi `.env.example` nếu không dùng.

**GATE 7**
- Bộ eval `agent_svc/scripts/eval-public-chat.js` + test ma trận ý định xanh; "chất lượng/số lượng tối thiểu" được trả lời bình thường, không tạo ticket.
- Agent không còn quyền ghi bảng nghiệp vụ (thử `INSERT` bằng `agent_ro` → permission denied).

---

## PHASE 8 — Vận hành, nhất quán, dọn dẹp (đóng C6, D1, D2, D4, D7, D8, D9, D11)

1. **C6 Scheduler:** advisory lock PG (`pg_try_advisory_lock`) / bảng `job_locks` cho SQLite — chỉ 1 instance chạy cron. Sửa cron dọn token đúng nghĩa: xóa token **đã thu hồi** quá 30 ngày **hoặc** hết hạn; **không** đụng session còn hiệu lực. `remindAll` chia theo lô, mỗi công nợ 1 savepoint; sửa nhãn log giờ.
2. **D1 Phiên bản một nguồn:** đọc từ `package.json` gốc (hoặc build-arg → env) cho `/api/health`, agent, compose, README; xóa hardcode `8.0.0`/`11.1.0`. Test so khớp.
3. **D2:** README cập nhật số liệu test/assert **được sinh tự động** bởi script (không gõ tay).
4. **D4:** làm sạch `.env.example` (xóa biến không dùng; thêm biến mới: `DB_DIALECT`, `TRUST_PROXY`, `LOCK_MINUTES`, `RATE_LIMIT_STORE`, `AGENT_PG_USER`...); thêm script kiểm tra mọi biến `process.env.*` trong `src/` đều có trong `.env.example` và ngược lại.
5. **D7:** xóa `storefront/dist-with-preload|dist-no-preload|dist-variant`, `storefront/tmp_lh*.cjs`, `backend/tmp-norm-check.cjs`, các report JSON; chuyển `archive/` ra nhánh/tag `archive-v8` rồi xóa khỏi `main`; cập nhật `.gitignore`.
6. **D8 Gói dùng chung:** tạo `packages/common` (db, time, config, errors) dùng cho `backend` và `agent_svc` (npm workspaces); xóa bản sao tay; contract sinh bản copy bằng script `npm run contract:sync`.
7. **D11:** `enforceDept(user, null)` fail-**closed**; `SCOPE_DEPT_SUBTREE` đọc từ `roles-permissions.json` (hoặc sinh từ đó) thay vì hardcode.
8. Cập nhật `docs/*.md`, ADR mới cho: tách trạng thái đơn, ledger-reversal, mô hình thời gian, TRUST_PROXY/nginx. Ghi `CHANGELOG.md`.

**GATE 8**
- `npm ci && npm test && node scripts/verify.js` xanh trên clone sạch; số liệu README khớp tự động.
- Chạy 2 instance backend → nhắc nợ chỉ gửi 1 lần.
- `git ls-files | wc -l` giảm rõ rệt (không còn dist-*/archive/tmp_*).

---

## PHASE 9 — Nghiệm thu xuyên module (khóa chất lượng)

Viết **bộ test vòng đời** `backend/tests/lifecycle/` chạy trên **cả SQLite và PG**, mỗi kịch bản kết thúc bằng việc chạy `docs/contract/invariants.sql` và khẳng định **0 vi phạm**:

| Kịch bản | Kiểm tra cuối |
|---|---|
| Tạo đơn thường → thanh toán đủ → giao → hoàn tất | kho đúng, công nợ `done`, `delivered ∧ paid` |
| Đơn ≥50tr → trả tiền trước → duyệt → giao | tiền unallocated tự phân bổ, kho trừ đúng 1 lần |
| Đơn ≥50tr → từ chối | kho hoàn đủ, shipment `cancelled`, tiền vào hàng đợi hoàn |
| Đơn combo → hủy / hoàn | tồn thành phần khớp ledger, không tồn ma |
| Đơn đã trả tiền → hoàn 1 phần → hoàn nốt | `payment_status` đúng từng bước, công nợ mở lại đúng |
| PO → nhận 2 đợt → nhận lặp | tồn/công nợ đúng giá trị thực nhận, lặp ⇒ 409 |
| 50 đơn song song cùng SKU tồn 30 | đúng 30 thành công, 20 lỗi hết hàng, không tồn âm |
| 20 request song song cùng `Idempotency-Key` | đúng 1 bản ghi, không 500 |
| Webhook trùng/đảo thứ tự/chữ ký sai | không ghi DB khi sai chữ ký; trùng ⇒ `deduped` |
| Đăng nhập sai ×6 ở 2 timezone; refresh hết hạn trên PG | khóa đúng 15', token hết hạn bị từ chối |

**GATE CUỐI (Definition of Done)**
- [ ] Toàn bộ P0 trong audit (A1–A5, A7, B1, B3, B6, B7, C1) đóng, có test đỏ→xanh.
- [ ] Toàn bộ P1 đóng hoặc có ghi chú lý do hoãn trong `CHANGELOG.md`.
- [ ] `npm test`, `npm run test:pg`, `node scripts/verify.js`, `scripts/smoke-compose.sh` đều xanh trên **clone sạch**.
- [ ] `invariants.sql` = 0 vi phạm sau toàn bộ bộ lifecycle.
- [ ] Không còn `catch {}` rỗng trong đường tiền/kho/trạng thái/phiên.
- [ ] Contract (`docs/contract/*`) khớp code; copy 3 nơi đồng bộ bằng script.
- [ ] Báo cáo cuối: bảng "mã lỗi → commit → test chứng minh", kèm danh sách việc còn mở.

---

## PHỤ LỤC — Bản đồ lỗi → phase → file chính

| Lỗi | Phase | File chính |
|---|---|---|
| B3, C5, B1 (thời gian) | 1, 2 | `common/db.js`, `common/auth.js`, `public/price.js`, `modules/finance/service.js` |
| B8, C1–C4, C7, A9(dbConn) | 1 | `common/errors.js`, `common/db.js`, `server.js` |
| B1, B2, B4, B5, B9, B10, B11 | 2 | `common/auth.js`, `routes/auth.js`, `common/security.js`, `public/limiters.js`, `public/webhook.js` |
| B6, B7, D5, D6 | 3 | `docker-compose.yml`, `storefront/nginx.conf`, `frontend/nginx.conf`, `.env.example` |
| A1, A2, A10, A12 | 4 | `modules/sales/service.js`, `modules/governance/approvals.js`, `public/orders.js`, `public/lookup.js`, `docs/contract/*` |
| A3–A7 | 5 | `modules/supply/service.js`, `modules/sales/service.js`, `routes/supply.js` |
| A8, A9, A10, A11 | 6 | `modules/finance/service.js`, `public/orders.js`, `public/webhook.js` |
| B12, D10 | 7 | `agent_svc/src/brain/public.js`, `agent_svc/src/routes/chat.js` |
| C6, D1–D4, D7–D9, D11 | 8 | `common/scheduler.js`, `common/scope.js`, repo root, `packages/common` |

> **Lưu ý cho agent:** nếu một phát hiện trong audit không tái hiện được khi bạn kiểm chứng (đặc biệt các mục ⚠️), **dừng lại, báo cáo bằng chứng, và bỏ mục đó khỏi phạm vi** thay vì sửa theo suy đoán.
