# V17.957 · AI-01 (P1) · Identity Provenance & Self-Requested Approval

## 1. Root cause (proven)

`backend/src/modules/ai/gateway.js`:

```js
async function execute({ agentKey, tool, actor, args, taskId, idempotencyKey, selfRequested = false }) {
  const decision = policy.decide({ ..., context: { agentDept, targetDept, selfRequested } });
```

và `backend/src/modules/ai/policy.js`:

```js
if (context.selfRequested === true && /^approval|^finance/.test(name)) {
  return { allow: false, requiresHuman: true, reason: 'Khong duoc tu duyet de xuat cua chinh minh' };
}
```

Ba lỗi:

1. **Giá trị do caller quyết định.** `selfRequested` là boolean do nơi gọi truyền vào.
   Đúng yêu cầu "Không dựa vào boolean do client gửi".
2. **Không nơi nào tính nó.** Grep toàn `backend/src`: chỉ có khai báo tham số và 2 chỗ dùng
   trong policy/gateway; **không caller nào truyền** → luôn `false` → **guard SoD chưa bao giờ chạy**.
3. **Fail-open.** So sánh `=== true`: `undefined` hoặc giá trị lạ đều đi qua.
4. **Không có provenance.** `ai_actions` không ghi ai khởi tạo, ai thực thi, thay mặt ai →
   không thể truy vết hay điều tra.

## 2. Invariant

- **INV-10** Context integrity: identity và quyền do backend xác lập.
- **INV-04** Separation of duties.
- **INV-11** Audit integrity.

## 3. Implementation

### 3.1 Migration `027_actor_provenance.postgres.sql`

```sql
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS initiated_by_user BIGINT NULL REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS actor_agent TEXT NULL;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS self_requested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ai_actions ADD COLUMN IF NOT EXISTS correlation_id TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_actions_provenance ON ai_actions(initiated_by_user, actor_agent, created_at DESC);
```

Tách biệt rõ: **initiator** (`initiated_by_user`), **executor** (`actor_agent`), **delegated**
(`delegated_user`, đã có).

### 3.2 `gateway.resolveProvenance()`

Backend tự xác định từ **dữ liệu thật**:

1. Task đang thực thi do chính actor phụ trách → self-requested.
2. Approval liên quan (`args.ref_id`) có `requester` = actor → self-requested.
3. Không có bằng chứng → `false`, kèm `reason` để truy vết.

Tham số `selfRequested` từ caller bị **bỏ qua** (`void selfRequested`), giữ trong chữ ký hàm
chỉ để tương thích ngược.

### 3.3 `policy.decide()`

```js
if (/^approval|^finance/.test(name) && context.selfRequested !== false) {
  // chặn cả khi true VA khi không xác định (fail-closed)
}
```

Lý do khác nhau được ghi rõ: tự duyệt vs không xác định được provenance.

## 4. Regression tests

`backend/tests/actor-provenance.test.js`

| ID | Test | Kết quả |
|---|---|---|
| AI01-001 | user khởi tạo → `initiated_by_user` là user thật | PASS |
| AI01-002 | agent khởi tạo, không phải requester → `false` | PASS |
| AI01-003 | actor là requester của approval → `selfRequested: true` | PASS |
| AI01-004 | policy chặn tự duyệt; `approval.decide` vẫn bị chặn bởi Level 3 | PASS |
| AI01-005 | provenance không xác định → fail-closed | PASS |
| AI01-006 | flag giả từ client không bypass (DB là nguồn sự thật) | PASS |
| AI01-007 | `ai_actions` ghi đủ provenance | PASS |
| AI01-008 | hành động không phải approval/finance không bị ảnh hưởng | PASS |
| AI01-009 | agent khác phòng ban vẫn không thay thế chủ sở hữu nghiệp vụ | PASS |

## 5. Remaining risk

- `selfRequested` hiện suy ra từ task/approval trong DB; chưa bao phủ trường hợp agent tạo approval
  cho chính mình trong **cùng** một lượt (approval chưa tồn tại khi kiểm tra) — khi đó rule
  Level 3 cho `approval.decide` vẫn là lớp phòng thủ.
- Chưa có test E2E qua HTTP cho AI-01 (hiện test ở tầng gateway/policy).
