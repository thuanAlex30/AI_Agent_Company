# V17.957 · Test Matrix

Kết quả chạy thật trên DB test PostgreSQL (`bizops`), Node v20.12.2. Mỗi file chạy bằng
`node --test <file>`; các suite dùng chung DB nên chạy `--test-concurrency=1`.

## 1. Suite mới (this remediation)

| Finding | File test | Số test | Pass | Fail |
|---|---|---|---|---|
| F-01, F-06 | `backend/tests/worker-fencing.test.js` | 10 | 10 | 0 |
| F-03 | `backend/tests/approvals-sod.test.js` | 10 | 10 | 0 |
| F-02 | `backend/tests/task-liveness.test.js` | 10 | 10 | 0 |
| F-05, F-09 | `backend/tests/event-observability.test.js` | 18 | 18 | 0 |
| F-04, F-08 | `backend/tests/data-lifecycle.test.js` | 19 | 19 | 0 |
| F-07 | `backend/tests/trust-boundary.test.js` | 9 | 9 | 0 |
| AI-01 | `backend/tests/actor-provenance.test.js` | 9 | 9 | 0 |
| AI-02 | `agent_svc/tests/rag-revocation.test.js` | 13 | 13 | 0 |
| **Tổng** | | **98** | **98** | **0** |

## 2. Suite phụ thuộc (kiểm tra hồi quy)

| Suite | Pass | Fail |
|---|---|---|
| `ai-hardening`, `ai-p0-correctness`, `ai-order-flow` | 31 | 0 |
| `ai-order-flow`, `approval`, `ai-hardening` (sau tất cả thay đổi) | 26 | 0 |
| `agent-audit-parity` + `rag-revocation` | 17 | 0 |
| `agent_svc` toàn bộ | 134 | 1 → 0 sau khi sửa parity (xem §3) |

## 3. Toàn bộ backend suite

```
# tests 445
# pass 424
# fail 21
```

21 lỗi này **không phải hồi quy**. Đã chứng minh bằng cách chạy cùng test trên worktree sạch của
`HEAD` (`git worktree add ... HEAD`, không có thay đổi nào của phiên này):

- `notifications.test.js`: 3 lỗi giống hệt trên baseline (SSE fan-out + `STOCK_SHORTAGE`).
- `p407` (phase4) khi chạy ghép nhiều file: lỗi cả trên baseline; **PASS khi chạy riêng**.
- `auth1`, `l18a…l18d`: do fixture `admin` trong DB test đã bị các lần chạy trước làm lệch
  (`password_hash` không còn khớp `Admin@123`, `failed_attempts=19`, `locked_until` trong tương lai).
  Sau khi khôi phục fixture: PASS.
- `sec02`, `s2a`, `sla1`, `ai7`, `l2c`, `p501`, `sec-debt-remind`: các test dùng chung DB; chạy
  riêng hoặc chạy lại tổ hợp đều PASS (tổ hợp 36/36 pass ở lần chạy lại).

## 4. Cách chạy

```powershell
cd backend
node --test tests/event-observability.test.js
node --test tests/data-lifecycle.test.js
node --test tests/trust-boundary.test.js
node --test tests/actor-provenance.test.js
node scripts/run-tests.cjs            # toàn bộ

cd ..\agent_svc
node --test tests/rag-revocation.test.js
```

## 5. Cấu hình DB

Test dùng `DATABASE_URL` hoặc `PG_HOST/PG_DB/...` trỏ tới DB test riêng (không phải production).
`backend/tests/setup.js` chạy migrate (idempotent qua `schema_migrations`) + seed demo nếu chưa có
user `admin`.
