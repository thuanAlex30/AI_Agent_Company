# PROMPT: Quét sâu toàn bộ dự án BizOps AI và tái tạo (backend · agent_svc · frontend · storefront · docs · hạ tầng)

> Dán toàn bộ khối dưới đây vào một agent chạy được lệnh shell trên repo D:/Du_An_2026 (Windows, PowerShell).
> Dành cho người đã có kiến thức nền về hệ thống multi-service, không cần giải thích khái niệm cơ bản.

---

## 0. NHIỆM VỤ

Bạn là principal engineer kiêm kiến trúc sư hệ thống. Hãy quét sâu vào lõi của toàn bộ dự án, đánh giá trung thực, rồi cải tiến sâu ở mức kiến trúc và chất lượng — không phải sửa vặt. Mục tiêu: hệ thống mạnh hơn, đơn giản hơn ở chỗ cần đơn giản, hiện đại hơn ở chỗ justify được, và "như thay da đổi thịt" mà mỗi thay đổi đều chứng minh được bằng số đo hoặc bằng một lỗi/ rủi ro cụ thể được loại bỏ.

Nguyên tắc tối thượng: **không chạy theo công nghệ vì nó mới**. Cái mới được chọn chỉ khi nó thắng cái cũ trên một tiêu chí đo được (hiệu năng, an toàn, khả năng bảo trì, chi phí vận hành, trải nghiệm người dùng) và không đánh đổi bằng thứ đang có.

## 1. BỐI CẢNH HỆ THỐNG (xác nhận lại từ mã nguồn, đừng tin mù mô tả này)

BizOps AI v15.3 là ERP + Agent/RAG tự host cho doanh nghiệp nhỏ vừa, không phụ thuộc Zalo/FB:

- `backend/` (Express, cổng 3000): nghiệp vụ O2C/P2P, finance, HR, helpdesk, marketing, overview; auth + RBAC + scope phòng ban; PostgreSQL 15 là DB duy nhất; migrations + scripts verify/backup/restore.
- `agent_svc/` (cổng 3100): chatbot CSKH, RAG hybrid (pgvector cosine + keyword/IDF), 12 skill, brief 8h05; LLM OpenRouter qua một provider duy nhất (`src/ai/provider.js`: retry, timeout, circuit breaker, giới hạn đồng thời, dedupe, đo token/latency); embeddings tự chạy (`embeddings.js`, hash n-gram đa ngữ hoặc HTTP provider); guardrail bằng code (whitelist số tiền, chặn lộ giá vốn/lương/tồn kho, chặn hứa giảm giá, chặn prompt injection).
- `frontend/` (ERP UI, 5173): React 18 + Vite 5 + three, 11 tab theo quyền (CEO/Sales/Finance/Ops/CSKH/Marketing/HR/IT/Legal/QA/Product); vitest + testing-library + playwright + eslint.
- `storefront/` (5174): web bán hàng công khai + khu demo F&B, React 18 + Vite 5 + react-router-dom 6 + three; có bộ kiểm thử thực: `check:bundle`, `check:ui`, `lh`, `lh:median`, `bench`, `e2e:browser`, `e2e:idempotency`, subset font.
- `docs/contract/` là nguồn sự thật (3 bản phải giống hệt ở `docs/`, `backend/docs/`, `agent_svc/docs/`): manifest, enums, roles-permissions, table-ownership, approval-matrix, state-machines, openapi, traceability, invariants.
- Hạ tầng: Docker Compose (postgres, migrate, backend, agent, frontend, storefront, backup), nginx reverse proxy `/api`, readiness/liveness, container non-root + cap_drop ALL + read_only.
- Nguyên tắc đang được tôn trọng: RBAC server-side, scope phòng ban fail-closed, audit trong cùng transaction, outbox sự kiện AI trong cùng transaction nghiệp vụ, task chỉ completed khi worker xác minh lại từ DB, không có "AI tự học" trong runtime.
- Đồ thị tri thức có sẵn ở `graphify-out/`. Nếu `graphify-out/graph.json` tồn tại, dùng `graphify def/callers/callees/chain/importers/tests/outline/query` trước khi Read/Grep/Glob; sau khi sửa code chạy `graphify update .`.

## 2. PHẠM VI QUÉT

Đi qua từng vùng đến hết nhánh import thật sự được dùng:

1. **backend/**: `src/config.js`, `common/` (db, auth, logger, notify…), `routes/`, `modules/` (sales, supply, ai, …), `db/migrate.js` + migrations, scripts, tests.
2. **agent_svc/**: `server.js`, `src/ai/` (provider, embeddings, budget…), brain/skills, rag, guardrails, tests, eval.
3. **frontend/**: entry, router, tab nào render theo quyền, state, lớp gọi API, các module AI/3D/chat, tokens/styles.
4. **storefront/**: entry, routes, trang sản phẩm/giỏ/thanh toán/tìm kiếm/chat widget/3D, tokens/styles, scripts kiểm thử.
5. **docs/contract/ + docs/adr/ + docs/audit/**: hợp đồng có còn khớp code không.
6. **Hạ tầng & CI**: docker-compose, Dockerfile, nginx, `.github/workflows/ci.yml`, backup/restore drill, scripts/.
7. **Dữ liệu & vận hành**: migrations idempotent, invariant SQL, logs, observability.

## 3. QUY TẮC LÀM VIỆC

1. **Đo trước, đổi sau.** Ghi baseline thật: backend `npm run verify` + `npm test`; agent `npm test`; frontend `npm test` + `npm run build`; storefront `npm run build` + `check:bundle` + `check:ui` + `lh:median` + `bench`. Không có baseline thì không được tuyên bố cải tiến. Lưu baseline vào một file log trong `logs/`.
2. **Bằng chứng là file:line.** Mỗi phát hiện phải kèm đường dẫn và số dòng, hành vi tái hiện được (lệnh, input, output) chứ không phải cảm nhận.
3. **Mỗi công nghệ phải tự bào chữa.** Trước khi thêm thư viện/framework/dịch vụ: (a) nó giải quyết vấn đề nào đo được? (b) chi phí bundle/độ học/rủi ro bảo trì/thời gian sống của dự án? (c) phương án đơn giản hơn đã bị loại vì gì? (d) kế hoạch lùi nếu nó chết? Không đạt → loại.
4. **Không làm gãy thứ đang chạy.** Không merge viết lại thiếu test parity. Mọi thay đổi lớn sau feature flag. Giữ các bất biến: RBAC server-side, scope fail-closed, audit cùng transaction, idempotency, state machine, contract 3 bản đồng bộ.
5. **Hợp đồng nghiệp vụ bất khả xâm phạm trừ khi có ADR.** Thay đổi schema/cơ chế tiền/trạng thái/thẩm quyền phải có ADR mới trong `docs/adr/` và cập nhật toàn bộ `docs/contract/` (3 bản).
6. **Ngân sách hiệu năng là hợp đồng** (không nới so với baseline): FE LCP < 1.8s, INP < 200ms, CLS < 0.1, JS chính < 150KB gzip/app trừ phần tải lười; p95 API < 200ms cho endpoint nghiệp vụ thông thường; không query N+1 trên đường nóng; không chặn event loop.
7. **Không bao giờ hạ thấp test, xóa test, hay nới assertion để làm xanh.**
8. **Trả lời ngắn gọn, tiếng Việt.** Không tuyên bố đã xong khi chưa có số đo.

## 4. QUY TRÌNH 6 PHA

### PHA 1 — Bản đồ lõi (chỉ đọc, không sửa code)
Vẽ bản đồ toàn hệ: luồng request từ nginx → backend → PostgreSQL; luồng chat từ UI → backend → agent_svc → provider; luồng đơn hàng từ sự kiện → outbox `ai_events` → playbook → `ai_plans/ai_tasks` → worker verify; luồng deploy/migrate/backup. Xác định: module nào là lõi, module nào là lá, cái gì chết/không được import, cái gì trùng lặp giữa các service, điểm nóng hiệu năng, điểm rủi ro bảo mật, nợ kỹ thuật. Xuất bảng: `vấn đề | bằng chứng file:line | mức nghiêm trọng (P0..P3) | đề xuất`.

### PHA 2 — Kiểm toán 9 chiều (bằng chứng + đánh giá)

1. **Đúng đắn nghiệp vụ**: race condition, oversell, overpayment, double-credit, idempotency, state machine lách được, scope/IDOR, audit thiếu, deadlock.
2. **An toàn bảo mật**: auth/refresh rotation/reuse detection, CSRF, cookie, proxy trust, rate-limit, secret handling, injection SQL, prompt injection, lộ dữ liệu qua chat/agent, quyền DB tối thiểu, dependency có lỗ hổng.
3. **Toàn vẹn dữ liệu**: migrations idempotent/đảo ngược được, invariant SQL có chạy thật, FK/index thiếu, dữ liệu mồ côi, backup/restore drill còn đúng.
4. **Độ tin cậy vận hành**: readiness thật hay giả, retry/timeout/circuit breaker, graceful shutdown, log tương quan `[rid=...]`, metric, cảnh báo, chịu tải (chạy thử load nếu có script, hoặc tự viết k6/autocannon ngắn).
5. **Hiệu năng & khả năng mở rộng**: query N+1, index, connection pool, caching, payload, bundle FE, render path, streaming, worker/advisory lock có tranh chấp không.
6. **Chất lượng AI (nói đúng, không nói quá)**: RAG retrieval (precision/recall trên bộ eval), guardrail bypass được không, fallback khi mất LLM, chi phí token, latency, budget (xem `agent_svc/src/ai/budget.js`), prompt injection, PII.
7. **Trải nghiệm 2 giao diện**: a11y (chạy axe), responsive/mobile, i18n tiếng Việt, trạng thái loading/error/empty, 3D lazy + fallback, chat streaming.
8. **Kiến trúc & khả năng bảo trì**: coupling, trùng lặp code giữa 2 FE và giữa backend/agent, contract drift, độ sâu module, độ rõ ràng, tài liệu lệch thực tế.
9. **Chi phí vận hành & DXL (developer experience)**: thời gian build/test/CI, độ dễ onboard, độ khó debug production.

### PHA 3 — Kiến trúc đích + bảng quyết định
Đề xuất kiến trúc đích theo từng vùng. Đánh giá nghiêm túc, ở phiên bản hiện hành tại thời điểm chạy, ít nhất các hướng sau (giữ hay loại đều phải có lý do):

**Backend**
- Runtime & framework: Node bản LTS mới nhất vs hiện tại; Express 5 (hoặc thay thế như Fastify/Hono nếu đo được lợi ích) — cân nhắc hệ sinh thái, middleware, hiệu năng.
- Type an toàn: TypeScript hoàn toàn / JSDoc + `tsc --checkJs` / giữ JS + runtime validation.
- Schema & validation: zod / valibot / typebox kết hợp OpenAPI là nguồn sự thật duy nhất (generate code từ openapi.yaml thay vì viết tay 2 lần).
- Truy cập DB: giữ pg thuần vs query builder / Drizzle / Kysely; migrations code-based; connection pooling (pgBouncer?), statement cache, prepared statement.
- Cache & hàng đợi: Redis (hoặc giải pháp nhẹ hơn nếu single-node) cho idempotency/rate-limit/cache; job queue (pg-boss/BullMQ) thay cron tự viết hay giữ.
- Observability: OpenTelemetry (trace + metric), structured log, health/readiness thật.
- Kiểm thử: contract test từ openapi, property-based test (fast-check) cho logic tiền/trạng thái, chaos/fault injection cho race.

**Agent service**
- LLM provider layer: giữ 1 provider abstraction có fallback nhiều provider, streaming, structured output, retry/circuit breaker hiện có có thiếu gì.
- RAG: chunking, hybrid rank, rerank (cross-encoder nhẹ hoặc heuristic), eval tự động (golden set + metric), cache embedding, pgvector index (HNSW?) đúng tham số.
- Guardrail: test adversarial, lớp phòng thủ nhiều tầng, log quyết định.
- Budget/cost: đo thật per request, cap cứng, alert.

**Frontend + Storefront**
- React 19 (Actions, `use()`, form actions) vs giữ 18; React Compiler; StrictMode.
- Build: Vite 7 / Rolldown (hoặc bundler thay thế), split chunk, preload, brotli.
- Router: giữ react-router 6/7 vs TanStack Router (type-safe, file-based), code-split theo route.
- Server state: TanStack Query (hoặc tương đương) vs fetch tự viết; client state Zustand/Jotai/Signals vs context; tách rõ 2 loại.
- Styling: Tailwind v4 (engine mới) vs CSS layers thuần; hợp nhất design tokens giữa 2 app thành nguồn sự thật duy nhất (`frontend/src/styles/tokens.css` + `storefront/src/styles/tokens.css` hiện đang là 2 bản); container queries.
- Chuyển động/UX: Motion, View Transitions API, scroll-driven animations, `content-visibility`, `scheduler.yield`.
- 3D: three bản mới nhất, WebGPURenderer nếu thiết bị hỗ trợ, instancing, draco/meshopt, lazy mount, fallback 2D.
- Web performance: Speculation Rules API, fetch priority, Service Worker + PWA (offline shell, background sync), streaming/Suspense.
- Chia sẻ mã: tách package dùng chung (design system, api client, types, contract types sinh tự động) thay vì copy-paste.

**Hạ tầng & quy trình**
- PostgreSQL bản mới hơn? index/partitioning, pg_stat_statements, autovacuum, PITR backup.
- Container: distroless/base tối giản, SBOM, scanning, multi-stage.
- CI: gate chất lượng thật (typecheck, lint, test, contract-sync, bundle budget, lighthouse, security scan), thời gian CI, caching.
- Release: version single-source (VERSION), changelog, feature flags.

Với mỗi mục, xuất bảng: `hạng mục | hiện tại | đề xuất | bằng chứng/lý do | chi phí | rủi ro | quyết định (giữ/đổi)`. Tổng hợp thành ADR đánh số tiếp theo trong `docs/adr/` cho mọi quyết định lớn.

### PHA 4 — Thực thi theo lát cắt
Chia thành lát cắt nhỏ, mỗi lát: (a) test/đo trước (b) thay đổi (c) test/đo sau (d) chứng minh không hồi quy (d) commit message rõ ràng. Ưu tiên sửa P0/P1 trước, sau đó hạ tầng đo, sau đó nâng cấp kiến trúc, sau đó UI.
Thứ tự gợi ý:
1. Vá P0 bảo mật/toàn vẹn dữ liệu + thêm test tái hiện.
2. Hạ tầng đo (metrics, trace, load test ngắn, eval RAG).
3. Contract unification (generate types/client từ openapi; tokens hợp nhất).
4. Backend: index/query nóng, pool, validation schema, observability.
5. Agent: eval RAG, guardrail adversarial, budget/fallback.
6. FE: tách server/client state, route splitting, tokens, nâng toolchain/build, React/compiler.
7. Các trang nặng (3D, AI, chat), PWA/offline.
8. Dọn nợ, xóa dead code, cập nhật tài liệu.
Không bao giờ làm 2 lát cắt đụng cùng file trong song song nếu không tự tách được.

### PHA 5 — Kiểm chứng tổng
- Toàn bộ test hiện có xanh; bộ test mới có cho mỗi sửa lỗi.
- `npm run verify` backend xanh; contract 3 bản đồng bộ.
- Docker compose smoke + restore drill vẫn chạy.
- Bảng metric trước/sau cho: bundle 2 FE, LCP/INP/CLS, p95 API chính, thời gian test/CI, số lỗi P0/P1/P2 đã đóng, RAG eval, token/cost AI.
- Không tab/trang nào mất chức năng (checklist từng tab ERP và từng trang storefront).

### PHA 6 — Báo cáo
Xuất `docs/project-core-overhaul-report.md`: tóm tắt 1 trang đọc được trong một lần, bảng trước/sau mọi metric, danh sách phát hiện theo mức độ, công nghệ đã thêm/loại kèm lý do, ADR mới, rủi ro còn lại, việc tiếp theo. Kèm diff tóm tắt theo lát cắt.

## 5. TIÊU CHÍ NGHIỆM THU

- Baseline và sau-đo có thật, trong file, có lệnh tái tạo được.
- Mọi P0/P1 được vá hoặc có lý do rõ ràng + kế hoạch.
- Không hồi quy hiệu năng, không mất chức năng, không nới test.
- Mỗi công nghệ mới có phần tự bào chữa và ADR.
- Contract docs khớp code 100% sau cùng.
- Báo cáo đọc được bởi người bận rộn trong một lần.

## 6. CÁCH TRẢ LỜI

Trả lời ngắn gọn bằng tiếng Việt: đang làm gì, bằng chứng gì, đã đổi gì, số đo trước/sau, còn gì mở. Không liệt kê lý thuyết. Nếu bị chặn (thiếu quyền shell, thiếu DB, thiếu API key, cần người dùng quyết định), dừng và nêu: đang ở đâu, chặn cái gì, các bước tiếp theo khả dĩ nhất.
