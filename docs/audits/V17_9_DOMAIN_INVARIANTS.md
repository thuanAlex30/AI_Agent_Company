# V17.9 — DOMAIN MODEL & BUSINESS INVARIANTS

---

## 1. Domain map (thực tế trong repo)

Nguồn: `backend/src/modules/*`, `backend/src/db/migrations/*.sql`, `docs/contract/state-machines.md`.

```
Organization/Company  (departments, employees, users, roles)
   │
   ├─ IAM      users, refresh_tokens, login_throttles, resource_dept
   ├─ HR       employees, recruitments, trainings, budgets, sop_tasks
   ├─ Sales    customers, leads, quotes, contracts, orders, order_items
   ├─ Supply   suppliers, purchase_orders, shipments, stock_moves, products
   ├─ Finance  debts, payments, expenses, transactions
   ├─ Helpdesk tickets, service_requests, ratings
   ├─ Marketing campaigns
   ├─ QA/IT/Legal/Product  qa_checks, it_incidents, risks, product_features
   ├─ Governance approvals  (ref_type: contract|purchase_order|expense|leave|discount|order)
   └─ AI       ai_events, ai_plans, ai_tasks, ai_task_events, ai_actions,
               ai_fallback, ai_agents, ai_learnings, ai_decisions, ai_findings,
               ai_context_snapshots, kb_chunks
```

**Aggregate chính:** `orders` (gốc: order + order_items + shipments + debts), `approvals` (gốc: 1 dòng quyết định gắn chứng từ), `ai_tasks` (gốc: task + task_events + actions + evidence).
**Value object/khái niệm dùng chung:** `dept_code`, `role`, `approval_level`, `idempotency_key`, `resource_dept(table_name, record_id, dept_code)`.

**Cross-domain dependency có thật:**
- `approvals` → `orders`/`contracts`/`expenses`/`purchase_orders` (qua `ref_type` + `ref_id`, không có FK).
- `resource_dept` → mọi bảng nghiệp vụ (polymorphic, không FK).
- `ai_tasks` → `orders` qua `instructions` JSON (không FK).

## 2. Invariant register

| ID | Invariant | Định nghĩa tại | Thực thi tại | Đường bypass | Test hiện có | Rủi ro nếu phá |
|---|---|---|---|---|---|---|
| INV-1 | Requester không tự duyệt chứng từ của mình | `approvals.js:225` | `decideApproval` theo **từng dòng approval** | **CÓ — F-03**: tạo 2 dòng cho cùng chứng từ rồi duyệt dòng của người kia | có (`approval.test.js`) nhưng không phủ kịch bản 2 dòng | HIGH — gian lận tài chính |
| INV-2 | Audit ghi trong cùng transaction với dữ liệu | quy ước INV-2 | `writeAudit(c, ...)` trong `db.tx` | không thấy | nhiều test | MEDIUM |
| INV-3 | Không trừ kho/không tạo công nợ trước khi đơn được duyệt | `sales/service.js:234-237` | `fulfillment='pending_approval'` chặn `releaseOrder` | không thấy | `a2-order-flow` | HIGH |
| INV-4 | Thanh toán không ghi nhận hai lần khi retry | `payments.idempotency_key UNIQUE` | `insertIdempotent` + `lockDebt` FOR UPDATE | không thấy | `payments.test.js` | HIGH |
| INV-5 | Không trả `completed` khi chưa xác minh từ backend | `tasks.js:129-135` | `verification.source==='backend' && verified===true` | có kiểm soát | `ai-hardening` | HIGH |
| INV-6 | Cấp duyệt luôn tính từ `approval-matrix.json`, không tin client | `approvals.js:122-151` | `levelForAmount` | không thấy | `approval.test.js` | MEDIUM |
| INV-7 | Nhân viên không đọc dữ liệu ngoài phòng ban | `scope.js` | `requireScoped`, `scopedList`, `assertBusinessScope` | **một phần — F-04** khi thiếu `resource_dept` thì 403 (fail-closed), không rò rỉ | `scope-v2`, `rbac-negative` | HIGH |
| INV-8 | Transition phải thuộc `*_FLOW` | `state-machines.md` | `assertTransition` cho task/ticket/order/shipment | không thấy | nhiều | MEDIUM |
| INV-9 | Chỉ xem phiên của chính mình | `auth.js:463-484` | `WHERE user_id=?` | không thấy | `auth.test.js` | MEDIUM |
| INV-10 | Task treo phải có người xử lý hoặc fallback | `orchestrator.js:170` (comment) | không có | **CÓ — F-02** | không có | HIGH |

### F-03 chi tiết (INV-1)

Bằng chứng tái hiện (hai user `ceo`):
```
2 dong approval cho CUNG 1 hop dong: 76 77
A duyet dong cua A: bi chan dung -> FORBIDDEN
>>> A duyet dong cua B (A VAN LA NGUOI DE XUAT cua chung tu): DUOC PHEP
trang thai cuoi: [{"id":76,"requester":7,"status":"pending"},{"id":77,"requester":8,"status":"approved","decided_by":7}]
```
`requestApproval` cố tình **không** dedupe giữa các requester khác nhau (`approvals.js:152-164`, để bảo toàn INV-1), nhưng `decideApproval` chỉ so `ap.requester` với `decider` trên dòng đang duyệt. Hai người cùng đề xuất → mỗi người duyệt dòng của người kia.

Đề xuất: kiểm SoD theo chứng từ (`ref_type, ref_id`) — cấm decider trùng bất kỳ requester nào của chứng từ đó; và/hoặc ràng buộc UNIQUE `(ref_type, ref_id, level)` ở trạng thái pending.

### F-02 chi tiết (INV-10)

```
select source, created_by_agent, count(*) from ai_tasks where status='queued' and assignee_agent is null → plan|orchestrator|154
select dept_code, count(*) → sales 72, finance 47, cskh 31, ops 4
co_fallback cho 154 task = 0
```
`order-playbook.ensureTask` tạo task không có `assignee_agent`/`assignee_user`, `assignToHuman` có thể trả về task gốc nếu không tìm được người (`order-playbook.js:296`), và `worker.runOnce` chỉ chọn task `assignee_agent IS NOT NULL` (`worker.js:315`) → các task này **không bao giờ được thực thi** và không có `ai_fallback` nào để người biết. Comment ở `orchestrator.js:170` ("Không bao giờ tạo task queued không có người/agent phụ trách") không đúng với đường playbook.

## 3. Domain consistency / trùng lặp logic

| Khái niệm | Định nghĩa 1 | Định nghĩa 2 | Đánh giá |
|---|---|---|---|
| `TICKET_FLOW` | `backend/src/modules/helpdesk/service.js:39` | `agent_svc/src/brain/helpdesk.js:58` | **Trùng y hệt (F-09)**. Backend là nguồn có thẩm quyền (có audit + scope); agent_svc chỉ đọc/ghi ticket qua `agent_ro`. Nên để agent_svc import contract thay vì copy. |
| Phạm vi phòng ban | `common/scope.js` (dept_subtree từ contract) | `modules/ai/scope-guard.js` (dùng lại `resolveScope`) | Tốt — 1 nguồn |
| RBAC | `roles-permissions.json` | `policy.roleHas` đọc cùng file | Tốt |
| Cấp duyệt | `approval-matrix.json` | `approvals.levelForAmount` | Tốt |
| Trạng thái đơn | `sales/service.js` (2 trục) | `lookup.js buildTimeline` suy lại từ 2 trục | Chấp nhận được nhưng là nơi dễ lệch; `buildTimeline` đã ghi chú bug cũ đã sửa |

Không tìm thấy định nghĩa role khác nhau giữa backend và frontend (frontend không có bảng role riêng; grep không thấy).

## 4. Trạng thái kiểm chứng

- Domain map: ĐÃ XÁC MINH (đọc migrations + modules).
- INV-1 bypass: ĐÃ TÁI HIỆN.
- INV-10 vi phạm: ĐÃ XÁC MINH bằng DB.
- Viết test chứng minh invariant mới: CHƯA (đề xuất ở §2).
