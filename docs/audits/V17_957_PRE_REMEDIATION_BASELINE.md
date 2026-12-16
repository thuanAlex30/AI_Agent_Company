# V17.957 — PRE-REMEDIATION BASELINE

**Ngay:** 2026-12-16 · **Nhanh:** `main` · **Repo:** `thuanAlex30/AI_Agent_Company` · **Workspace:** `D:\Du_An_2026`

## 1. Git

| Muc | Gia tri |
|---|---|
| HEAD | `2e38c96af88d375b9b155c6823e46f9cfbeab611` (`v17.956`) |
| origin/main | `2e38c96af88d375b9b155c6823e46f9cfbeab611` (bang HEAD) |
| Branch | `main` |
| Working tree | SACH (khong co thay doi chua commit, khong co file untracked) |
| Lich su gan nhat | `2e38c96 v17.956`, `687ef9c v17.95`, `a8fffea v17.9`, `ae96e00 v17.6` |

Khong tao branch, khong commit, khong push trong phien nay.

## 2. Tai lieu audit da co

7 tai lieu V17.9 da duoc commit trong `2e38c96`:
`V17_9_CORE_ARCHITECTURE`, `V17_9_DOMAIN_INVARIANTS`, `V17_9_TRUST_BOUNDARIES`,
`V17_9_DATA_CONSISTENCY`, `V17_9_EVENT_INTEGRITY`, `V17_9_AI_AGENT_BOUNDARIES`,
`V17_9_ARCHITECTURAL_RISKS`.

Ghi chu: ban V17.95 va V17.956 khong co bao cao rieng trong repo; `2e38c96` la commit
dau tien dua bo V17.9 vao git.

## 3. Moi truong

| Muc | Gia tri |
|---|---|
| PostgreSQL | 18.6 (Windows server, `postgresql-x64-18` running) |
| DB dang dung khi test | `bizops_v1710_test` (DB test rieng, KHONG phai `bizops`) |
| Cac DB ton tai | `bizops`, `bizops_dr_restore`, `bizops_test`, `bizops_v1710_fresh`, `bizops_v1710_test`, `postgres` |
| Node | xem log baseline |
| Test runner | `backend/scripts/run-tests.cjs` (node --test, concurrency=1) |
| So test file | 64 trong `backend/tests` |

## 4. Trang thai du lieu quan sat TRUOC khi sua

Do bang probe chi doc tren `bizops_v1710_test` (2026-12-16):

```
TASKS: queued=198 escalated=57 assigned=47 cancelled=38
ORPHAN_QUEUED (queued + khong agent + khong user): 198
ORPHAN_QUEUED_OLD_1H: 140
ORPHAN_WITH_OPEN_FALLBACK: 0
ORPHAN_BY_SOURCE: plan=198
AI_FALLBACK: 63 (open/taken_over: 63)
FALLBACK_WITHOUT_TASK: 1
EVENTS: pending=25 done=193
EVENT_OLDEST_PENDING: 9 phut
APPROVALS: approved=51 rejected=13 pending=33
APPROVAL_DOCS_MULTI_REQUESTER: 0
EXPIRED_LEASES_STILL_CLAIMED: 0
PENDING_APPROVALS_WITHOUT_SCOPE: 0
SNAPSHOTS: 17 dong, 118552 bytes
```

**Ket luan tu du lieu:** F-02 ton tai va nang hon con so 154 trong V17.9 (hien 198, tang theo moi plan moi).
F-01/F-03 la loi logic (khong de lai dau vet trong DB tinh) nen khong the dem bang truy van.

## 5. Findings can xu ly

| ID | Muc | Van de | File lien quan chinh |
|---|---|---|---|
| F-01 | HIGH | Worker het lease ghi de claim cua worker moi (khong fencing) | `modules/ai/worker.js` |
| F-02 | HIGH | Task `queued` khong assignee, khong fallback => treo vinh vien | `modules/ai/order-playbook.js`, `worker.js`, `orchestrator.js` |
| F-03 | HIGH | SoD kiem theo dong approval, khong theo chung tu | `modules/governance/approvals.js` |
| F-04 | MEDIUM | `resource_dept` thieu cho 267/1544 ban ghi nghiep vu | `common/scope.js`, migrations |
| F-05 | MEDIUM | Backlog `ai_events` khong canh bao theo tuoi | `modules/ai/orchestrator.js` |
| F-06 | MEDIUM | Lease khong duoc gia han khi task dang chay | `modules/ai/worker.js` |
| F-07 | LOW | `x-user-code` dev header | `common/auth.js` |
| F-08 | LOW | `ai_context_snapshots` ghi ma khong ai doc | `modules/ai/context.js` |
| F-09 | LOW | `TICKET_FLOW` trung lap backend/agent_svc | `modules/helpdesk/service.js`, `agent_svc/src/brain/helpdesk.js` |
| AI-01 | LOW | `selfRequested` khong duoc caller truyen => nhanh SoD cua policy khong chay | `modules/ai/policy.js`, `gateway.js` |
| AI-02 | MEDIUM | `kb_chunks` khong bi xoa/thu hoi khi tai lieu nguon mat | `agent_svc/scripts/ingest-knowledge.js`, `agent_svc/src/rag.js` |
| AI-03 | LOW | Payload event khong co `event_version` | `modules/ai/orchestrator.js` |

## 6. Test hien co lien quan truc tiep

| File test | Lien quan |
|---|---|
| `ai-hardening.test.js` | `exec1` claim nguyen tu + `reclaimExpiredLeases` |
| `ai-p0-correctness.test.js` | `p1-3` executor identity khi assignee khong con active |
| `approval.test.js` | `appr1` tu duyet bi chan (theo 1 dong), `appr4` contract can ceo+legal |
| `approval-scope-order.test.js` | scope cua approval theo don |
| `race-concurrency.test.js`, `tx-concurrency.test.js` | transaction/race, PostgreSQL that |
| `scope-v2.test.js`, `scope-guard.test.js` | pham vi phong ban |
| `security-regression.test.js`, `rbac-negative.test.js` | phan quyen |

## 7. Baseline test suite

Lenh: `cd backend; npm test` (node --test --test-concurrency=1, 64 file, PostgreSQL that).

Ket qua: xem `V17_957_TEST_MATRIX.md` §Baseline (duoc dien sau khi lan chay hoan tat).
