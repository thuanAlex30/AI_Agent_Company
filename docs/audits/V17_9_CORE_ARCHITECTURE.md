# V17.9 — CORE ARCHITECTURE

**Phạm vi:** kiến trúc lõi BizOps AI tại `D:\Du_An_2026` (backend Express + PostgreSQL, `agent_svc`, frontend React).
**Ngày:** 2026-12-16 · **Nhánh:** `main` · **VERSION:** 15.3.0

---

## 1. Các tầng thực sự tồn tại

```
Browser (frontend/src)
   │  cookie httpOnly access_token  |  Bearer  |  CSRF guard
   ▼
backend/src/server.js  ── /api/ ──► apiLimiter ─► csrfGuard
   │
   ├─ /api/public/*   catalog, orders, lookup, webhook, chat   (không auth, có limiter + fp)
   ├─ /api/auth/*     login / refresh / logout / sessions
   └─ /api/*          sales, supply, finance, gov-min, hr, helpdesk,
                      marketing, overview, ai, notifications
   │
   ├─ common/auth.js      authenticate → requirePerm → (scope)
   ├─ common/scope.js     ABAC theo phòng ban (resource_dept / dept_code)
   ├─ modules/<domain>/service.js   nghiệp vụ + transaction
   ├─ modules/ai/*        orchestrator, worker, gateway, policy, verification
   └─ common/db.js → db/database.js → PostgreSQL Pool (AsyncLocalStorage tx)
   │
   ├─ HTTP ─► agent_svc (:3100)  chat / RAG / brief / ai-status
   │            └─ role DB `agent_ro` (chỉ đọc allowlist)
   └─ SSE  ─► common/notify-hub.js  (rooms theo user id từ token)
```

## 2. Điểm vào và ranh giới tin cậy (tóm tắt)

| Ranh giới | Xác thực | Phân quyền | Ghi chú |
|---|---|---|---|
| Browser → backend | JWT HS256 + cookie | `requirePerm` (RBAC) + `requireScoped` (ABAC) | `auth_version` vô hiệu token cũ |
| backend → agent_svc | `x-agent-key` (internal/public key riêng) | không có quyền user | agent chạy `agent_ro` |
| agent_svc → DB | role `agent_ro` | allowlist bảng/cột | tách quyền đúng hướng |
| backend → LLM | API key ở server | không có | model không có quyền ghi DB |
| AI → nghiệp vụ | `gateway.execute` | `policy.decide` + `TOOL_OWNER_DEPT` + task autonomy | idempotency key ổn định |
| worker → task | claim có lease | `ai_tasks.assignee_agent` | **thiếu fencing (xem F-01)** |

## 3. Ưu điểm kiến trúc có bằng chứng

- **Một nguồn sự thật cho RBAC:** `docs/contract/roles-permissions.json`; 3 bản sao (root/backend/agent_svc) có hash SHA256 trùng nhau (đã kiểm tra), `manifest.json` và `state-machines.md` cũng trùng.
- **Fail-closed mặc định:** `resolveScope` trả `denied` khi thiếu `dept_code`; `canAccessDept` trả `false` khi không rõ phòng ban; `scope-guard` không coi `dept_code IS NULL` là công khai.
- **Token thật sự có thể thu hồi:** `auth_version` bị bump khi đổi mật khẩu / đổi role / khoá user, kiểm tra ở mỗi request (`auth.js:690-706`), SSE cũng đóng theo.
- **Refresh token xoay vòng nguyên tử + phát hiện reuse, thu hồi ghi NGOÀI transaction** để không bị rollback (`auth.js:310-359`) — đây là chỗ nhiều hệ thống làm sai.
- **Quyết định duyệt có khoá dòng:** `SELECT ... FOR UPDATE` + `UPDATE ... WHERE status='pending'` + `CONFLICT` khi thua (`approvals.js:216-256`).
- **AI không tự ghi DB trực tiếp:** chỉ qua `gateway` với tool registry; kết quả được **xác minh lại từ DB** (`verification.js`), không tin output của tool.
- **Idempotency thật:** `UNIQUE(idempotency_key)` ở DB cho `payments`, `ai_actions`, `ai_tasks`, `notifications`; gateway dùng key ổn định suy từ task+tool+args đã sắp xếp.

## 4. Điểm yếu cấu trúc (chi tiết ở các tài liệu tương ứng)

| ID | Mức | Vấn đề | Tài liệu |
|---|---|---|---|
| F-01 | HIGH | Worker hết lease vẫn ghi đè trạng thái của worker mới (không fencing) | `V17_9_CORE_ARCHITECTURE` §5, `V17_9_EVENT_INTEGRITY` |
| F-02 | HIGH | 154 task `queued` không có người/agent phụ trách, không fallback → treo im lặng | `V17_9_DOMAIN_INVARIANTS`, `V17_9_EVENT_INTEGRITY` |
| F-03 | HIGH | Tách nhiệm vụ (SoD) kiểm theo *dòng approval*, không theo *chứng từ* | `V17_9_TRUST_BOUNDARIES` |
| F-04 | MEDIUM | `resource_dept` thiếu cho 267/1544 bản ghi nghiệp vụ | `V17_9_DATA_CONSISTENCY` |
| F-05 | MEDIUM | Hàng đợi `ai_events` tồn đọng không có cảnh báo theo tuổi backlog | `V17_9_EVENT_INTEGRITY` |
| F-06 | MEDIUM | Lease không được gia hạn trong khi task đang chạy | `V17_9_CORE_ARCHITECTURE` §5 |
| F-07 | LOW | `x-user-code` (dev header) vẫn chấp nhận khi `NODE_ENV != production` | `V17_9_TRUST_BOUNDARIES` |
| F-08 | LOW | `ai_context_snapshots` chỉ ghi, không ai đọc → phình dữ liệu | `V17_9_DATA_CONSISTENCY` |
| F-09 | LOW | `TICKET_FLOW` định nghĩa trùng ở backend và agent_svc | `V17_9_DOMAIN_INVARIANTS` |

## 5. F-01 / F-06 chi tiết: lease có nhưng không có fencing

**Mô tả cơ chế hiện tại**
- `worker.claimTask` (`worker.js:80-98`) là UPDATE có điều kiện → chỉ một worker thắng. Tốt.
- `claim_expires_at` được đặt **một lần** lúc claim; **không có chỗ nào gia hạn** trong khi task đang chạy (đã grep toàn bộ `backend/src` cho `claim_expires_at =` và `renew`).
- `reclaimExpiredLeases` (`worker.js:299-308`) đưa task về `assigned` khi lease hết hạn.
- Nhưng `releaseClaim`, `noteFailure` và nhánh lỗi trong `runTask` cập nhật **theo `id` không kèm điều kiện `claimed_by = <chính worker này>`** (`worker.js:100, 114, 119, 169`).

**Tái hiện (đã chạy thật, DB `bizops_v1710_test`)**
```
B dang giu: WORKER-B status= assigned
Sau khi A (stale) xu ly: null status= assigned
=> FENCING THIEU: A da ghi de claim cua B
```
Kịch bản: worker A claim → lease hết hạn (A bị treo, GC pause, mạng chậm) → worker B claim lại → A tỉnh dậy và ghi `claimed_by=NULL, claim_expires_at=NULL`, xoá lease của B. B vẫn đang chạy nhưng task giờ có thể bị worker C claim lần nữa → **thực thi song song cùng một task**.

**Hệ quả:** side effect trùng nếu hai worker gọi tool có key khác nhau (gateway dedupe chỉ theo `idempotency_key`; key của worker là `task:<id>:<tool>` nên phần lớn trường hợp được dedupe), nhưng **trạng thái task và `attempts` bị nhiễu**, `noteFailure` có thể đánh dấu thất bại một task đang chạy thành công, và fallback có thể được mở sai.

**Đề xuất:** mọi UPDATE của worker kèm `AND claimed_by=?` (fencing token), và/hoặc dùng cột `claim_version` tăng mỗi lần claim; gia hạn lease định kỳ khi task chạy lâu.

## 6. Trạng thái kiểm chứng

| Hạng mục | Trạng thái |
|---|---|
| Bản đồ tầng, ranh giới | ĐÃ XÁC MINH (đọc mã + graphify) |
| Hash đồng nhất contract 3 bản sao | ĐÃ XÁC MINH (SHA256 trùng) |
| F-01 fencing | ĐÃ TÁI HIỆN bằng script thật |
| F-02 task treo | ĐÃ XÁC MINH bằng truy vấn DB |
| F-03 SoD | ĐÃ TÁI HIỆN bằng script thật |
| F-04 resource_dept | ĐÃ XÁC MINH bằng truy vấn DB |
| Chạy lại toàn bộ 72 test suite | CHƯA (phiên này chỉ chạy probe có mục tiêu) |

---

## 7. FINAL CORE ACCEPTANCE (V17.9)

| Điều kiện "không được coi là healthy" | Kết quả | Bằng chứng |
|---|---|---|
| Nhiều nguồn sự thật cho cùng trạng thái quan trọng | **VI PHẠM (nhẹ)** | `TICKET_FLOW` trùng ở backend + agent_svc (F-09) |
| Authorization có thể bị bypass qua service hoặc worker | **VI PHẠM** | SoD có thể bị lách qua nhiều dòng approval cùng chứng từ (F-03, đã tái hiện) |
| Tenant scope không được bảo vệ xuyên suốt | KHÔNG VI PHẠM | `resolveScope` fail-closed; agent_ro grant allowlist; F-04 gây từ chối chứ không rò rỉ |
| Transaction có thể tạo trạng thái nghiệp vụ không hợp lệ | KHÔNG thấy | outbox trong tx, state machine có `assertTransition` |
| Retry có thể tạo giao dịch trùng | KHÔNG thấy | `idempotency_key UNIQUE` cho payments/ai_actions |
| Event có thể mất mà không được phát hiện | **VI PHẠM (một phần)** | 41 event pending già đi không cảnh báo (F-05); 154 task queued treo (F-02) |
| AI có thể thực hiện side effect ngoài quyền | KHÔNG thấy | `gateway.execute` + `policy.decide`, Level 3 cho tài chính/duyệt |
| Agent có thể bypass approval | KHÔNG thấy | `approval.decide` là Level 3 |
| Workflow báo hoàn tất khi chưa hoàn tất | KHÔNG thấy rõ | `verification.js` đọc lại DB thay vì tin output |
| Không thể phục hồi dữ liệu sau sự cố | KHÔNG VI PHẠM | đã chứng minh restore được ở V17.10–13; audit append-only |

### Kết luận

**CORE DEGRADED**

Lý do: không có rò rỉ dữ liệu chéo, không có đường AI thực thi ngoài quyền, không mất dữ liệu không thể phục hồi. Nhưng có ba finding HIGH đã được tái hiện hoặc xác minh bằng bằng chứng thực nghiệm (F-01 fencing, F-02 task treo, F-03 SoD), tức là các bảo đảm về "đúng trách nhiệm agent", "đúng quyền" và "đúng thứ tự thực thi" chưa được giữ vững tuyệt đối.

Không đạt `CORE HEALTHY` vì F-03 và F-01 vi phạm trực tiếp hai điều kiện chặn. Không tới `CORE CRITICALLY UNSAFE` vì các lỗi này không tạo rò rỉ phạm vi dữ liệu, không cho AI vượt quyền phê duyệt, và đều có đường phục hồi dữ liệu.

Thứ tự sửa đề xuất ở `V17_9_ARCHITECTURAL_RISKS.md` §6.

Không chuyển sang sửa chữa diện rộng trước khi hoàn tất bản đồ kiến trúc và danh sách invariant (đã hoàn tất 7 tài liệu V17.9).
