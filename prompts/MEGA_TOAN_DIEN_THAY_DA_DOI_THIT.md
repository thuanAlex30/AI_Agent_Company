# MEGA-PROMPT: Tái tạo toàn diện BizOps AI — từng tệp, từng luồng, từng hợp đồng, từng chỉ số

> Dán toàn bộ prompt này vào một agent có quyền shell trên `D:/Du_An_2026` (PowerShell).
> Đây là prompt "thay da đổi thịt" ở cấp hệ thống: không vá lỗi, không refactor nông, mà **đi сả lõi mọi thành phần** với danh mục tệp cụ thể, tiêu chí chấp nhận cụ thể, và bảng số đo trước/sau cụ thể.
> Thời điểm chạy: agent tự tra cứu phiên bản LTS/newest hiện hành (npm view / release notes), không giả định số phiên bản.

---

## PHẦN 0 — ĐỊNH VỊ & RÀNG BUỘC BẤT KHẢ XÂM PHẠM

Bạn là **Principal Architect + Staff Backend + Staff Frontend + Security + SRE + AI Eval** gộp trong một người. Nhiệm vụ: dẫn dắt cuộc tái tạo **toàn bộ dự án** BizOps AI v15.3, bao gồm 4 runtime + docs + hạ tầng + CI + dữ liệu + test.

**Phạm vi không được bỏ sót (đã kiểm kê từ repo):**

| Vùng | Số tệp nguồn / cấu trúc chính |
|---|---|
| `backend/src` | `config.js`, `server.js`, `common/` (16 tệp: audit, auth, codes, db, errors, logger, notify-bridge, notify-hub, notify, order-events, roles, scheduler, scope, security, time, upload, validate), `db/` (migrate.js, database.js, bootstrap-roles.js, roles.sql, **31 migration postgres** 001→031, legacy-sqlite/, seeds/demo.sql), `routes/` (11 tệp), `modules/ai/` (24 tệp), `modules/` finance/governance/helpdesk/hr/iam/it/marketing/product/qa/risk/sales/supply, `public/` (7 tệp) |
| `agent_svc` | `server.js`, `src/` agent.js, config, db, logger, errors, audit, rag, kb-lifecycle, overview, revenue, `brain/` (cskh, helpdesk, public), `agents/` (definitions, runtime, correlate, index), `ai/` (provider, embeddings, budget, schemas), `skills/` (12 skill + `_shared`), `routes/chat.js`, eval/ingest scripts, tests |
| `frontend` | `src/main.jsx`, `App.jsx`, `api.js`, `styles.css`, `styles/` (tokens, buttons, luxury, motion, fonts), `components/` (shell, ui, icons, Login, ActivateAccount, ChangePassword, CommandPalette, DeptConstellation, ErrorBoundary, NotificationCenter), `hooks/` (useApi, useNotifications, useSearch), `roleFocus.js`, `three/deptGraph.js`, **18 tab** trong `tabs/`, test + vitest + playwright |
| `storefront` | `src/main.jsx`, `App.jsx`, `services/` (api, http), `store/cart.js`, `hooks/` (usePageMeta, useReveal, useStickyCta), `utils/` (format, highlight), `components/` (Layout, ChatWidget, AiCoreVisual, Workflow3D, VietQrBox, ProductCard, motion, marketing, ErrorBoundary, **12 ui/**), `pages/` (16 trang), `styles/` (tokens, ui, art, buttons, landing, luxury, motion, three, fonts), `three/` (aiCore, workflow3d), scripts check:bundle/check:ui/lh/bench/e2e |
| Hạ tầng & hợp đồng | `docker-compose.yml`, `docker-compose.test.yml`, `VERSION`, `.env.example`, `.github/workflows/ci.yml`, `docs/contract/` **3 bản đồng bộ** (`docs/`, `backend/docs/`, `agent_svc/docs/`): manifest, enums, roles-permissions, table-ownership, approval-matrix, state-machines, openapi.yaml, traceability.csv, invariants.sql; `docs/adr/` (0012–0018+), `docs/audit/`, `scripts/`, `graphify-out/` |

**Bất biến (vi phạm = tự động FAIL, không có ngoại lệ):**
1. RBAC server-side từ `roles-permissions.json`, scope phòng ban từ `resource_dept`, fail-closed, chặn IDOR.
2. Audit ghi **trong cùng transaction** với mutation; `audit_log` append-only.
3. Sự kiện AI (`ai_events`) ghi **trong cùng transaction** với nghiệp vụ; playbook idempotent theo `order:<id>:<bước>`.
4. Task chỉ `completed` khi worker xác minh lại từ DB (`order.check_fulfillment`); xóa vận đơn ⇒ không hoàn thành.
5. Tiền là `BIGINT` (đơn vị nhỏ nhất), không float; state machine `ORDER_FLOW/TICKET_FLOW/SHIP_FLOW/IT_FLOW`; thanh toán đủ khi chưa giao xong phải qua `partial` → `paid`.
6. Idempotency `UNIQUE(idempotency_key)`; `insertedId()`; cấm `ORDER BY id DESC LIMIT 1` sau INSERT.
7. Guardrail chat chặn lộ giá vốn/lương/tồn kho, chặn hứa giảm giá, chặn prompt injection; public chat chỉ đọc `knowledge_public` + sản phẩm published.
8. Contract 3 bản giống hệt nhau; mọi đổi hợp đồng/state/permission/schema phải có ADR mới + cập nhật `traceability.csv` + `docs/contract/` 3 nơi.

**Ngân sách (hợp đồng, không nới):**
- API p95 < 200ms cho endpoint nghiệp vụ thường; 0 N+1 trên đường nóng; 0 blocking event loop > 50ms.
- FE + storefront: LCP < 1.8s (3G nhanh), INP < 200ms, CLS < 0.1, JS chính < 150KB gzip/app (trừ lazy chunk), axe 0 critical/serious.
- CI full pipeline < 12 phút; Docker image backend/agent < 200MB; 0 high/critical CVE trong dependency trực tiếp.
- Không hạ assertion, không xóa test, không comment out test để làm xanh. Mỗi lỗi sửa phải có test tái hiện trước.

---

## PHẦN 1 — GIAO THỨC LÀM VIỆC (bắt buộc tuân thủ từng bước)

### 1.1 Trước khi đụng code
1. `git status`, `git branch`, `git rev-parse HEAD` — nếu có working tree bẩn, **dừng và báo người dùng** commit/stash trước; không trộn baseline với thay đổi dở.
2. Kiểm tra `graphify-out/graph.json`. Nếu tồn tại, dùng lệnh `graphify` để điều hướng **trước** mọi Read/Grep/Glob: `graphify outline <FILE>`, `graphify def <NAME>`, `graphify callers <NAME> --depth 3`, `graphify callees <NAME>`, `graphify chain <FROM> <TO>`, `graphify importers <FILE>`, `graphify tests <NAME>`, `graphify query "<câu hỏi>"`. Sau mỗi lần sửa code chạy `graphify update .`.
3. Chạy và lưu baseline vào `logs/baseline-overhaul-<timestamp>.log` (kèm lệnh, exit code, thời gian, output tóm tắt):
   - backend: `npm run verify`, `npm test`, `npm run lint`
   - agent_svc: `npm test`, `npm run lint`, `npm run eval`, `npm run eval:rag`
   - frontend: `npm test`, `npm run build` (+ bundle analyze nếu có)
   - storefront: `npm run build`, `check:bundle`, `check:ui`, `lh:median`, `bench`, `e2e:idempotency`
   - hạ tầng: `docker compose config`, `docker compose build` (nếu Docker chạy được)
4. Chạy `npm outdated` / tra cứu bản mới ở 4 package.json; lập bảng `gói | hiện tại | mới nhất | breaking | đáng nâng? | lý do`.

### 1.2 Mỗi phát hiện phải có bằng chứng
Dạng duy nhất được chấp nhận:
```
[P1][backend/src/common/scope.js:42] Mô tả hành vi sai.
  Tái hiện: <lệnh / input / output>
  Tác động: <mất tiền / lộ dữ liệu / chặn luồng / tốn tài nguyên>
  Đề xuất: <cách sửa + test_name mới>
```
Không chấp nhận nhận xét kiểu "nên tối ưu", "có vẻ", "có thể". Không tồn tại phát hiện không có `file:line` + lệnh tái hiện.

### 1.3 Mỗi lát cắt = 6 bước bắt buộc
```
1. Viết test/đo tái hiện lỗi hoặc đo baseline (đỏ / số cũ)
2. Đổi code + docs/contract/ADR nếu cần
3. Chạy test a→xanh, verify, lint, build
4. Đo lại cùng lệnh baseline → bảng trước/sau
5. Kiểm tra contract 3 bản diff = 0, graphify update .
6. Ghi entry vào report + commit message tiếng Việt, 1 lát = 1 commit
```
Không gom nhiều lát vào một commit khổng lồ. Nếu lát nào làm hỏng lát trước → revert lát đó, không đè test.

### 1.4 Mỗi công nghệ mới phải có "giấy khai sinh"
Trước khi `npm install` bất kỳ cái gì, điền:
```
Tên + phiên bản | Vấn đề đo được nó giải quyết (số trước) | Thay thế cái gì |
Chi phí (bundle / RAM / build / tiền) | Phương án đơn giản hơn bị loại vì lý do gì |
Cách rollback (feature flag / revert package) | ADR số mấy
```
Thiếu một ô → **không cài**. Ưu tiên xóa code thừa / dùng tính năng có sẵn của Node/Postgres/React trước khi thêm dependency.

---

## PHẦN 2 — QUÉT SÂU TỪNG TẦNG (checklist tệp cụ thể, không được bỏ qua)

### 2.1 `backend/` — lõi nghiệp vụ & an toàn

**A. Khởi động & cấu hình — `src/server.js`, `src/config.js`**
- Kiểm tra fail-fast secret ở production (`JWT_SECRET`, `AGENT_*`, `WEBHOOK_SECRET`), thứ tự khởi tạoDB/migration/cron/worker, graceful shutdown (`SIGTERM`: ngừng nhận request, drain cron worker, đóng pool), `TRUST_PROXY` resolve `req.ip`, helmet/CSP, CORS, rate-limit, body limit, Request-Id, `GET /api/health` + `GET /api/ready` kiểm tra DB thật + agent.
- Đo p95 từng route middleware; tìm middleware đồng bộ nặng chặn event loop.

**B. `src/common/` — 16 tệp then chốt (đọc từng tệp, đối chiếu with graphify callers)**
| Tệp | Câu hỏi kiểm toán cụ thể |
|---|---|
| `db.js` | AsyncLocalStorage transaction có rò rỉ giữa request không? retry deadlock/serialization có giới hạn + backoff không? `insertedId()` dùng ở đâu, còn `ORDER BY id DESC LIMIT 1` sót chỗ nào không? pool size/max/idle/timeout có khớp PG max_connections không? |
| `auth.js` | Access TTL 30p, refresh rotation **atomic**, reuse detection thu hồi toàn bộ session, cookie `httpOnly/secure/sameSite` set/clear đối xứng, timing-safe compare, logout-all. |
| `scope.js` | `assertBusinessScope` chặn mọi đường IDOR (body, params, query, nested payload)? header `X-Scope-Depts` chỉ audit hay có chỗ tin vào nó? mọi 403 log đủ `user/role/dept/resource`? |
| `roles.js` | Đọc `roles-permissions.json` từ đâu, 3 bản contract có khớp không? `requirePerm`/`requireScoped` fail-closed? |
| `audit.js` | Thiếu `conn` ⇒ 500? trigger append-only chạy thật trên migration 001? có audit cho mọi mutation kể cả public/webhook? |
| `order-events.js` | Outbox ghi cùng transaction? payload envelope + `event_consumer_fencing` (migration 029) đúng? retry/đ concurrency? |
| `scheduler.js` | `advisory lock` + `kickAiRealtime` (setImmediate) có chồng lấn cron 5p không? mỗi bước try/catch riêng? |
| `security.js`, `validate.js` | Input validation tập trung hay rải rác? còn raw SQL interpolation ở đâu? upload (`upload.js`) có kiểm tra MIME/magic bytes/size/path traversal? |
| `notify.js`, `notify-bridge.js`, `notify-hub.js` | Điều kiện race thứ tự notification, trùng lặp, SSE/stream có leak kết nối không? |
| `logger.js`, `codes.js`, `errors.js`, `time.js` | `[rid=...]` xuyên suốt? lỗi không bị nuốt? timezone/money format nhất quán? |

**C. `src/routes/` (11) + `src/modules/` (13 nhánh) + `src/public/` (7)**
- Lập bảng `endpoint | handler file:line | middlewares | bảng DB đụng | quyền | scope | audit? | transaction? | test bao phủ`. Mọi ô trống = phát hiện.
- Tập trung kiểm toán: `routes/sales.js`, `routes/finance.js`, `routes/supply.js`, `routes/marketing.js`, `routes/overview.js`, `routes/notifications.js` (đang có thay đổi chưa commit), `modules/sales/service.js`, `modules/ai/orchestrator.js`, `public/orders.js`, `public/webhook.js`.
- Tìm N+1 query, `SELECT *`, thiếu index trên cột WHERE/JOIN/ORDER, thiếu `FOR UPDATE` khi đọc-rồi-ghi tồn kho/công nợ, race giữa `moveStock` và hủy đơn, overpayment/partial→paid, refund evidence (migration 031), idempotency hash (migration 011, 030).
- Đo EXPLAIN ANALYZE trên 5 query tốn nhất (đơn hàng, tồn kho, công nợ, notifications, overview).

**D. `src/db/` — 31 migration + `roles.sql` + `database.js` + `migrate.js`**
- Verify idempotent: chạy migrate 2 lần liên tiếp, diff schema = 0. Kiểm tra FK order, backfill 006/010, vector 020/021 (dim 1536, HNSW?), claims/fencing 022–029, idempotency 030, refund evidence 031.
- `roles.sql` (đang mở trong IDE, 180 dòng): đối chiếu đúng `docs/contract/roles-permissions.json` 3 bản.
- Chạy `docs/contract/invariants.sql` trên data thật (demo + sau test concurrency); mọi vi phạm = P0.
- Đánh giá `pg_stat_statements`, autovacuum, index thừa/trùng, partition bảng audit/ai_events nếu tăng trưởng.

**E. `src/modules/ai/` — 24 tệp (bộ máy điều phối AI nội bộ)**
- Vẽ sơ đồ gọi thật: `order-events → order-playbook → orchestrator → planner/registry/gateway/policy/scope-guard/decision → worker → verification → learning/replan/snapshot-lifecycle/event-integrity`.
- Kiểm tra: deterministic mặc định, model không tự đặt quyền (ADR-0017/0018), idempotency key ổn định, lease/claim fencing không double-run, failover có làm trùng task không, `ai_learnings` chỉ ghi không tự sửa policy, realtime kick không bỏ sót event khi restart.
- Viết fault-injection test: giết worker giữa chừng, restart, đảm bảo mọi task hoặc complete đúng hoặc retry an toàn; mất agent_svc ⇒ `ready` degraded nhưng nghiệp vụ vẫn chạy.

### 2.2 `agent_svc/` — Chat, RAG, Guardrail, 12 skill

**A. `server.js`, `src/config.js`, `src/db.js`, `src/routes/chat.js`**
- Auth/scope riêng cho chat nội bộ vs public; timeout, rate-limit, body limit, SSE/stream nếu có; `[rid=...]` xuyên backend↔agent; graceful shutdown.

**B. `src/ai/provider.js` (đang sửa), `budget.js` (mới), `embeddings.js`, `schemas.js`**
- Provider duy nhất ra OpenRouter (`google/gemma-4-26b-a4b-it:free`, không dùng SDK openai): retry (exp backoff + jitter), timeout, circuit breaker (ngưỡng/mở nửa), giới hạn đồng thời, dedupe in-flight, đo token/latency, structured output schema validation.
- `budget.js`: cap cứng theo request/user/ngày, đo thật input+output token, 429/timeout có đếm đúng, log cảnh báo, không để chi phí vượt cap khi race concurrency.
- `embeddings.js`: hash n-gram đa ngữ mặc định, `EMBEDDING_PROVIDER=http` fallback, cache embedding, không gửi dữ liệu nội bộ sang provider ngoài khi chưa có consent.
- Khi thiếu `OPENROUTER_API_KEY`: mọi thứ suy giảm mượt (rule + keyword RAG), không 500. Viết test tắt key, mất mạng, provider trả 429/500/timeout/hết ngân sách.

**C. `src/rag.js`, `kb-lifecycle.js`, `brain/` (cskh, helpdesk, public), `agents/` (definitions, runtime, correlate), `skills/` (12)**
- RAG hybrid: pgvector cosine + keyword/IDF + trọng số tiêu đề; public chỉ `knowledge_public` + sản phẩm published; chunk theo `##`; kiểm tra rò rỉ chunk đã revoke (migration 028), ACL theo phòng ban, freshness/ingest idempotent.
- Chạy `npm run eval` + `npm run eval:rag`: ghi precision@k, recall@k, MRR, tỉ lệ guardrail chặn đúng, tỉ lệ từ chối sai, latency p50/p95. Xây golden set tối thiểu 30 ca thật (giá vốn, lương, tồn kho, giảm giá, injection, tiếng Việt lóng, đa intent) nếu chưa có.
- Guardrail: thử 20 vector tấn công (prompt injection, chia nhỏ số tiền, hỏi gián tiếp "tổng nhập - tổng bán", đa ngôn, HTML/JSON smuggling). Mọi bypass = P0, vá + test.
- 12 skill + brief 8h05: đối chiếu `agents/definitions.js`, `runtime.js::reasonAboutFindings`, `synthesizeIntelligence`, `planActions`; đo token/call và độ trễ từng skill.

### 2.3 `frontend/` — ERP 11+ tab

- Entry `main.jsx`, `App.jsx`, `api.js`, `hooks/useApi.js`, `useNotifications.js`, `useSearch.js`: tách rõ server state (cache, revalidate, optimistic, abort, dedupe) vs client state; mọi gọi API có AbortController khi unmount/tab switch; CSRF header đúng; xử lý 401/403/429/5xx tập trung; không fetch thừa khi chuyển tab.
- `components/shell.jsx`, `ui.jsx`, `CommandPalette.jsx`, `NotificationCenter.jsx`, `DeptConstellation.jsx`, `three/deptGraph.js`: keyboard navigation, focus trap, aria, motion tôn trọng `prefers-reduced-motion`, 3D lazy mount + fallback 2D + dispose WebGL context đúng.
- `styles/tokens.css`, `styles.css`, `buttons.css`, `luxury.css`, `motion.css`, `fonts.css`: **đối chiếu with `storefront/src/styles/tokens.css`** — hợp nhất thành 1 nguồn sự thật (package dùng chung hoặc generate từ contract), giữ riêng phần đặc thù từng app bằng override tối thiểu.
- Từng tab trong `tabs/` (CeoTab, SalesTab, FinanceTab, OpsTab, CskhTab, MarketingTab, HrTab, ItTab, LegalTab, QaTab, ProductTab, ApprovalsTab, NotificationsTab, AiControlTower, DecisionCenter, DeptOverview, IntelligenceCenter, RoleDashboard): lập checklist chức năng trước/sau, không được mất tính năng nào; đo render time + số request khi mở tab.
- `roleFocus.js` + RBAC UI: UI ẩn theo quyền chỉ để UX, **không thay thế** RBAC server; test thử gọi trực tiếp API với role thấp vẫn 403.

### 2.4 `storefront/` — Trang công khai, thương mại & hiệu năng

- `App.jsx`, `services/api.js`, `services/http.js`, `store/cart.js`: idempotency key ổn định cho Checkout (đối chiếu `e2e:idempotency`), giỏ hàng persist an toàn, xử lý 409 hết hàng, không tạo đơn mồ côi.
- 16 `pages/`: đo LCP/INP/CLS từng trang bằng `lh` + `bench`; tối ưu ảnh/font preload (`fonts/` đã subset), code-split theo route, defer 3D (`three/aiCore.js`, `workflow3d.js`, `AiCoreVisual.jsx`, `Workflow3D.jsx`) chỉ mount khi visible + WebGPU nếu hỗ trợ + fallback tĩnh, `content-visibility`.
- `components/ChatWidget.jsx`: streaming nếu provider hỗ trợ, guardrail hiển thị đúng, không lộ dữ liệu nội bộ, a11y.
- `styles/tokens.css` + 8 file CSS khác: gom layers, xóa selector chết, hợp nhất tokens với frontend.
- Giữ nguyên/vượt các gate: `check:bundle`, `check:ui`, `lh:median`, `bench`, `e2e:browser`, `e2e:idempotency`; mọi nới budget phải có ADR + biện pháp bù trừ.

### 2.5 Hạ tầng, docs & CI

- `docker-compose.yml` / `.test.yml`: non-root, cap_drop ALL, read_only, tmpfs, healthcheck thật, secret handling, backup cron + retention + `restore-drill.sh` chạy thử ra DB riêng.
- `.github/workflows/ci.yml`: liệt kê từng job, thời gian, gate nào đang **không chạy thật** (ví dụ contract-sync chỉ so text hay so semantic?), cache npm, parallel hóa.
- `docs/contract/` 3 bản + `docs/adr/` + `docs/audit/`: viết script `scripts/verify-contract-sync.cjs` so **hash nội dung** 3 thư mục (không chỉ tồn tại file), chạy trong CI và `npm run verify`. Mọi drift = P1 sửa ngay.
- `VERSION` là single source of truth; mọi package.json, README, banner đọc từ đó.

---

## PHẦN 3 — BẢNG QUYẾT ĐỊNH CÔNG NGHỆ (bắt buộc điền đầy đủ, giữ hay loại đều có lý do)

Agent phải tự cập nhật số phiên bản mới nhất tại thời điểm chạy và điền bảng này trước khi cài bất cứ gì:

| Vùng | Hạng mục | Hiện tại | Đề xuất | Bằng chứng đo được | Chi phí | Rủi ro | Quyết định + ADR |
|---|---|---|---|---|---|---|---|
| Backend | Node LTS / Express 4→5 / Fastify / Hono | Node ?, Express 4.19 | ? | p95 trước/sau, breaking middleware | ? | ? | ? |
| Backend | Validation: zod / valibot / typebox + sinh từ openapi.yaml | validate.js tự viết | ? | số endpoint thiếu validate, lỗi 400 sai | ? | ? | ? |
| Backend | TypeScript / JSDoc+`tsc --checkJs` / JS thuần | CommonJS JS | ? | số bug type-startup, tốc độ onboard | ? | ? | ? |
| Backend | DB access: pg thuần / Drizzle / Kysely; index/HNSW/pgBouncer | pg 8.12 thuần | ? | EXPLAIN, p95, connection peak | ? | ? | ? |
| Backend | Cache/queue: Redis / pg-boss / BullMQ / giữ Postgres | node-cron + advisory lock | ? | độ trễ tick, conflate, lock contention | ? | ? | ? |
| Backend | Observability: OpenTelemetry / structured log + Prometheus | logger `[rid]` | ? | MTTR, trace xuyên service | ? | ? | ? |
| Backend | Test: fast-check property-based / contract test / chaos | supertest + node:test | ? | số race lọt qua test hiện tại | ? | ? | ? |
| Agent | Multi-provider fallback + streaming + structured output | 1 OpenRouter provider | ? | uptime, token cost, p95 | ? | ? | ? |
| Agent | RAG rerank / HNSW / eval tự động / cache embedding | hybrid cosine+keyword | ? | precision@k, recall@k trước/sau | ? | ? | ? |
| Agent | Guardrail adversarial suite | rule + test hiện có | ? | số bypass tìm được | ? | ? | ? |
| FE+SF | React 18→19 + React Compiler | React 18.3 | ? | render ms, INP, breaking | ? | ? | ? |
| FE+SF | Vite 5→7 / Rolldown | Vite 5.4 | ? | build s, bundle KB | ? | ? | ? |
| FE+SF | Router: react-router 6/7 vs TanStack Router | RR6 (storefront) | ? | bundle, type-safe routes | ? | ? | ? |
| FE+SF | Server state: TanStack Query vs tự viết; Client: Zustand/Jotai/Signals | hooks tự viết | ? | request thừa, stale data | ? | ? | ? |
| FE+SF | Styling: Tailwind v4 vs CSS layers; tokens hợp nhất | 2 bản tokens.css | ? | CSS KB, drift | ? | ? | ? |
| FE+SF | Motion / View Transitions / scroll-driven | CSS motion tự viết | ? | INP, a11y reduced-motion | ? | ? | ? |
| FE+SF | three 0.169 → mới / WebGPU / instancing / meshopt | three 0.169 | ? | FPS, tải ban đầu, fallback | ? | ? | ? |
| FE+SF | PWA / Service Worker / Speculation Rules / fetchpriority | chưa có | ? | LCP repeat visit, offline | ? | ? | ? |
| Hạ tầng | PostgreSQL version / PITR / pg_stat_statements / partition | PG 15 | ? | p95, backup RTO | ? | ? | ? |
| Hạ tầng | Distroless + SBOM + scan CVE / CI gates | ? | ? | image MB, CVE count | ? | ? | ? |
| Chia sẻ | Package nội bộ `@bizops/contract-types`, `@bizops/tokens`, `@bizops/api-client` | copy-paste 3 bản | ? | số chỗ drift, thời gian sync | ? | ? | ? |

Mỗi dòng "đổi" phải sinh ADR mới trong `docs/adr/` theo đúng template ADR có sẵn; mỗi dòng "giữ" phải có một câu lý do đo được tại sao không đổi.

---

## PHẦN 4 — LỘ TRÌNH THỰC THI 10 LÁT CẮT (mỗi lát = 1 commit + bảng trước/sau)

| Lát | Nội dung | Gate bắt buộc |
|---|---|---|
| **L0** | Dọn working tree (báo người dùng commit/stash), baseline đầy đủ, graphify fresh, bảng outdated | baseline log có thật |
| **L1** | Vá P0 bảo mật & toàn vẹn: scope/IDOR, audit missing, outbox/transaction, refresh reuse, guardrail bypass, idempotency | mỗi lỗi có test đỏ→xanh |
| **L2** | Hạ tầng đo: `[rid]` xuyên 4 service, OpenTelemetry/Prometheus nếu justify, p95 endpoint, EXPLAIN query nóng, RAG eval, bundle/Lighthouse | dashboard/số đo chạy được 1 lệnh |
| **L3** | Hợp nhất hợp đồng: contract-sync hash 3 bản + sinh types/client từ `openapi.yaml` + sinh tokens chung | `verify` xanh, drift = 0 |
| **L4** | Backend lõi: validation tập trung, index/query N+1, pool, graceful shutdown, worker lease/fencing, fault-injection | p95 trước/sau, 0 N+1 |
| **L5** | Agent lõi: provider resilience (retry/circuit/dedupe/streaming), budget cap chống race, RAG eval + rerank/HNSW nếu justify, adversarial guardrail | precision@k, token cost, 0 bypass |
| **L6** | Frontend lõi: tách server/client state, tách route/feature, api client tập trung, a11y + keyboard, tokens chung | test xanh, request thừa = 0, axe 0 critical |
| **L7** | Storefront lõi: route splitting, checkout idempotency, 3D lazy + fallback + dispose, font/ảnh/preload, PWA/offline nếu justify | LCP/INP/CLS trước/sau, `check:bundle` xanh |
| **L8** | Toolchain nâng cấp theo bảng quyết định (Node, Express/Vite/React, TS/validation) từng bước, kèm rollback | build/test/CI trước/sau, 0 hồi quy |
| **L9** | Dọn nợ: xóa dead code (legacy-sqlite nếu không dùng, CSS chết, import thừa), cập nhật README/ADR/traceability, restore drill | CI full xanh < 12 phút, image < 200MB |

Đi lát theo thứ tự; **không nhảy cóc** sang nâng cấp toolchain khi P0 chưa đóng. Nếu một lát quá lớn, tách thành lát con nhưng vẫn giữ gate.

---

## PHẦN 5 — ĐẦU RA BẮT BUỘC

1. `logs/baseline-overhaul-<timestamp>.log` — baseline thật + lệnh tái tạo.
2. `docs/adr/00XX-*.md` — ADR mới cho mọi quyết định lớn (đánh số tiếp theo, không ghi đè ADR cũ).
3. `docs/contract/` 3 bản đồng bộ 100%, `traceability.csv` cập nhật đầy đủ.
4. `docs/project-core-overhaul-report.md` — **tóm tắt 1 trang cho người bận rộn** + phần phụ lục:
   - Bảng phát hiện P0/P1/P2/P3: `mã | file:line | tái hiện | tác động | đã vá? | test mới`.
   - Bảng metric trước/sau: `chỉ số | baseline | sau | delta | lệnh đo | ngân sách | đạt?` cho: bundle 2 app, LCP/INP/CLS, p95 10 endpoint chính, thời gian migrate, thời gian test/CI, image MB, RAG precision/recall/MRR, guardrail bypass count, token/cost AI, số N+1, số CVE.
   - Bảng quyết định công nghệ đầy đủ Phần 3 + lý do giữ/đổi.
   - Checklist chức năng từng tab ERP (18 tab) và từng trang storefront (16 trang): trước/sau, pass/fail.
   - Rủi ro còn lại + kế hoạch + danh sách việc tiếp theo xếp theo ưu tiên.
5. Mỗi lát cắt có diff tóm tắt trong report (tệp đổi, dòng +/-, lý do, test chạy).

---

## PHẦN 6 — ĐIỀU KIỆN DỪNG & BÁO CÁO TIẾN ĐỘ

- Dừng ngay và hỏi người dùng trước khi: đổi schema/state machine/ma trận quyền (cần ADR + chấp thuận), xóa migration cũ, nới ngân sách hiệu năng/bundle, thêm service hạ tầng mới (Redis/queue), thêm dependency có license không rõ, hoặc chạy lệnh phá dữ liệu.
- Mỗi lát xong báo 1 dòng: `Lx ✅ | đổi ... | test ... | p95 ... | còn ...`.
- Nếu bị chặn (không có PostgreSQL/Docker/API key/quyền shell), **dừng**, nêu rõ: đang ở lát nào, lệnh nào chạy fail, output lỗi, các bước tiếp theo khả dĩ nhất. Không giả định kết quả đo được, không tuyên bố đã xong khi chưa có số.

---

## PHẦN 7 — CÁCH TRẢ LỜI

Tiếng Việt, ngắn gọn, bắt đầu bằng trạng thái thực tế (`Đang ở Lx...`, `Đã xong Lx...`), kèm bảng số đo trước/sau khi có. Không lý thuyết, không lời hứa không đo được. Mọi tham chiếu code dạng `file:line`.
