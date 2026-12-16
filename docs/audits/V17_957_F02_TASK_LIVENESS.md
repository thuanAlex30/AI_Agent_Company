# V17.957 · F-02 (P1) · Task Assignment, Fallback & Orphan Recovery

## 1. Root cause (proven)

`backend/src/modules/ai/tasks.js` · `createTask()`:

```js
const status = (assignee_agent || assignee_user) ? 'assigned' : 'queued';
```

Trong khi `worker.js` chi lay task co executor:

```sql
SELECT id FROM ai_tasks WHERE status IN (...) AND assignee_agent IS NOT NULL ...
```

=> Task tao ra voi `status='queued'`, `assignee_agent = NULL`, `assignee_user = NULL`
KHONG BAO GIO duoc worker lay. Khong co han, khong co thong bao, khong co ai phat hien:
task ton tai mai mai o dang "dang cho" nhung khong co gi se den.

Duong tao task khong owner co that trong code:
- `order-playbook.js` · `step()`: moi buoc deu goi `createTask` KHONG truyen assignee;
  chi mot so buoc sau do moi `assignToHuman` (va `assignToHuman` tra task nguyen neu
  khong tim thay nguoi: `if (!fallback) return task;`).
- `orchestrator.js` · `handleAgentFinding`: `assignee_agent` chi duoc dat khi co agent hop le.
- `failover.js` · `reconcile`: dua task ve `queued` va xoa `assignee_agent`.

Do lai tren DB test `bizops_v1710_test` (truoc fix): **198 task `queued` khong co
`assignee_agent` lan `assignee_user`**, tat ca `source='plan'`.

## 2. Invariant

- **INV-03** Task liveness: task duoc tao phai co duong thuc thi hop le, hoac duoc
  chuyen sang trang thai cho nguoi xu ly CO THE QUAN SAT VA PHUC HOI.
- **INV-12** Recovery.

## 3. Implementation

### 3.1 Execution mode ro rang + hen gio o DB

`backend/src/db/migrations/023_task_assignment_lifecycle.postgres.sql`:

```sql
ALTER TABLE ai_tasks ADD COLUMN IF NOT EXISTS assignment_deadline_at TIMESTAMPTZ NULL;
ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_queued_needs_deadline CHECK (
  status <> 'queued' OR assignee_agent IS NOT NULL OR assignee_user IS NOT NULL
  OR assignment_deadline_at IS NOT NULL
);
```

Rang buoc o cap DB: khong duong code nao (ke ca SQL tay hay module tuong lai) tao duoc
task `queued` khong owner ma khong co hen gio. `createTask` tu dat hen gio
(`AI_TASK_ASSIGN_WAIT_MINUTES`, mac dinh 30) khi khong co owner; `assign()` xoa hen gio
khi da co owner.

Backfill trong migration chi dat hen gio cho task dang mo (khong doi owner, khong doi
trang thai) va co the chay lai (idempotent).

### 3.2 Reconciliation (idempotent, co dry-run)

`tasks.js` · `reconcileUnownedTasks(conn, { now, limit, dryRun })`:

1. Quet task dang mo khong owner va chua co fallback mo.
2. Thu giao cho nguoi phu hop trong phong ban (`workforce.pickAssignee`, cung logic voi
   playbook: chi nguoi active, dung phong ban, uu tien nguoi dang ranh).
3. Giao viec NGUYEN TU: `UPDATE ... WHERE id=? AND assignee_user IS NULL AND
   assignee_agent IS NULL` + event `ai_task_events`. Hai reconciler dong thoi khong giao
   hai lan.
4. Khong giao duoc => doi den het hen; qua hen => mo hang doi nguoi (`ai_fallback`) voi
   ly do ro rang + event audit.
5. `dryRun: true` => chi bao cao, khong ghi.

Chay trong nhip AI dinh ky (`scheduler.js` · `runAiTick` buoc `unowned`).

KHONG tu giao cho agent chi vi agent ton tai (giu chinh sach cu).

### 3.3 Mot hang doi nguoi cho mot task

`024_fallback_single_open.postgres.sql`:

```sql
CREATE UNIQUE INDEX uq_ai_fallback_one_open_per_task
  ON ai_fallback(task_id) WHERE task_id IS NOT NULL AND status IN ('open','taken_over');
```

Da kiem tra truoc khi tao index: khong task nao hien co > 1 dong open/taken_over.
`tasks.openFallbackOnce()` dung `ON CONFLICT ... DO NOTHING` (khong lam abort transaction
cua caller) va duoc dung boi worker, gateway, failover, SLA scan va reconciler.

## 4. Regression tests

`backend/tests/task-liveness.test.js` (PostgreSQL that):

| Case | Ket qua |
|---|---|
| F02-001 task created with valid agent | PASS |
| F02-002 task created with valid human | PASS |
| F02-003 no eligible agent (khong giao bua) | PASS |
| F02-004 no eligible human | PASS |
| F02-005 queued task without assignee (hen gio + DB CHECK chan) | PASS |
| F02-006 assignment timeout (qua hen => escalate) | PASS |
| F02-007 agent becomes inactive | PASS |
| F02-008 permission revoked / khong hieu luc | PASS |
| F02-010 reconciliation idempotency (3 lan => 1 fallback) | PASS |
| F02-011 concurrent assignment (khong giao 2 lan) | PASS |
| F02-012 legacy orphan recovery (dry-run khong ghi) | PASS |
| F02-015 tenant/department scope preserved | PASS |

`# tests 10  # pass 10  # fail 0`

Them: `exec2` trong `ai-hardening.test.js` duoc cap nhat vi no dua vao viec tao 2 fallback
mo cho cung 1 task (chinh la trang thai bat thuong ma F-02 loai bo); y dinh kiem tra
quyen takeover duoc giu bang task thu 2.

## 5. Gioi han da biet

- F02-009 (reconciliation retries), F02-013 (notification failure), F02-014 (escalation
  failure) duoc xu ly boi logic retry + `openFallbackOnce`; chua co test rieng cho vi
  notification backlog thuoc F-05.
- Task cu da co owner van duoc giu nguyen: khong tu giao lai task cu khi khong xac dinh
  duoc dung owner.
- Repair script tren du lieu that can xac nhan cua nguoi truoc khi chay (dry-run co san).
