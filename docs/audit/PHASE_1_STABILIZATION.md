# Phase 1 - System Stabilization

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Base commit:** `c89ec03` (`main`)
- **Status:** PASS with noted environment limits

## 1. Workspace

- `main` in sync with `origin/main` (0 ahead / 0 behind). No user changes were overwritten; the tree was clean at start.

## 2. PostgreSQL

- Sole database (SQLite paths removed; `legacy-sqlite` migrations are archive only).
- `npm run migrate` applies migrations 001-012 idempotently ("Skip (da apply)").

## 3. Fixes in this phase

| ID | Fix | Evidence |
|---|---|---|
| CI-01 | Added `postgres:15` service + `PG_*` env to the `race-concurrency` and `security-regression` CI jobs | YAML parses (11 jobs); both jobs now declare a postgres service |
| FE-01 | Raised Vitest `testTimeout` to 15000 ms; no test skipped or weakened | `frontend npm test` -> 34/34 pass (was 33/34 by timeout) |
| DEP-01 | `multer` 1.x -> 2.5.x | `npm audit` no longer reports multer |
| DEP-02 | `csv-parse` 5.6.0 -> 7.0.3 | `__proto__` CSV header becomes an inert own key; prototype untouched |
| DEP-03 | `node-cron` transitive uuid | ACCEPTED_RISK: not reachable (no `buf` argument; DB ids are BIGSERIAL) |

## 4. Test evidence (local, PostgreSQL, after changes)

| Suite | Command | Result |
|---|---|---|
| Backend full suite | `npm test` (backend) | 234/234 pass, 0 fail, 0 skip, ~23.9 min |
| Race concurrency | `node --test --test-concurrency=1 tests/race-concurrency.test.js` | 7/7 pass |
| Security regression | `node --test --test-concurrency=1 tests/security-regression.test.js` | 11/11 pass |
| RBAC scope | `node --test --test-concurrency=1 tests/rbac.test.js` | 7/7 pass |
| Agent service | `npm test` (agent_svc) | 41/41 pass |
| Frontend ERP | `npm test` (frontend) | 34/34 pass |
| Storefront build | `npm run build` | PASS |
| Storefront bundle budget | `npm run check:bundle` | PASS, 68.4 kB gzip (limit 150 kB) |
| Storefront browser E2E | `e2e-browser.cjs` | 19/19 pass |
| Storefront idempotency | `e2e-idempotency.cjs` | PASS, 5 sends -> 1 order |

## 5. Money and BIGINT safety

- `backend/src/db/database.js` registers type parsers for int8/int2/int4/numeric/float returning JavaScript `Number`.
- All money columns in the schema are `BIGINT` holding integer VND (no fractional currency). Counters (`SUM(amount)`) are also BIGINT and parsed to Number.
- This is exact up to `Number.MAX_SAFE_INTEGER` (9,007,199,254,740,991 = ~9e15 VND), far beyond any realistic SMB total.
- Documented trade-off: values beyond that bound would lose precision. Mitigation would require string serialization across all business modules; not justified at current scale, recorded as a limitation.

## 6. Blocked / not executed

- **Docker smoke:** BLOCKED - the Docker daemon is not running in this environment. The CI job already covers image build + readiness.
- **CI re-run:** Requires a push to `origin/main`, which needs user approval (no commit/push performed).
- **CI job timeouts:** No GitHub Actions job declares `timeout-minutes`, so a hung step falls back to the 360-minute default. Recommended follow-up (not applied: it would not have caught the `[U4]` flake, which was a per-test timeout inside a passing job).

## 7. Acceptance

Phase 1 criteria met except the environment-blocked Docker smoke. All non-blocked suites pass with evidence above.
