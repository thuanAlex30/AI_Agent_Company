# 05 — Database (PostgreSQL-only)

PostgreSQL là database DUY NHẤT cho mọi môi trường: development, testing,
staging và production. Không còn nhánh xử lý SQLite, không còn file database.

## Kết nối

Ưu tiên `DATABASE_URL`, hoặc bộ biến `PG_HOST` / `PG_PORT` / `PG_USER` /
`PG_PASSWORD` / `PG_DB`.

- Thiếu cấu hình → ứng dụng báo lỗi rõ ràng ngay, không khởi động ở trạng thái
  "giả vờ đã kết nối".
- Pool: `PG_POOL_MAX` (mặc định 10), `PG_IDLE_TIMEOUT_MS`, `PG_CONN_TIMEOUT_MS`,
  `PG_STATEMENT_TIMEOUT_MS`.
- Adapter: `backend/src/db/database.js` (kết nối) + `backend/src/common/db.js` (API).
- Agent service dùng `agent_svc/src/db.js` với cấu hình riêng.

## Schema

- 35 bảng theo `manifest.json` (đã bỏ `inventory`; có `reminder_log`
  UNIQUE(debt_id,sent_date) + `refresh_tokens`).
- Tiền BIGINT, TIMESTAMP UTC (TIMESTAMPTZ cho cột thời gian chuẩn),
  `ON CONFLICT DO NOTHING`, VIEW `v_campaign_roi/v_stock_onhand/v_ar_aging/v_sla_breach`.
- Ràng buộc: stock_moves CHECK dấu (`in`>0/`out`<0/`adjust`<>0) + append-only;
  debts CHECK(paid 0..amount) + receivable bắt buộc customer; payments CHECK
  đúng-1-trong-2 (debt_id/expense_id) + idempotency UNIQUE; audit_log/payments
  append-only; budgets month CHECK `LIKE '____-__'`.
- Trigger append-only: `RAISE EXCEPTION` trong PL/pgSQL (`001_init.postgres.sql`).

## Migration

- Một hệ migration duy nhất: `backend/src/db/migrations/*.postgres.sql`.
- `backend/src/db/migrate.js`: `schema_migrations(version, checksum, applied_at)`,
  chạy tuần tự, mỗi file một transaction, advisory lock chống chạy đồng thời,
  cảnh báo khi migration đã áp dụng bị chỉnh sửa (checksum khác).
- Bản SQLite cũ nằm ở `migrations/legacy-sqlite/` và KHÔNG chạy.

## Transaction

`tx()` dùng đúng MỘT client từ `BEGIN` đến `COMMIT/ROLLBACK`, release trong
`finally`, rollback khi exception, retry có giới hạn cho deadlock (40P01) và
serialization failure (40001). Hàm module-level trong transaction đi qua
`AsyncLocalStorage` để không lấy connection khác. Row-level lock bằng
`SELECT ... FOR UPDATE` (conn.lock).

## Seed

- Dev/test: `npm run seed:demo` (hoặc `ALLOW_AUTO_SEED=1`) + `npm run seed:storefront`.
- Production: KHÔNG seed. Không seed tài khoản mật khẩu cố định vào production.

## Backup / restore

- `backend/scripts/backup.sh`: `pg_dump -F c` + verify bằng restore vào DB tạm
  + retention.
- `backend/scripts/restore-drill.sh <file.dump>`: restore vào DB riêng và kiểm
  tra số bảng/dữ liệu (không đụng production).
- Chỉ chấp nhận `pg_dump` / `pg_restore` / `psql`.
