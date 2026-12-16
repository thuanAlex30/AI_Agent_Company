# V17.957 · F-09 (P2→P1) · Event Versioning & Contract Integrity

## 1. Root cause (proven)

`backend/src/modules/ai/orchestrator.js`:

```js
async function emitEvent({ event_type, entity_type, entity_id, dept_code, payload, dedupe_key, conn, required }) {
  const r = await c.run(
    'INSERT INTO ai_events(event_type,entity_type,entity_id,dept_code,payload,dedupe_key) VALUES(?,?,?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING', ...);
```

Va consumer:

```js
async function handleEvent(ev) {
  if (ev.event_type === 'agent_finding') return handleAgentFinding(ev);
  ...
}
```

Khac phuc:

1. **Khong co `event_version`.** Event sinh boi phien ban code cu va moi duoc doi xu
   ly giong het nhau. Khi payload doi hinh dang (them/bot truong), consumer cu doc
   sai du lieu ma khong co bat ky tin hieu nao.
2. **Khong co `correlation_id` / `aggregate_version`.** Khong luan hoi duoc mot event
   ve request/aggregate goc, va consumer khong the tu choi event den tre (out-of-order)
   vi khong biet phien ban cua aggregate.
3. **Xu ly mu.** `handleEvent` khong kiem tra contract: event la hoac hong van duoc
   xu ly, va `runOnce` luon goi `finishEvent(ok:true)` sau khi `handleEvent` tra ve
   binh thuong => event khong xu ly duoc bi danh dau `done` va bien mat.

## 2. Invariant

- **INV-08** Event ordering: event cu khong duoc ghi de state moi hon.
- **INV-07** Event durability: event khong duoc mat do xu ly sai.
- **INV-12** Recovery.

## 3. Implementation

### 3.1 Migration `025_event_envelope_alerts.postgres.sql`

```sql
ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS event_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS correlation_id TEXT NULL;
ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS aggregate_version INTEGER NULL;
```

`NOT NULL DEFAULT 1` => toan bo event lich su tro thanh version 1 (backfill an toan,
khong can UPDATE rieng, khong khoa bang lau).

### 3.2 `event-integrity.js`

- `EVENT_VERSION = 1` — version hien tai.
- `envelope({...})`: chuan hoa truoc khi ghi; **nem loi** neu thieu `event_type`
  hoac `event_version` khong phai so nguyen >= 1. Ghi `dedupe_key` mac dinh on dinh.
- `validateEvent(ev, { supported, minSupported })`:
  - thieu `event_type` → `dead_letter`;
  - version < 1 / khong phai so nguyen → `dead_letter`;
  - version > supported → `defer` (KHONG xu ly mu, KHONG bo im lang);
  - else `ok`.

### 3.3 Tich hop

- `emitEvent()`: dung `envelope()` roi ghi them `event_version`, `correlation_id`,
  `aggregate_version`. Giu nguyen ngu nghia `required` (event bat buoc trong tx =>
  rollback nghiep vu neu ghi that bai).
- `handleEvent()`: kiem tra contract o dau vao.
  - `defer` → tra event ve `pending` kem `last_error`, giu lai de xu ly sau khi nang cap.
  - `dead_letter` → dat `status='dead'` kem ly do, khong xu ly mu.
- `runOnce()`: khong goi `finishEvent(ok:true)` khi event da bi defer/dead-letter
  (trang thai da duoc `handleEvent` dat).

## 4. Regression tests

`backend/tests/event-observability.test.js`

| ID | Test | Ket qua |
|---|---|---|
| F09-001 | event hien tai hop le | PASS |
| F09-002 | legacy event thieu version => coi nhu v1 | PASS |
| F09-003 | version la => defer | PASS |
| F09-004 | payload khong hop le / version sai => dead_letter | PASS |
| F09-005 | envelope luon co version + correlation khi ghi | PASS |
| F09-006 | producer tu choi version khong hop le | PASS |
| F09-007 | duplicate event khong tao ban ghi thu 2 | PASS |
| F09-008 | aggregate_version duoc luu de xu ly out-of-order | PASS |
| F09-009 | event version la khi xu ly => khong `done`, khong mat event | PASS |

```
# tests 9  # pass 9  # fail 0
```

Suites phu thuoc (orchestrator/worker/order flow): `ai-hardening`, `ai-p0-correctness`,
`ai-order-flow` => `# tests 31 # pass 31 # fail 0`.

## 5. Remaining risk

- Chua co bang contract theo tung `event_type` (JSON Schema) de validate payload
  theo version; hien tai validate o muc envelope + version.
- Event version 2 chua ton tai; khi co, `validateEvent({supported})` phai duoc nang cap
  cung luc voi consumer.
