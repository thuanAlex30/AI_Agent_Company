# TEST REPORT — AI_Agent_Company

Repo `thuanAlex30/AI_Agent_Company` · `main` @ `0b02896` · v`11.1.0` · 2026-12-10
Environment: Windows 10.0.26200 · Node v20.12.2 · PostgreSQL 18.6 (local) · Docker 29.9.2 (daemon not running).

Legend: **PASS** executed and green · **FAIL** executed and red · **NOT VERIFIED** could not be executed here (never marked PASS).

---

## 1. Backend

| Run | Command | Dialect | Result |
|---|---|---|---|
| Baseline (repo default env, PG) | `npm test` (`node scripts/run-tests.cjs`, 31 files) | PostgreSQL | **PASS** — 178 tests, 177 pass, 0 fail, 1 skip (`tx01 ... # SKIP TX-01 serialize is SQLite-only`) |
| SQLite dialect | `DB_DIALECT=sqlite DATABASE_PATH=... npm test` | SQLite | **PASS** — 178 tests, 177 pass, 0 fail, 1 skip |
| Static gates | `node scripts/verify.js` | n/a | **PASS** — `VERIFY: ALL PASS (899 asserts)` |
| Migration twice (SQLite) | `node src/db/migrate.js` ×2 on empty file | SQLite | **PASS** — second run "Skip (da apply)"; `tables=48 migrations=9 integrity=ok` |
| Migration twice (PG) | `node src/db/migrate.js` ×2 | PostgreSQL | **PASS** — idempotent (CI `pg-integration` job runs the same) |

Test files executed (31): approval, audit, auth-password, auth, dialect-regression, gate2-auth, gate3-deploy, gate4-order, gate5-inventory, gate6-money, gate8-ops, gate9-acceptance, hr, order-stock-debt, overview, p2p, payments, phase4, phase5, phase6, public-read, public-write, race-concurrency, rbac, reconcile, roi, scope-v2, security-regression, sla, test-bootstrap, tx-concurrency.

Representative tests by requirement:

| Requirement | Test |
|---|---|
| no oversell under concurrency | `tx02` (3 cases) |
| no overpayment under concurrency | `tx03` (2 cases) |
| idempotent retry | `tx04` (2 cases) |
| no double goods receipt | `g5-5` |
| combo stock reversal exactly once | `g5-1`, `g5-2` |
| order lifecycle 2 axes | `g4-7`, `g9-3`, `p403` |
| money invariants | `g6-1..g6-6`, `recon4` (`invariants.sql` 0 violations) |
| IDOR + dept scope | `sec01d..m`, `g9-6` |
| refresh reuse / CSRF / JWT | `auth3`, `g2-3`, `g2-4`, `g2-5`, `sec02`, `sec04` |
| webhook HMAC raw body | `p3b`, `p3c` |
| audit append-only + atomic | `audit2`, `gov01`, `p407`, `pgr06` |
| contract sync | `g8-7`, `p606` |
| PG/BIGINT/Boolean parity | `pgr01..pgr12`, `dialect-regression` |

## 2. Agent service (`agent_svc/`)

| Run | Command | Result |
|---|---|---|
| Unit/route tests | `npm test` | **PASS** — 32/32 |
| Chat evaluation | `node scripts/eval-chat.js` | **PASS 100/100** |
| Public-chat leak evaluation | `node scripts/eval-public-chat.js` | **PASS 50/50, leaks=0** |

## 3. ERP frontend (`frontend/`)

| Run | Command | Result |
|---|---|---|
| Build | `npm run build` | **PASS** — 47 modules, `index.js` 200.23 kB (gzip 60.71 kB) |
| Automated tests (added in this audit) | `npm test` (`vitest run`) | **PASS 23/23** in 4 files |

Coverage added: login success/failure/validation (3), App permission-based navigation, owner sees all 11 tabs, scope display, logout, `auth:expired`, version from `/api/health`, `canSeeTab` (8), API client CSRF/refresh/retry/403/no-retry (6), tab loading/error/empty/CRUD/validation (6).
Known harmless warnings: React `act(...)` notices for the async boot effect; assertions are unaffected.
Not covered: real browser rendering, responsive layout of the ERP (no browser E2E for ERP) → **NOT VERIFIED**.

## 4. Storefront (`storefront/`)

| Run | Command | Result |
|---|---|---|
| Build | `npm run build` | **PASS** |
| Bundle budget | `node scripts/check-bundle.cjs` | **PASS** — entry 121.1 kB gzip (<=150), total 183.1 kB (<=400) |
| UI/responsive/a11y | `node scripts/ui-check.cjs http://127.0.0.1:5174` | **PASS** after fix (before: FAIL, 2 overflow) — 35 views, 0 overflow, h1=1 on all pages, no unlabeled controls, no token in URL/localStorage |
| E2E idempotency | `node scripts/e2e-idempotency.cjs http://127.0.0.1:3000` | **PASS** — 5 sends → 1 order (`DHW-SPVP4EFW-4`), lookup OK |
| Browser E2E | `node scripts/e2e-browser.cjs http://127.0.0.1:5174` | **PASS 19/19** — API proxy, checkout, confirmation, lookup, wrong lookup → 404, idempotency, no console errors |

E2E was run against a live PostgreSQL-backed backend started with the CI-equivalent test environment.

## 5. DevOps / deploy

| Run | Command | Result |
|---|---|---|
| Compose file valid | `docker compose config --quiet` | **PASS** |
| Image build | `docker compose build backend` | **NOT VERIFIED** — `failed to connect to the docker API ... dockerDesktopLinuxEngine` (daemon not running) |
| Compose smoke (`up`) | `docker compose up -d` | **NOT VERIFIED** — same reason |
| Backup | `pg_dump -Fc bizops -> bizops.dump` | **PASS** (574,500 bytes) |
| Restore drill | `pg_restore` into `bizops_restore_drill` + checks | **PASS** — 51 tables, 457 users, 633 orders; drill DB dropped after check |
| GitHub Actions run | live CI | **NOT VERIFIED** — `gh` CLI not installed here; local reproduction of the CI failure confirms the root cause and the fix |

Markdown audit reports for docker images/smoke are therefore intentionally left as NOT VERIFIED rather than PASS.

## 6. Cross-system flows

| Flow | Coverage | Result |
|---|---|---|
| 1. Customer order: Storefront → Order → Inventory → Shipment → Debt → Payment → Lookup | `public-write`, `gate4`, `gate9`, browser E2E | **PASS** |
| 2. Internal order: Sales → Approval → Supply → Finance → CEO dashboard | `approval`, `payments`, `overview` | **PASS** |
| 3. Purchase: PO → Receipt → Inventory → Payable → Payment | `p2p`, `gate9` | **PASS** |
| 4. CSKH: Public chat → Agent → KB → Lookup → Ticket | agent tests + eval | **PASS** |
| 5. HR: Employee → Department → Permission → Audit | `hr`, `scope-v2` | **PASS** |
| 6. Security: Login → Access → Refresh → Permission → Scope → Logout | `auth`, `gate2`, `security-regression` | **PASS** |

Invalid input, unauthorized (401), forbidden (403), not-found (404), duplicate request, concurrent request, rollback and DB-failure paths are each covered by the backend suites listed above (e.g. `p2d`, `p401`, `sec01`, `p403`, `tx02..tx04`, `gov01`, `g6-4`).

## 7. Totals

| Suite | Result |
|---|---|
| Backend PG | **PASS** 177/178 (1 skip by design) |
| Backend SQLite | **PASS** 177/178 (1 skip by design) |
| verify.js | **PASS** 899 |
| Agent tests | **PASS** 32 |
| Agent evals | **PASS** 100 + 50 (0 leaks) |
| ERP frontend build | **PASS** |
| ERP frontend tests | **PASS** 23 |
| Storefront build + budget | **PASS** |
| Storefront UI check | **PASS** |
| Storefront E2E (API) | **PASS** |
| Storefront E2E (browser) | **PASS** 19 |
| Docker build/smoke | **NOT VERIFIED** |
| GitHub Actions live run | **NOT VERIFIED** |
