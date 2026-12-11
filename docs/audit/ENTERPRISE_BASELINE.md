# Enterprise Baseline Audit

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Commit SHA:** `c89ec0323607933ca0f3e946245ab27f78a2b92b` (`main`, clean tree, in sync with `origin/main`)
- **Repo:** `thuanAlex30/AI_Agent_Company`
- **Status:** Complete for Phase 0 scope

---

## 1. Architecture overview

BizOps AI is an ERP + AI Agent platform with four deployable units plus PostgreSQL:

| Unit | Path | Stack |
|---|---|---|
| Backend API | `backend/` | Node 20/22, Express 4.19, `pg` 8.12 |
| Internal ERP | `frontend/` | React 18.3, Vite 5, Vitest + jsdom |
| Public Storefront | `storefront/` | React 18.3, Vite 5, React Router 6 |
| AI Agent Service | `agent_svc/` | Node, Express 4.19, `pg` 8.12, RAG over knowledge files |
| Database | migrations in `backend/src/db/migrations/` | PostgreSQL only (SQLite removed) |

Product version `11.1.0` (`VERSION`).

## 2. Existing capabilities (verified)

- 12 department modules + AI department skills.
- RBAC with department scope; contract files synced across `docs/contract`, `backend/docs/contract`, `agent_svc/docs/contract`.
- Auth with refresh-token rotation; security regression and RBAC suites exist.
- Order-to-cash on the storefront: products, cart, checkout, confirmation, 2-factor order lookup, idempotent order creation.
- Public AI chat with RAG source citations (agent service on port 3100).
- Concurrency suites: `tests/tx-concurrency.test.js`, `tests/race-concurrency.test.js`.
- Docker Compose deployment with Nginx; GitHub Actions CI (11 jobs).

## 3. Current CI state (audited job by job)

| Job | Postgres service | Runs migrate | Assessment |
|---|---|---|---|
| backend-postgres | yes | yes | OK |
| agent | yes | yes | OK |
| frontend | n/a | n/a | OK |
| storefront | n/a | n/a | OK |
| storefront-e2e | yes | yes | OK |
| storefront-browser-e2e | yes | yes | OK |
| pg-integration | yes | yes | OK |
| race-concurrency | **no** | yes | **Defect** |
| security-regression | **no** | yes | **Defect** |
| docker-smoke | n/a | n/a | OK |
| contract-sync | n/a | n/a | OK |

## 4. Test coverage snapshot

| Suite | Result (local, commit `c89ec03`) |
|---|---|
| backend `npm test` | 234/234 pass (baseline, before dependency upgrades) |
| backend race suite | 7/7 pass |
| backend security regression | 11/11 pass |
| backend RBAC | 7/7 pass |
| agent `npm test` | 41/41 pass |
| frontend `npm test` | 33/34 at baseline (1 load-related timeout), 34/34 after `testTimeout` fix |
| storefront build + bundle | PASS (68.4 kB gzip initial JS, limit 150 kB) |
| storefront browser E2E | 19/19 pass |
| storefront idempotency E2E | PASS (5 sends -> 1 order) |

## 5. Security state

- Secrets are validated fail-closed at startup (`backend/src/config.js`, `agent_svc/src/config.js`).
- `.env` files are gitignored; `.env.example` contains placeholders only.
- `agent_svc/.env` contains a placeholder-length `AGENT_INTERNAL_KEY` (13 chars) that the fail-closed guard correctly rejects; real keys live in `backend/.env` / root `.env`.
- Dependency advisories at baseline: `multer@1.4.5-lts.1` (DoS advisories), `csv-parse@5.6.0`, `node-cron@3.0.3 -> uuid@8.3.2`.
- Multer usage is narrow: memory storage, 2 MB limit, CSV filter, single route `POST /transactions/import-csv` guarded by `requirePerm('payments.write')`.
- `csv-parse` is used with `columns: true` on attacker-supplied CSV (vulnerable path is reachable).

## 6. Technical debt / known issues

| ID | Severity | Area | Issue |
|---|---|---|---|
| CI-01 | P1 | CI | `race-concurrency` and `security-regression` had no Postgres service, so migrations/tests could not run against a real database |
| FE-01 | P2 | Frontend tests | 5000 ms default timeout caused a load-related failure in `[U4] Finance: idempotency` when the whole suite runs in parallel |
| DEP-01 | P2 | Backend deps | `multer@1.x` unpatched |
| DEP-02 | P2 | Backend deps | `csv-parse@5.x` prototype-replacement advisory reachable through `columns` parsing |
| DEP-03 | P3 | Backend deps | `node-cron@3 -> uuid@8` advisory; not reachable (cron uses no `buf` argument; all DB ids are BIGSERIAL) |

## 7. Deployment state

- Docker Compose (postgres, backend, storefront via Nginx, agent), `docker-compose.test.yml` for tests.
- `docker-smoke` CI job builds images and verifies readiness through the proxy.
- No production environment credentials or infrastructure are available in this workspace, so production deployment remains **BLOCKED** pending owner-provided credentials.

## 8. Risks

1. Long backend suite (~24 min) makes feedback slow; parallelization is limited by shared database state.
2. No load-testing infrastructure has been executed yet; no performance claims are made.
3. The AI agent's model/embedding backend is external; availability depends on the configured provider.

## 9. Recommended priorities

1. Fix CI database provisioning (done: CI-01).
2. Remove test flakiness without skipping tests (done: FE-01).
3. Patch reachable dependency advisories (done: DEP-01, DEP-02; DEP-03 accepted with rationale).
4. Continue with Phase 1 acceptance evidence, then Phase 2 security review.
