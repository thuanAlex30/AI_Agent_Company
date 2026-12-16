# V17.9 — ARCHITECTURAL RISKS & DEPENDENCY ANALYSIS

Công cụ: `graphify` (graph.json: 3042 nodes, 8171 edges, 138 communities) + đọc mã.

---

## 1. Phụ thuộc vòng (circular dependencies)

Không phát hiện vòng require cứng ở cấp module khởi động: các chỗ có khả năng vòng đều dùng `require` lười bên trong hàm (ví dụ `scope.js` → `auth.js` trong `requireScoped`, `tasks.js` → `verification.js` trong export, `gateway.js` → `tasks.js` lúc runtime). Đây là chủ ý (comment "lazy require để tránh vòng require lúc khởi động") và là cách xử lý đúng, nhưng nó che giấu vòng phụ thuộc thật sự:

- `gateway.js` ⇄ `tasks.js` (gateway gọi tasks.assign/addEvidence; tasks export buildVerification → verification)
- `scope.js` ⇄ `auth.js` (scope gọi requirePerm; auth không import scope ở top)
- `orchestrator.js` ⇄ `gateway.js` (orchestrator đọc TOOL_OWNER_DEPT)

**Đánh giá:** không phải lỗi, nhưng làm đường phụ thuộc khó phân tích tĩnh. Không refactor diện rộng chỉ để làm đẹp (theo chỉ dẫn).

## 2. God modules (theo số dòng thật)

| File | Dòng | Vai trò | Đánh giá |
|---|---|---|---|
| `backend/src/common/auth.js` | 742 | auth + RBAC + password + session + admin | **Lớn nhất**. Có thể tách `session.js`, `admin-iam.js`; rủi ro cao khi sửa, được test tốt (`auth*.test.js`, `iam*.test.js`). |
| `backend/src/modules/ai/orchestrator.js` | 721 | event loop + plan + delegate + reconcile + replan | Lớn nhưng cohesive theo vòng đời plan. |
| `backend/src/routes/ai.js` | 644 | 38 route | Route mỏng, logic ở module. |
| `backend/src/modules/ai/business-graph.js` | 557 | KG |
| `backend/src/modules/sales/service.js` | 583 | order/fulfillment/payment/stock | Nhiều máy trạng thái trong 1 file → nơi dễ lệch nhất. |
| `agent_svc/src/brain/cskh.js` | 450 | rule engine + RAG + guardrail | |
| `frontend/src/components/ui.jsx` | 625 | UI kit | |

Không có module nào "làm mọi thứ" tới mức không kiểm soát được; `auth.js` là ứng viên tách hợp lý nhất.

## 3. Global mutable state

| Vị trí | Trạng thái | Rủi ro |
|---|---|---|
| `db/database.js` | `pool`, `txStore` (AsyncLocalStorage) | THẤP — thiết kế đúng cho request isolation |
| `auth.js` | `rolesCache`, `_authCache` (TTL ≤30s) | THẤP–TB: cache quyền tối đa 30s sau bump (đã `authCacheInvalidate` chủ động) |
| `notify-hub.js` | `rooms` Map, `seq` | THẤP: chỉ trong 1 process; **nếu chạy nhiều instance backend thì SSE chỉ tới user ở cùng instance** |
| `agent_svc/src/rag.js` | `warned`, `chunkCache` | THẤP |
| `scope.js` | `rolesCache`, `SCOPE_DEPT_SUBTREE` | THẤP (bất biến sau load) |

**Ghi chú đa instance:** `withLeader` bảo vệ cron, nhưng `notify-hub` là in-memory. Với nhiều instance, thông báo SSE có thể không tới đúng tab. Hiện tại `notification_outbox` đảm bảo dữ liệu không mất (client đọc lại qua REST), nên là hạn chế về UX chứ không mất dữ liệu.

## 4. Coupling, trùng lặp, code chết

| Hạng mục | Kết quả |
|---|---|
| Tight coupling | `resource_dept` polymorphic không FK → mọi bảng nghiệp vụ phụ thuộc ngầm vào `setBusinessScope`. Nếu quên gọi → 403 hoặc dữ liệu không truy cập được (F-04). |
| Duplicate services | `TICKET_FLOW` trùng ở backend + agent_svc (F-09). Không thấy domain service trùng lặp khác. |
| Dead routes | Không xác định được trong phạm vi này (cần phân tích truy cập log) |
| Dead permissions | Không xác định (matrix có `*` cho owner nên khó suy) |
| Dead code | `req.userDev` (F-07) — gán mà không dùng; nhánh `selfRequested` (AI-01) — không caller nào truyền |
| Config drift | Contract 3 bản sao ĐỒNG NHẤT (hash kiểm tra); `SCOPE_DEPT_SUBTREE` đọc contract với fallback hardcode trong JS → nếu contract thiếu khoá, hệ thống chạy theo fallback mà không ai biết (verify có cảnh báo nhưng runtime không) |
| Multiple sources of truth | Ticket flow (2 nơi); trạng thái đơn (2 trục + `status` dẫn xuất) |

## 5. Rủi ro migration

- `db/migrate.js` chạy tuần tự; backfill scope ở `006` và `010` là dữ liệu phụ thuộc thời điểm → chạy lại trên dữ liệu mới có thể không phủ hết (khớp với F-04).
- `resource_dept` có `INSERT ... ON CONFLICT` nên backfill idempotent.

## 6. Thứ tự ưu tiên đề xuất (theo quan hệ phụ thuộc)

1. **F-03 (SoD)** — độc lập, sửa trong `approvals.decideApproval` (kiểm theo `ref_type, ref_id`). Thêm test 2 requester.
2. **F-01 (fencing)** — sửa trong `worker.js` (thêm `AND claimed_by=?` cho mọi UPDATE của worker). Phải làm trước khi bật nhiều worker.
3. **F-02 (task treo)** — sửa ở `order-playbook.ensureTask` (gán assignee hoặc mở `ai_fallback` ngay khi không có người). Phụ thuộc F-01 để không double-run.
4. **F-05 (backlog cảnh báo)** + **F-06 (gia hạn lease)**.
5. **F-04 (backfill scope)** + **F-08 (retention snapshot)** + **AI-02 (xoá kb_chunks)**.
6. **F-07/F-09/AI-01** (dọn dẹp).

Mỗi mục cần: test tái hiện → sửa → regression (`node --test backend/tests`) → QA độc lập.

## 7. Trạng thái kiểm chứng
- God module: ĐÃ ĐO bằng số dòng thật.
- Contract drift: ĐÃ XÁC MINH bằng SHA256.
- Circular dependency: ĐÁNH GIÁ từ graphify + đọc mã (không có công cụ phát hiện vòng tự động trong phiên này).
- Thứ tự ưu tiên: ĐỀ XUẤT (chưa thực hiện).
