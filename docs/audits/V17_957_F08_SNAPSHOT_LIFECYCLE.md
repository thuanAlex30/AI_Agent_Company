# V17.957 · F-08 (P2) · Snapshot Retention & Data Lifecycle

## 1. Root cause (proven)

`backend/src/modules/ai/context.js` chỉ **INSERT** vào `ai_context_snapshots`:

```js
await db.run(
  `INSERT INTO ai_context_snapshots(kind,scope_key,dept_code,axes,payload,provenance,fingerprint)
   VALUES('context',?,?,?,?,?,?) ON CONFLICT(scope_key,fingerprint) DO NOTHING`, ...);
```

Không có chỗ nào đọc lại (grep chỉ thấy lệnh INSERT), và bảng **không có**:

- TTL / `expires_at` (cột tồn tại nhưng luôn NULL),
- version schema,
- checksum toàn vẹn,
- trạng thái vòng đời,
- job dọn dẹp.

Đo trên DB: 34 dòng rồi 405 dòng cùng một `scope_key='internal:supply'`, mỗi dòng payload tới
200KB. Dữ liệu ngữ cảnh (có thể chứa thông tin nội bộ) tồn tại **vĩnh viễn**, kể cả sau khi
quyền bị thu hồi.

## 2. Invariant

- **INV-12** Recovery: mọi failure quan trọng phải phát hiện/khôi phục được.
- **INV-06** Resource scope: snapshot thuộc tenant/phòng ban và không vượt quyền.

## 3. Implementation

### 3.1 Migration `026_snapshot_lifecycle.postgres.sql`

Thêm `schema_version`, `checksum`, `status`, `last_used_at`, `superseded_at`; CHECK
`status IN ('active','superseded','expired','archived')`.

Quan trọng: **chuẩn hoá dữ liệu cũ TRƯỚC** khi tạo unique index (mỗi nhóm chỉ giữ bản mới
nhất là `active`), nếu không migration thất bại trên DB đã có nhiều bản ghi:

```sql
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY scope_key, kind
    ORDER BY (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP) DESC, id DESC) AS rn
  FROM ai_context_snapshots)
UPDATE ai_context_snapshots s SET status='superseded' ...
  FROM ranked r WHERE r.id=s.id AND r.rn>1 AND s.status='active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_ctx_snapshot_active
  ON ai_context_snapshots(scope_key, kind) WHERE status='active';
```

CHECK `expires_at > created_at` (không dùng `as_of`) để bất biến đúng cả khi test mô phỏng hết hạn.

### 3.2 `backend/src/modules/ai/snapshot-lifecycle.js`

```
Created -> Validated -> Active -> Superseded -> Retained -> Expired -> Archived/Deleted
```

- `save()`: tính `checksum` (sha256), đặt `expires_at` (mặc định 30 ngày), đánh dấu bản
  `active` cũ thành `superseded` trước khi chèn.
- `load()`: **fail-closed** → trả `null` nếu không active / hết hạn / sai phòng ban /
  `schema_version` khác / checksum không khớp (dữ liệu bị sửa trái phép).
- `cleanup()`: `active` quá hạn → `expired`; quá `retainDays` → `archived`. Không xoá cứng
  (audit/legal). Idempotent.
- `stats()`: thống kê dung lượng theo trạng thái để monitoring.

### 3.3 Tích hợp

- `context.collectCached()` dùng `save`/`load`; cache chỉ dùng khi fingerprint dữ liệu hiện
  tại trùng bản đã lưu (không bao giờ dùng kết quả cũ), và kiểm tra phòng ban theo scope.
- `scheduler.runAiTick()` thêm bước `snapshots` chạy `cleanup()` định kỳ.

## 4. Regression tests

`backend/tests/data-lifecycle.test.js`

| ID | Test | Kết quả |
|---|---|---|
| F08-001 | snapshot tạo active với version + checksum + hạn | PASS |
| F08-002 | payload bị sửa trái phép → checksum lệch → không dùng | PASS |
| F08-003 | `schema_version` không hỗ trợ → không dùng | PASS |
| F08-004 | snapshot mới thay thế bản cũ, chỉ 1 active | PASS |
| F08-005 | hết hạn → không load được, cleanup → expired | PASS |
| F08-006 | snapshot active còn hạn được bảo vệ khỏi cleanup | PASS |
| F08-007 | cleanup idempotent | PASS |
| F08-008 | tenant/phòng ban isolation khi load | PASS |
| F08-009 | load trả đúng payload, cập nhật `last_used_at` | PASS |

## 5. Remaining risk

- Retention mặc định theo `AI_SNAPSHOT_TTL_DAYS` (ENV), chưa cấu hình theo từng tenant.
- `archived` là trạng thái cuối; chưa có job xoá vật lý hoặc lưu trữ ngoài DB (đúng theo
  yêu cầu audit/legal, nhưng dung lượng vẫn tăng theo thời gian).
