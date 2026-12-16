# V17.9 — AI & AGENT BOUNDARIES

---

## 1. Chuỗi context

`User → Permission → Context Builder → Retrieval → Prompt → Model → Tool → Result`

| Bước | Mã | Nhận xét |
|---|---|---|
| User | `req.user` (từ JWT + DB) | danh tính thật |
| Permission | `requirePerm` + `policy.roleHas` | RBAC |
| Context builder | `modules/ai/context.js:collect` | `scopeInfo(user)` → `denied` trả rỗng fail-closed; `enforceDept` cho `depts` caller chỉ định |
| Retrieval | `context.entityContext`, `agent_svc/src/rag.js` | entity qua `assertBusinessScope`; RAG tách `public` vs `internal` |
| Prompt | `modules/ai/reasoning.js` | tách riêng khỏi tầng dữ liệu |
| Model | LLM qua `provider` | không có DB access |
| Tool | `gateway.execute` | policy + registry + idempotency |
| Result | `verification.js` | đọc lại DB, không tin output |

## 2. Tool execution boundary

| Tool | Owner | Input schema | Authorization | Scope | Side effect | Idempotency | Approval | Audit |
|---|---|---|---|---|---|---|---|---|
| `overview.read`, `agent.status`, `task.list` | — | có | `ai.tasks.read` | scope-guard | không | n/a | không | `ai_actions` |
| `task.create/assign/progress` | — | có | RBAC + autonomy | task scope | có | key ổn định | theo autonomy | có |
| `notification.send`, `reminder.send` | — | có | `approvals.request` / `debts.write` | dept | có | có | Level 2 | có |
| `po.create` | supply | có | `po.write` | supply | có | có | Level 2 + hạn mức | có |
| `qa.record`, `it.incident_update` | qa / it | có | `qa.write` / `it.write` | dept owner | có | có | Level 2 | có |
| `sop.create/update` | — | có | `sop.write` | theo `args.dept_code` | có | có | Level 2 | có |
| `finance.record_payment`, `finance.create_payable`, `approval.decide`, `iam.*`, `data.delete` | — | có | RBAC | — | có | có | **Level 3: luôn cần người** | có |

**AI không tự quyết định quyền từ prompt:** `gateway.execute` nhận `agentKey` từ hệ thống gọi (route/orchestrator), không đọc từ body (`ai.js:300-313` dùng `resolveExecutorAgent`). `actor` lấy từ `req.user`. `policy.decide` đọc `roles-permissions.json`, không đọc prompt.

**Backend kiểm quyền trước side effect:** có, hai lớp (RBAC route + policy trong gateway).

## 3. Reasoning vs execution

| Mức | Cơ chế | Bằng chứng |
|---|---|---|
| AI đề xuất | `ai_findings`, `ai_plans`, `ai_decisions` | không ghi nghiệp vụ |
| AI tạo bản nháp | plan + diagnosis | không ghi nghiệp vụ |
| AI tạo yêu cầu | `approval.request` tool (Level 2) | tạo `approvals` pending, không quyết |
| AI thực thi | `gateway.execute` Level ≤ 2 trong hạn mức | `ai_actions` |
| AI thực thi sau phê duyệt | `HUMAN_ONLY` + `NEVER_AUTONOMOUS` | `policy.js:28-36`, `gateway.js:48` |

**Không tìm thấy đường nào biến một câu trả lời ngôn ngữ thành giao dịch thật mà bỏ qua authorization/approval:** mọi tool đều qua `policy.decide`, và `finance.*`/`approval.decide` bị chặn cứng ở Level 3.

**Điểm cần lưu ý (không phải finding hiện tại):** `policy.decide` nhận `selfRequested` từ caller; cả hai caller (`ai.js:312`, `worker.js:214`) **không truyền** `selfRequested`, nên luôn là `false`. Nghĩa là lớp phòng vệ SoD cho AI (§3 trong policy) hiện không bao giờ kích hoạt ở đường thật. Đây là "guard không hoạt động" chứ chưa phải lỗ hổng (Level 3 vẫn chặn `approval.decide`), nhưng nên được nối dây hoặc ghi rõ là phòng vệ chiều sâu.

## 4. Memory & context leakage

| Kiểm tra | Kết quả |
|---|---|
| Conversation isolation | Mỗi request stateless, không có memory dài hạn dùng chung |
| User isolation | `context.collect` theo `user`; snapshot key `user:<id>` |
| Tenant isolation | Single-tenant; cách ly là phòng ban |
| Cross-session leakage | `ai_context_snapshots` không đọc lại → không rò rỉ qua cache |
| Stale context | fingerprint dựa trên dữ liệu nguồn, không theo thời gian |
| Revoked permissions | Context tính lại mỗi request từ `req.user` mới; token cũ bị `auth_version` chặn |
| Deleted documents | **kb_chunks không thấy cơ chế xoá khi nguồn bị xoá** → nội dung cũ vẫn có thể retrieve (xem `V17_9_DATA_CONSISTENCY` §4) |
| Cached retrieval | không cache RAG (`chunkCache` chỉ cache file knowledge tĩnh trong tiến trình agent) |

### Đánh giá RAG public của agent
`agent_svc/src/rag.js`: bất biến "scope='public' CHỈ truy xuất chunk public" được giữ ở cả đường vector (`WHERE scope=?`) và đường keyword (`ragPublic`). Đã đọc mã, đúng.

## 5. Findings

| ID | Mức | Nội dung |
|---|---|---|
| AI-01 | LOW | `selfRequested` không được caller truyền → nhánh SoD của policy không bao giờ chạy. Đề xuất: truyền `selfRequested` khi actor là người tạo approval, hoặc xoá nhánh chết. |
| AI-02 | MEDIUM | `kb_chunks` không có luồng xoá/thu hồi theo tài liệu nguồn → nội dung đã thu hồi vẫn có thể được retrieve. Đề xuất: job ingest phải xoá chunk khi nguồn biến mất + test. |
| AI-03 | LOW | Không có `event_version` cho payload AI (xem `V17_9_EVENT_INTEGRITY`). |

Không phát hiện: AI tự mở rộng quyền, agent bypass approval, service key thay thế user auth trong phạm vi đã đọc.

## 6. Trạng thái kiểm chứng
- Context builder scope: ĐÃ XÁC MINH (đọc mã).
- Tool matrix: ĐÃ XÁC MINH (đọc mã `policy.js`, `gateway.js`).
- AI-01: ĐÃ XÁC MINH bằng grep (chỉ 2 caller, không truyền `selfRequested`).
- AI-02: ĐÁNH GIÁ từ đọc mã — CHƯA có test tái hiện.
- Prompt injection: guardrail bằng code (`cskh.js:297`) + LLM không có quyền tool bên agent; CHƯA thử payload injection thật trong phiên này.
