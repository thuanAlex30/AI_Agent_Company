# V17.957 · F-03 (P1) · Separation of Duties at Document Level

## 1. Root cause (proven)

`backend/src/modules/governance/approvals.js` · `decideApproval()` (V17.956) chi so:

```js
if (ap.requester != null && Number(ap.requester) === Number(decider)) throw ...
```

`ap` la dong approval dang duoc duyet. Nghia la no chi chan truong hop "nguoi de xuat
chinh dong nay duyet chinh dong nay". No KHONG nhin toi cac dong approval khac cua cung
chung tu.

Kich ban vi pham (dung nhu V17.9 mo ta):

| Buoc | Nguoi | Hanh dong | Ket qua truoc fix |
|---|---|---|---|
| 1 | A | de xuat approval A cho chung tu X | hop le |
| 2 | B | de xuat approval B cho chung tu X | hop le |
| 3 | B | duyet approval A | **LOT** (`A.requester = A != B`) |
| 4 | A | duyet approval B | **LOT** (`B.requester = B != A`) |

Ca chung tu X da duoc duyet boi chinh nhung nguoi de xuat no — vi pham INV-04, mac du
moi dong rieng le deu "qua kiem tra".

Ngoai ra `decideApproval` khoa `FOR UPDATE` tung dong approval rieng le, khong khoa chung tu
goc: 2 request dong thoi tren 2 dong khac nhau co the cung qua kiem tra va cung ghi.

## 2. Invariant

- **INV-04** Separation of duties: nguoi tham gia de xuat chung tu khong duoc tu phe duyet
  chung tu do khi policy yeu cau; kiem tra toan bo chung tu, khong chi mot approval row.
- **INV-05** Approval integrity: mot cap phe duyet khong hoan tat hai lan bang race/stale decision.

## 3. Implementation

### 3.1 Policy theo loai chung tu (khong hardcode 1 rule)

`docs/contract/approval-matrix.json` v6.2 (dong bo 3 ban: `docs/`, `backend/docs/`, `agent_svc/docs/`):

```json
"separation_of_duties": {
  "default": { "document_level": true, "audit_denied": true },
  "leave": { "document_level": false }
}
```

`approvals.js` · `sodPolicyFor(refType)` hop nhat `default` voi override cua tung loai.
Quy tac "khong tu duyet chinh dong cua minh" luon ap dung, khong phu thuoc policy.

### 3.2 Kiem tra SoD o cap chung tu trong transaction

`decideApproval` sau khi sua:

1. Doc approval muc dich (`ap0`).
2. `lockDocument(tc, ap0.ref_type, ap0.ref_id)` — khoa chung tu goc (`contracts`, `orders`,
   `purchase_orders`, `expenses`, `quotes`).
3. `lockDocumentApprovals(tc, ...)` — `SELECT * FROM approvals WHERE ref_type=? AND ref_id=?
   ORDER BY id FOR UPDATE` (toan bo lich su, moi trang thai).
4. Kiem tra tu duyet, roi kiem tra duyet cheo cap chung tu.
5. Chi sau do moi `UPDATE approvals ... WHERE id=? AND status='pending'`.

Thu tu khoa (`chung tu` -> `approvals` theo id) giong nhau o `requestApproval` va
`decideApproval` => khong deadlock. Khoa chung tu truoc cung chan "phantom approval"
chen vao giua luc kiem tra va luc ghi.

### 3.3 Audit khi tu choi

`auditSodDenied()` ghi `audit_log(action='deny', table_name='approvals')` trong transaction
rieng (quyet dinh chinh da rollback), gom `rule`, `decider`, cac buoc da de xuat, approval
bi tu choi. Khong ghi du lieu ca nhan nhay cam.

## 4. Regression tests

`backend/tests/approvals-sod.test.js` (PostgreSQL that):

| Case | Test | Ket qua |
|---|---|---|
| F03-001 requester cannot approve own document | `F03-001/002` | PASS |
| F03-002 cross-requester approval blocked | `F03-001/002` | PASS |
| F03-003 multiple requesters same document | `F03-003` | PASS |
| F03-004 concurrent cross-approval | `F03-004` (2 tx dong thoi -> 0 duyet cheo) | PASS |
| F03-005 delegated approval policy | `F03-005` (board/owner van bi SoD) | PASS |
| F03-006 CEO cannot bypass mandatory SoD | `F03-006` | PASS |
| F03-007 approval duplicate decision | `F03-007` | PASS |
| F03-008 different documents do not share SoD state | `F03-008` | PASS |
| F03-009 cross-tenant approval blocked | xem muc 5 (khong co khai niem tenant trong schema) | N/A |
| F03-010 historical requester remains protected | `F03-010` | PASS |
| (phu) policy theo loai chung tu | `F03-011` | PASS |
| (phu) audit khi tu choi | `F03-012` | PASS |

```
# tests 10  # pass 10  # fail 0
```

Khong hoi quy: `approval`, `approval-scope-order`, `phase4`, `gate4-order`,
`gate9-acceptance`, `ai-p0-correctness` => 42 tests, 42 PASS (sau khi cap nhat
`appr5` cho matrix v6.2).

## 5. Gioi han da biet

- Schema hien tai khong co khai niem `tenant` (khong co cot `tenant_id` o bat ky bang nao;
  pham vi duoc quan ly bang `resource_dept` + role). Case F03-009 "cross-tenant approval"
  duoc thay bang kiem tra pham vi phong ban qua `assertBusinessScope` o route
  (`src/routes/gov-min.js:/approvals/:id/decide`) — khong the viet test tenant khi schema
  khong co tenant.
- SoD o cap chung tu duoc bao dam boi transaction + row lock cua PostgreSQL. Khong dung
  mock DB: locking chi chung minh duoc tren DB that.
