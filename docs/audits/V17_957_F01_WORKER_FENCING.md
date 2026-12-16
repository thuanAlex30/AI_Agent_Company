# V17.957 · F-01 (P1) · Worker Fencing Token & Lease Ownership

## 1. Root cause (proven, not assumed)

`backend/src/modules/ai/worker.js` (V17.956) ghi trang thai task bang `UPDATE ... WHERE id=?`
voi dieu kien duy nhat la `id`. Worker identity (`claimed_by = host:pid`) chi duoc dung o
buoc claim dau, khong duoc dung lai o bat ky buoc ghi nao sau do.

Vi vay: worker A giu claim -> lease `claim_expires_at` het han -> worker B claim lai
(`claimed_by`/`claim_expires_at` doi) -> A van release/heartbeat/complete binh thuong,
xoa claim cua B.

Tai hien bang probe tren PostgreSQL test DB (`bizops_v1710_test`), truoc fix:

```
A claimed_by = Bravo:25856
B claimed_by = Bravo:25856
BEFORE A write: {"claimed_by":"Bravo:25856","claim_expires_at":"2026-12-16T13:53:23.441Z","status":"assigned"}
AFTER  A write: {"claimed_by":null,"claim_expires_at":null,"status":"assigned"}
FENCING THIEU: A da ghi de claim cua B
```

`claimed_by` mot minh khong du: identity `host:pid` co the duoc tai su dung (pid reuse,
cung host), nen khong co token tang don dieu thi khong phan biet duoc "chu claim cu" va
"chu claim moi".

## 2. Invariant duoc bao ve

- **INV-01** Worker ownership: chi chu claim hop le duoc cap nhat task.
- **INV-02** Fencing: token cu khong ghi de duoc trang thai do chu moi tao.

Enforcement: `claim_generation` tang don dieu moi lan claim / reclaim; moi ghi deu kem
`AND claimed_by=? AND claim_generation=?`.

## 3. Implementation

`backend/src/db/migrations/022_claim_fencing.postgres.sql`

```sql
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS claim_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS lease_heartbeat_at TIMESTAMPTZ NULL;
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS stale_attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_ai_tasks_lease ON ai_tasks(claim_expires_at) WHERE claim_expires_at IS NOT NULL;
UPDATE ai_tasks SET claim_generation = 1 WHERE claimed_by IS NOT NULL AND claim_generation = 0;
```

`backend/src/modules/ai/worker.js`:

| Ham | Vai tro |
|---|---|
| `fenceOf(task)` | rut ra `{owner, generation}` tu task da claim |
| `fencedRun(task, sql, params)` | UPDATE kem `AND claimed_by=? AND claim_generation=?` |
| `stillOwner(task)` | doc lai DB ngay truoc side effect (khong tin object trong bo nho) |
| `fencedTransition(task, to, opts)` | `SELECT ... FOR UPDATE` + kiem tra fence truoc khi qua state machine |
| `claimTask(id)` | `claim_generation = COALESCE(claim_generation,0)+1` trong cung cau lenh claim |
| `heartbeat(task)` | gia han lease co fence + dong ho DB |
| `releaseClaim(id, task)` | nha claim co fence |
| `noteFailure(task, ...)` | retry/escalate co fence; claim chi duoc nha sau transition |
| `markStale(task, what)` | ghi nhan `stale_attempts` + log, khong doi state |
| `runTask(task)` | `stillOwner` truoc `gateway.execute`; `fencedTransition` cho `in_progress`, `verification_pending`, `completed` |

## 4. Proof (sau fix)

Cung probe, chay lai qua duong code that (`releaseClaim`, `heartbeat`, `runTask`):

```
A claimed_by = Bravo:13868 gen = 1
B claimed_by = Bravo:13868 gen = 2
BEFORE A writes: {"claimed_by":"Bravo:13868","claim_expires_at":"2026-12-16T13:54:19.243Z","status":"assigned","claim_generation":2}
AFTER  A writes: {"claimed_by":"Bravo:13868","claim_expires_at":"2026-12-16T13:54:19.243Z","status":"assigned","claim_generation":2}
releaseClaim(A) = false | heartbeat(A) = false | complete(A) blocked = true
FENCING OK: A khong ghi de duoc claim cua B
```

## 5. Regression tests

`backend/tests/worker-fencing.test.js` (PostgreSQL that, khong mock DB):

| Case | Test |
|---|---|
| F01-001 A claims task | `F01-001/002/003` |
| F01-002 A lease expires | `F01-001/002/003` |
| F01-003 B reclaims task | `F01-001/002/003` |
| F01-004 A attempts completion | `F01-004/005/006/007` |
| F01-005 A attempts failure | `F01-004/005/006/007` |
| F01-006 A attempts release | `F01-004/005/006/007` |
| F01-007 A attempts heartbeat | `F01-004/005/006/007` |
| F01-008 B successfully completes | `F01-008` |
| F01-009 stale worker cannot emit success event | `F01-009` |
| F01-011 heartbeat extends valid lease | `F01-011/012` |
| F01-012 expired worker cannot renew | `F01-011/012` |
| F01-013 worker crash and recovery | `F01-013 / F06-008` |
| F01-014 multiple workers race to claim | `F01-014` (8 worker dong thoi -> dung 1 thang) |
| F01-015 fencing generation is monotonic | `F01-015` (1, 2, 3 qua release/retry) |

- F01-010 (duplicate external action): gateway da co idempotency key on dinh
  `task:<id>:<tool>` va `runTask` khong goi lai tool khi da co `ai_actions` executed
  (crash recovery), nen khong co duong tao side effect trung tu worker cu.
- F01-005/006/007 duoc kiem tra truc tiep qua `noteFailure`, `releaseClaim`, `heartbeat`.

Ket qua:

```
# tests 10  # pass 10  # fail 0
```

Khong hoi quy: `ai-hardening`, `ai-p0-correctness`, `ai-order-flow`, `approval`
-> `# tests 36  # pass 36  # fail 0`.

## 6. Trang thai

**FIXED** — nguyen nhan goc da xac dinh, probe tai hien truoc fix, implementation da sua,
regression test PASS tren PostgreSQL, cac suite AI/approval lien quan van PASS.

Gioi han da biet: fencing bao ve duong ghi cua worker trong DB. No khong the thu hoi
mot side effect da gui ra he thong ngoai; phan do duoc chan o (a) `stillOwner` truoc
`gateway.execute`, (b) idempotency key cua gateway, (c) outbox giao dich.
