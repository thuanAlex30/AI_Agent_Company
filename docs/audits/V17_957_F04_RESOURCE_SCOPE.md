# V17.957 · F-04 (P1) · Resource Department Scope

## 1. Root cause (proven)

`resource_dept` chỉ được ghi bởi service tạo bản ghi (`setBusinessScope`). Bất kỳ đường nào
bỏ qua service (seed, script, import, job nền, test chèn SQL trực tiếp) đều để lại bản ghi
**không có phạm vi**.

Đo trên DB test `bizops_v1710_test`:

```
customers    rows=229  scoped=36   thieu=193
order_items  rows=376  scoped=173  thieu=203
orders       rows=389  scoped=318  thieu=71
contracts    rows=20   scoped=1    thieu=19
qa_checks    rows=9    scoped=0    thieu=9
it_incidents rows=6    scoped=1    thieu=5
TONG rows=2991 thieu=477
```

Hệ quả: `assertBusinessScope` trả **403 "Khong xac dinh duoc phong ban"** → dữ liệu không
truy cập được. Đây là **fail-closed** (không rò rỉ), nhưng là lỗ hổng vận hành: không ai
biết còn bao nhiêu bản ghi như vậy, và không có đường sửa.

Kiểm tra ngược (bản ghi mồ côi) cũng phát hiện `resource_dept` có thể trỏ tới bản ghi không
còn tồn tại, và một số dòng scoped > rows của bảng nguồn.

## 2. Invariant

- **INV-06** Resource scope: mọi resource nhạy cảm phải được kiểm soát theo tenant,
  department và ownership policy.
- **INV-11** Audit integrity: thay đổi phạm vi phải có dấu vết.

## 3. Implementation

`backend/src/common/scope.js` · `reconcileResourceScope(conn, { tables, apply, limit })`:

- Với mỗi bảng trong `DEPT_RULES`: đọc danh sách cột thật từ `information_schema.columns`
  (schema các bảng khác nhau, không giả định cột).
- Bảng có khóa TEXT (`products` — PK là `sku`) → **bỏ qua có ghi nhận lý do**, không đoán.
- Liệt kê bản ghi thiếu phạm vi:
  `NOT EXISTS (SELECT 1 FROM resource_dept rd WHERE rd.table_name=? AND rd.record_id=t.id)`.
- Suy ra phòng ban qua `resolveResourceDept` (owner employee → customer → order), rồi
  `DEPT_RULES[table].fallback`.
- Không suy ra được → ghi vào `unresolved[]` (không đoán bừa, không giao sai owner).
- `apply=false` (mặc định): **dry-run**, không ghi gì.
- `apply=true`: chỉ chèn phạm vi còn thiếu; **không bao giờ ghi đè** phạm vi đã có
  (không sửa lịch sử ownership).
- Idempotent: chạy lại không nhân đôi dòng.

## 4. Regression tests

`backend/tests/data-lifecycle.test.js`

| ID | Test | Kết quả |
|---|---|---|
| F04-001 | resource có phạm vi hợp lệ → truy cập được | PASS |
| F04-002 | đọc chéo phòng ban bị chặn (403) | PASS |
| F04-003 | ghi chéo phòng ban bị chặn (`enforceDept`) | PASS |
| F04-004 | resource thiếu phạm vi → reconcile phát hiện, dry-run không ghi | PASS |
| F04-005 | reconcile apply chèn phạm vi theo `DEPT_RULES` | PASS |
| F04-006 | reconcile idempotent (apply 2 lần không nhân đôi) | PASS |
| F04-007 | reconcile không ghi đè phạm vi đã có | PASS |
| F04-008 | job nền: bản ghi không suy ra được phải được liệt kê | PASS |
| F04-009 | phạm vi sai phòng ban không tồn tại → không chèn được (FK) | PASS |
| F04-010 | user không có phòng ban → fail-closed | PASS |

## 5. Remaining risk

- Job backfill chưa được đăng ký vào scheduler: phải chạy có xác nhận của người
  (`reconcileResourceScope(db, { apply: true })`) vì nó ghi vào dữ liệu nghiệp vụ.
- Bảng khóa TEXT (`products`) vẫn không có phạm vi trong `resource_dept`; chính sách hiện
  tại là catalog nội bộ đọc toàn bộ (`routes/supply.js`), không phải lỗ hổng rò rỉ.
