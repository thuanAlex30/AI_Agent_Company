# V17.957 · F-05 (P1/P2) · Event Backlog Observability & Alerting

## 1. Root cause (proven)

`backend/src/modules/ai/orchestrator.js` · `queueStatus()` chi tra ve tong so:

```js
const pending = await c.get("SELECT COUNT(*) c, MIN(created_at) oldest FROM ai_events WHERE status='pending'")
```

He qua do duoc:

1. **Khong phan biet loai event.** Mot event `order_created` (SLA phut) va mot event
   ghi nhan context (SLA gio) bi dem chung, nen khong the dat nguong co nghia.
2. **Khong co canh bao.** `finishEvent()` chi dat `status='dead'` va chen mot dong
   `ai_fallback`; khong ai duoc thong bao, event chet nam im trong bang.
3. **Khong co lag theo consumer.** `processing` chi la con so, khong co tuoi event
   dang xu ly, khong co retry count, khong co tenant/dept context.
4. **Khong co dedupe / auto-resolve.** Neu them canh bao tho se spam moi vong tick.

Do lai tren DB test `bizops_v1710_test` truoc fix: `queueStatus()` khong co truong
`by_type`, `breaching`, `alerts`; bang canh bao khong ton tai.

## 2. Invariant

- **INV-07** Event durability: event da commit phai duoc xu ly lai sau loi.
- **INV-12** Recovery: moi failure quan trong phai phat hien duoc.

## 3. Implementation

### 3.1 Migration `025_event_envelope_alerts.postgres.sql`

```sql
CREATE INDEX IF NOT EXISTS idx_ai_events_pending_age
  ON ai_events(created_at) WHERE status IN ('pending', 'processing');

CREATE TABLE IF NOT EXISTS ai_alerts ( ... alert_key, source, severity, status,
  event_type, dept_code, age_sec, retry_count, detail JSONB, occurrences,
  first_seen_at, last_seen_at, resolved_at ... );
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_alerts_open ON ai_alerts(alert_key) WHERE status='open';
```

`uq_ai_alerts_open` la co che chong spam o tang DATABASE, khong phu thuoc code.

### 3.2 `backend/src/modules/ai/event-integrity.js`

- `measureBacklog()`: nhom theo `event_type`, do `age_sec` cua event cu nhat con
  `pending|processing`, `max_attempts`, va so sanh voi SLA rieng cua loai event.
- `slaMinutes()` / `slaFor()`: SLA cau hinh qua `AI_EVENT_SLA_MINUTES`
  (`{"default":60,"order_created":15}`) — **khong** dung mot nguong cho tat ca.
- `raiseBacklogAlerts()`:
  - key on dinh `event_backlog:<kind>:<event_type>` (kind = `dead` | `backlog_age`);
  - `INSERT ... ON CONFLICT (alert_key) WHERE status='open' DO UPDATE occurrences+1`;
  - severity: `urgent` khi dead-letter, `high` khi vuot 2x SLA, con lai `normal`;
  - `detail` chi chua so lieu van hanh + `owner_service` + `trace`, KHONG chua payload
    nghiep vu, secret hay du lieu ca nhan;
  - tu dong `resolved` cac canh bao khong con van de (idempotent, chay lai an toan).
- `openAlerts()`: danh sach canh bao dang mo, sap theo severity.

### 3.3 Tich hop

- `runOnce()`: sau moi vong goi `raiseBacklogAlerts(db)`; tra `alerts` trong ket qua.
- `queueStatus()`: bo sung `events.by_type`, `events.breaching`, `alerts[]` cho
  `/api/ready` va control-tower. Loi bang chua migrate khong lam hong readiness.

## 4. Regression tests

`backend/tests/event-observability.test.js`

| ID | Test | Ket qua |
|---|---|---|
| F05-001 | pending event age do dung theo loai | PASS |
| F05-002 | vuot SLA => breaching + canh bao open | PASS |
| F05-003 | dedupe: 3 lan raise => 1 ban ghi open, occurrences>=3 | PASS |
| F05-004 | event lap loi => retry_count = max_attempts | PASS |
| F05-005 | dead-letter => severity urgent | PASS |
| F05-006 | consumer khong xu ly => queueStatus lo ra breaching | PASS |
| F05-007 | backlog xuong nguong => canh bao tu resolved | PASS |
| F05-008 | replay cung dedupe_key khong tao side effect trung | PASS |
| F05-009 | canh bao co context van hanh, khong co payload nghiep vu | PASS |

```
# tests 9  # pass 9  # fail 0
```

## 5. Remaining risk

- SLA dang cau hinh qua ENV; chua co bang cau hinh SLA theo tenant trong DB.
- Canh bao chua day sang kenh ngoai (email/Slack): moi ghi trong `ai_alerts` va
  hien thi qua control-tower/readiness. Do la pham vi notification, khong phai
  event integrity.
