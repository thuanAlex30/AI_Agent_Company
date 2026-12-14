# FULL SYSTEM AUDIT — AI_Agent_Company (BizOps AI)

- **Repo:** `https://github.com/thuanAlex30/AI_Agent_Company`
- **Branch / HEAD:** `main` @ `0b02896` (phase 9: lifecycle acceptance)
- **Version:** `11.1.0` (single source: file `VERSION`)
- **Platform:** Windows 10.0.26200, Node v20.12.2, PostgreSQL 18.6 (local), Docker 29.9.2 (daemon **not running** during audit)
- **Audit date:** 2026-12-10

---

## 1. Repository map

| Area | Path | Stack | Role |
|---|---|---|---|
| Backend / ERP API | `backend/` | Express 4, Node 20, better-sqlite3 + pg | Auth, RBAC, department scope, sales, supply, finance, HR, IT, QA, approvals, audit |
| ERP UI | `frontend/` | React 18 + Vite 5 | 11 tabs: CEO, Sales, Finance, Ops, CSKH, Marketing, HR, IT, Legal, QA, Product |
| Storefront | `storefront/` | React 18 + Vite 5 | Public catalog, product detail, cart, checkout, confirm, lookup, support, chat widget |
| Agent service | `agent_svc/` | Express, rule engine + RAG | Public chat, internal chat, 12 skills, guardrails |
| Contracts | `docs/contract/`, `backend/docs/contract/`, `agent_svc/docs/contract/` | OpenAPI + RBAC/ownership/state machine/approval matrix | 3 copies, must be byte-identical |
| Docs / ADR | `docs/`, `docs/adr/` | Markdown | BRD, architecture, DB, API, security, test plan |
| Deploy | `docker-compose.yml`, `*/Dockerfile`, `docs/deploy/` | Docker, nginx | postgres, migrate, backend, agent, frontend, storefront, backup |
| CI | `.github/workflows/ci.yml` | GitHub Actions | backend SQLite + PG, agent, frontend, storefront, 2 E2E jobs, pg-integration, docker |

Tracked files: 466. `archive/legacy-root-app/` is a legacy copy (version `0.1.0`) kept for history and is NOT part of the running system.

> v15.3: `archive/` has been removed from main; recover it with tag `legacy-snapshot-v15.2`.

## 2. Request path (representative)

```
UI (frontend/ storefront/)
  -> API client (frontend/src/api.js: CSRF + refresh queue; storefront/src/services/http.js: timeout/retry/cache)
  -> Express router (backend/src/<module>/routes.js)
  -> auth middleware (JWT/cookie session, auth_version check)
  -> requirePerm(permission)          <- RBAC, fail-closed
  -> requireScoped / assertBusinessScope( resource_dept )  <- department scope, fail-closed
  -> service layer (business rules, state machine, transactions)
  -> db.js (DIALECT: sqlite | pg, params normalized per dialect, tx with mutex / row locks)
  -> writeAudit (same transaction, append-only audit_log)
  -> response { ok: true, data } | { ok: false, error: { code, message } }
```

## 3. Ownership / access matrix (summary)

| Domain | Owner module | Read scope | Write scope |
|---|---|---|---|
| Orders, shipments, debts | `sales/` | dept of order (+ block relations) | sales dept, manager+, approval for large orders |
| Stock, PO, receipt | `supply/` | warehouse dept | warehouse + manager approval |
| Payments, receivables, expenses | `finance/` | finance dept (+ CEO/owner) | accountant/finance |
| Employees, attendance, payroll | `hr/` | hr dept, self | hr |
| Tickets, chat, ratings | `cskh/` | cskh dept | cskh |
| Audit log | `audit/` | scoped by dept | append-only (no UPDATE/DELETE, enforced by trigger) |

Department scope is resolved server-side from `resource_dept`; a user without a department gets **no** business rows (fail-closed) — covered by `sec01j`, `sec01k`, `sec01l`.

## 4. Business flows audited

1. **O2C (order-to-cash)** — storefront order → customer → order → stock move → shipment → receivable → payment → lookup. Covered by `gate4-order`, `gate9-acceptance`, `public-write`.
2. **Internal order management** — create → approval → supply → finance → CEO dashboard. Covered by `approval`, `payments`.
3. **P2P (procure-to-pay)** — PO → approval → goods receipt → stock in → payable → payment. Covered by `p2p`, `gate9`.
4. **CSKH** — public chat → agent → knowledge base → order lookup → ticket. Covered by agent tests + `public-read/public-write`.
5. **HR** — employee → department → permission → audit. Covered by `hr`.
6. **Security** — login → access → refresh rotation → permission → dept scope → logout. Covered by `auth`, `gate2-auth`, `security-regression`.

## 5. Architecture findings

- Two independent order axes (`fulfillment_status`, `payment_status`) are enforced; a fully paid order before delivery stays `fulfillment_status = approved`. Verified by `g4-7` (migration parity) and `g9-3`.
- Money/stock mutations run inside a single transaction together with `writeAudit`; a failing audit insert rolls the business mutation back (`gov01`, `p407`).
- SQLite serializes writes through an `AsyncLocalStorage` mutex; PostgreSQL relies on row locks. Oversell/overpay are tested under concurrency (`tx02`, `tx03`) on both dialects.
- Idempotency is enforced by unique keys in DB (not in memory) for storefront orders, internal payments and webhook deliveries (`tx04`, `p3b`, `p2c`).
- The three contract copies are identical (checked by a runtime test `g8-7` / `p606` and by `verify.js`), not just by convention.

## 6. Contract / version consistency

- `VERSION` = `11.1.0`; `backend`, `frontend`, `storefront`, `agent_svc` package.json = `11.1.0`; OpenAPI `info.version` = `11.1.0`.
- `config.APP_VERSION` reads `VERSION` (repo root) and `/api/health` + `/api/ready` return it (`p506`, `p605`, `g8-4`).
- `docker-compose.yml` still has `APP_VERSION=${APP_VERSION:-11.1.0}` as an **override default** for the container env. It is currently equal to `VERSION`, so nothing is inconsistent today, but it is a duplicated literal: if `VERSION` is bumped and compose is not, the container would report the old number. Recorded as **P3** in `BUG_REPORT.md`.

## 7. Baseline results (Phase A)

| Suite | Command | Result |
|---|---|---|
| Backend (PG dialect, default env) | `npm test` in `backend/` | **178 tests, 177 pass, 0 fail, 1 skip** (TX-01 SQLite-only test skipped on PG by design) |
| Backend (SQLite dialect) | `DB_DIALECT=sqlite DATABASE_PATH=... npm test` | **178 tests, 177 pass, 0 fail, 1 skip** |
| Backend gates | `node scripts/verify.js` | **ALL PASS (899 asserts)** |
| Agent tests | `npm test` in `agent_svc/` | **32/32 pass** |
| Agent chat eval | `node scripts/eval-chat.js` | **PASS 100/100** |
| Agent public eval | `node scripts/eval-public-chat.js` | **PASS 50/50, leaks=0** |
| ERP frontend build | `npm run build` in `frontend/` | **PASS** (47 modules, 200 kB JS) |
| ERP frontend tests | `npm test` in `frontend/` | **PASS 23/23** (added in this audit — previously *none existed*) |
| Storefront build | `npm run build` in `storefront/` | **PASS** |
| Storefront bundle budget | `node scripts/check-bundle.cjs` | **PASS** entry 121.1 kB gzip (<=150), total 183.1 kB (<=400) |
| Storefront E2E idempotency | `node scripts/e2e-idempotency.cjs http://127.0.0.1:3000` | **PASS** (5 sends → 1 order) |
| Storefront browser E2E | `node scripts/e2e-browser.cjs http://127.0.0.1:5174` | **PASS 19/19** |
| Storefront UI check | `node scripts/ui-check.cjs` | **PASS** (was FAIL: 2 horizontal overflow) |
| Docker compose config | `docker compose config` | **PASS** (valid) |
| Docker build / smoke | `docker compose build/up` | **NOT VERIFIED** — Docker daemon not running on this machine |
| Backup / restore drill | `pg_dump -Fc` → `pg_restore` into `bizops_restore_drill` | **PASS** (51 tables, 457 users, 633 orders restored) |

## 8. Coverage gaps recorded

- No browser E2E for the **ERP frontend** (only storefront has browser E2E). ERP has jsdom component tests after this audit.
- `docker compose up` smoke and image build could not run here (daemon down).
- GitHub Actions runs could not be inspected from this machine (`gh` CLI not installed); CI fixes were validated by reproducing the failure mode locally (`config.js` throw) and by running the same commands the workflows run.

## 9. Conclusion

The codebase is in a genuinely healthy state: all executable suites pass on **both** database dialects, contracts are in sync, money/stock invariants are protected by transaction + lock + idempotency tests, and the security regression suite (IDOR, dept scope, CSRF, refresh reuse, JWT alg) passes. The defects found in this audit were concentrated in the **storefront error handling** (silently converting network failures into "out of stock / zero price"), the **CI E2E environment**, one **responsive overflow**, and a **missing ERP frontend test layer**; all were fixed and re-verified. See `BUG_REPORT.md`, `FIX_LOG.md`, `TEST_REPORT.md`, `PRODUCTION_READINESS.md`.
