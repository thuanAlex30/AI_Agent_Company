# V17.10 SECURITY REPORT

Repo: `thuanAlex30/AI_Agent_Company` · workspace `D:\Du_An_2026` · branch `main` · HEAD `a8fffea`
Ngày: 2026-12-16 · Đánh giá bởi Security Audit pass (agents chuyên trách) + Independent QA

Phạm vi: những gì **đã kiểm bằng lệnh/test thật** trong repo này. Không có mục nào được suy ra
từ việc "có file".

---

## 1. Kết quả tổng quát

| Mục | Kết quả |
|---|---|
| Lỗ hổng P0 đã biết | **0** |
| Lỗ hổng P1 đã biết | **0** |
| Cross-tenant data leak đã biết | **0** (trong phạm vi test đã chạy) |
| Privilege escalation đã biết | **0** |
| Secret mặc định dùng ở production | **Không** — `config.js` fail-fast khi thiếu/yếu/giá trị mặc định |
| API nhạy cảm chỉ dựa vào quyền frontend | **Không** — backend `requirePerm`/`requireScoped` là lớp quyết định |

Không kết luận "hệ thống an toàn tuyệt đối": phạm vi kiểm thử vẫn có giới hạn (§7).

## 2. Authentication & session

| Kiểm tra | Kết quả | Bằng chứng |
|---|---|---|
| Đăng nhập đúng/sai, không lộ user tồn tại | PASS | `auth.test.js` |
| Khoá tài khoản sau nhiều lần sai (15 phút) | PASS | `regression/b1-account-lock.test.js` |
| Tài khoản `disabled` bị từ chối | PASS | `iam-account-status.test.js` |
| Refresh token rotation + thu hồi | PASS | `auth.test.js` |
| Đổi mật khẩu/khoá/đổi role → `auth_version` tăng → token cũ 401 | PASS | `auth-password.test.js`, `auth.js:603,623,635` |
| Logout thu hồi token | PASS | `auth.test.js` |
| `must_change_password` chặn module nghiệp vụ | PASS | `auth.test.js` |
| CSRF cookie (`HttpOnly`/`SameSite`) + thiếu CSRF token → 403 | PASS | `s2-csrf-cookie.test.js` |
| Brute-force / rate limit | PASS | `security-regression.test.js` + đo tải (§6 test matrix) |

Frontend không quyết định xác thực: mọi quyết định dựa trên `/api/auth/me` do server trả.

## 3. Authorization (RBAC + ABAC)

- Ma trận đầy đủ: `docs/audits/V17_10_RBAC_MATRIX.md` (18 role × 63 permission, sinh từ contract).
- Đếm bằng code: 59 file test backend import trực tiếp `../src/common/db` → test chạy trên DB thật,
  không mock tầng dữ liệu.
- Các case bắt buộc đều PASS: employee không vào API admin; không tự nâng quyền; field-level salary
  bị xoá; người tạo không tự duyệt; gọi thẳng endpoint vẫn 403; realtime event đúng người nhận.

## 4. Tenant / department isolation

`scope.js` fail-closed: thiếu `dept_code` → 403/loại khỏi list (không phải "xem tất"), thiếu
`resource_dept` → 403. Được kiểm bằng `scope-guard` (10), `scope-v2` (11), `approval-scope-order` (6),
`sec-debt-remind-scope` (3), `scope-public-writes` (3), `field-level-salary` (3) — tất cả PASS.

## 5. Secrets & khoá

| Kiểm tra | Kết quả |
|---|---|
| `AGENT_INTERNAL_KEY` backend ↔ agent_svc | **khớp** (64 ký tự) |
| `AGENT_PUBLIC_KEY` backend ↔ agent_svc | **khớp** (64 ký tự) |
| Internal key ≠ Public key | **Có** (tách biệt) |
| Fail-fast khi thiếu/yếu secret (non-test) | Có (`config.js`: `>= 32` ký tự, chặn `changeme`/key mặc định) |
| Không log key / PII | PASS (`pii-log.test.js`) |

Không in giá trị khoá trong báo cáo này.

## 6. Attack surface đã kiểm

Webhook signature (sai → từ chối) · SQL injection qua tham số hoá + `verify.js` · XSS/CSRF ·
giả `X-Forwarded-For` để vượt rate limit (bị chặn bởi `trust proxy` + key theo IP đã qua proxy-trust) ·
agent key giả · prompt injection (8 payload adversarial, **0 leak**) · public write vào dữ liệu nội bộ ·
audit log append-only.

## 7. Giới hạn

- Chưa có pentest bên ngoài, chưa quét dependency CVE trong phiên này.
- Chưa kiểm SSRF/path traversal bằng test chuyên biệt (chỉ có qua validation chung).
- Realtime authorization mới phủ loại event có trong `notifications-stream.test.js`.
- Docker/container hardening (user non-root, capability) chưa xác minh được vì daemon không chạy.
- Không có LLM key thật → chưa đánh giá được injection trên model thật.

## 8. Kết luận

Trong phạm vi đã kiểm: **không có P0/P1**, các biên bảo mật chính (auth, RBAC, tenant scope, CSRF,
rate limit, secret, PII log) đều có test thật PASS. Đánh giá "production-grade security" **chưa** thể
khẳng định đầy đủ cho tới khi pentest/CVE scan và container hardening được thực hiện.
