# V17.9 — IDENTITY, AUTHORIZATION & TRUST BOUNDARIES

---

## 1. Chuỗi danh tính (truy vết thật)

`Login → Authentication → Token → Session → User Context → Authorization → Service Call → DB Query`

| Bước | Mã | Nguồn sự thật | Có thể bị client làm giả? |
|---|---|---|---|
| Login | `auth.js:218-307` | `users` table + bcrypt | không (rate limit + lock + dummy hash) |
| Authentication | `auth.js:144-158` | JWT HS256, secret từ `config.JWT_SECRET` (fail-fast) | không (algorithms bị khoá `['HS256']`) |
| Token | `signAccess` | `sub, role, employee_code, jti, av` | không (ký server) |
| Session | `refresh_tokens` | hash SHA256 của refresh | không |
| User context | `authenticate` `auth.js:665-711` | DB đọc lại `auth_version`, `locked_until`, `account_status`, `must_change_password`; `dept_code` từ `employees.code` | **không** — role/dept không lấy từ body/query |
| Authorization | `requirePerm` | `roles-permissions.json` | không |
| Scope | `scope.js` | `resource_dept` / `dept_code` | không |
| Service → DB | `common/db.js` | chuẩn hoá tham số `?` → `$n` | SQL injection: tham số hoá toàn bộ (trừ tên bảng đã whitelist regex) |

**Tenant identity:** hệ thống là single-tenant (không có cột `tenant_id`/`company_id` trong migrations). "Tenant" tương đương "một công ty"; ranh giới cách ly thực tế là **phòng ban** (`dept_code` + `resource_dept`). Đây là kết luận từ bằng chứng, không phải giả định.

**Department identity:** `employees.dept_code` qua `employee_code` trong token; nếu không resolve được thì `resolveScope` → `denied` (fail-closed).

## 2. Trust boundaries

```
[Brave: browser]  ── cookie/JWT, CSRF ─►  [Public API /api/public/*]  (không auth, limiter + fingerprint)
                                              │ không được chạm dữ liệu nội bộ
                                              ▼
[Backend :3000]  ── x-agent-key ─►  [Agent svc :3100]  ── agent_ro ─►  [PostgreSQL]
      │                                  │
      │                                  └──► [LLM provider]  (chỉ nhận prompt, không có quyền DB)
      └──► [SSE notify-hub]  (room theo user id từ token)
```

| Boundary | Auth | Authz | Validation | Secrets | Failure |
|---|---|---|---|---|---|
| Browser → Backend | JWT + cookie | RBAC + ABAC | `validate.js` + route helpers | không giữ | 401/403, fail-closed |
| Backend → Agent | `x-agent-key` (internal/public) | không có quyền user | body slice 500 ký tự | `AGENT_INTERNAL_KEY` ở backend | 502/503, không crash |
| Agent → DB | role `agent_ro` | GRANT allowlist (`roles.sql`) | query tham số hoá | `agent_pw` | lỗi quyền → trả lời lịch sự, không 500 |
| Backend → LLM | API key server | không | schema JSON | `OPENROUTER_API_KEY` | fallback
| AI → Business | `gateway.execute` | `policy.decide` + owner dept + autonomy | tool args qua schema | không | denied → `ai_fallback` |
| Webhook → Backend | HMAC raw body | không | `express.raw` trước json | webhook secret | từ chối chữ ký sai |

## 3. Confused deputy & leo quyền

| Kịch bản | Đánh giá | Bằng chứng |
|---|---|---|
| Backend gọi agent thay mặt user | Agent nhận `actor: req.user.username` nhưng **không có quyền của user** (agent_ro chỉ đọc allowlist). Không leo quyền. | `helpdesk.js:19-37` |
| Agent gọi tool thay mặt backend | Không có tool side effect bên agent; ghi DB bị giới hạn bởi grant. | `roles.sql` |
| Worker chạy theo quyền người tạo | `worker.executorFor` lấy `assignee_user` (danh tính uỷ quyền), không lấy người tạo; nếu người đó không hợp lệ → `needs_human`, không đổi sang identity khác. **Đúng.** | `worker.js:39-68` |
| Service key bị nhầm với user authorization | `gateway` luôn cần `actor` (user thật) để `policy.decide` RBAC. Service key không thay quyền user. **Đúng.** | `policy.js:113-136` |
| Admin API qua public endpoint | Public routes chỉ đọc/ghi đơn hàng công khai, không mount admin. | `server.js:104-108` |

## 4. Authorization consistency (mọi điểm thực thi)

| Điểm | Có kiểm tra? | Ghi chú |
|---|---|---|
| API middleware | CÓ | `requirePerm` / `requireScoped` |
| Service layer | CÓ (một phần) | `assertBusinessScope` ở by-id routes |
| Repository scope | CÓ | `scopedList` |
| Background jobs | CÓ | worker dùng actor uỷ quyền |
| WebSocket/SSE | CÓ | `notify-hub` room theo `req.user.id`; `isSessionStillValid` đóng khi token chết |
| AI retrieval | CÓ | `context.collect` enforce scope; `scope-guard` cho các bảng AI |
| Agent tools | CÓ | `gateway` + `policy` |
| Export | Không có route export riêng (grep) | n/a |
| File access | CÓ | upload CSV trong memory, không ghi đĩa theo tên client |

**Không phát hiện nút ẩn-frontend làm phân quyền** trong phạm vi đã đọc.

## 5. Findings

### F-07 (LOW) — dev header `x-user-code`
`auth.js:666-673`: khi `NODE_ENV !== 'production'`, header `x-user-code` được ghi vào `req.userDev`. Hiện `userDev` **không được dùng ở đâu khác** (grep toàn `backend/src` chỉ có 1 dòng gán) nên chưa phải lỗ hổng thật, nhưng là bề mặt nguy hiểm nếu prod quên đặt `NODE_ENV=production`. Đề xuất: xoá hẳn hoặc ràng buộc `NODE_ENV==='test'`.

### F-03 (HIGH) — SoD theo dòng, không theo chứng từ
Chi tiết và tái hiện: `V17_9_DOMAIN_INVARIANTS.md` §2. Đây là finding chính yếu của Core 2 vì nó cho phép một người vừa đề xuất vừa phê duyệt cùng một chứng từ.

### Ghi nhận tốt (không phải finding)
- Refresh reuse detection thu hồi được vì ghi ngoài transaction (`auth.js:320-359`).
- `auth_version` kiểm ở mỗi request và cả SSE.
- `must_change_password` chặn nghiệp vụ với allowlist đường dẫn hẹp.

## 6. Trạng thái kiểm chứng
- Chuỗi danh tính: ĐÃ XÁC MINH bằng đọc mã.
- Single-tenant: ĐÃ XÁC MINH (không có cột tenant trong migrations).
- F-03: ĐÃ TÁI HIỆN.
- F-07: ĐÃ XÁC MINH (chưa khai thác được, chỉ là bề mặt).
