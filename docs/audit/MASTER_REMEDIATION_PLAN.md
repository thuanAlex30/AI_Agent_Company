# Master Remediation Plan

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Base commit:** `c89ec0323607933ca0f3e946245ab27f78a2b92b`
- **Status:** In progress

Status values: OPEN | INVESTIGATING | FIXED | VERIFIED | BLOCKED | ACCEPTED_RISK

---

## CI-01 - race-concurrency and security-regression CI jobs had no database

- **Priority:** P1
- **Phase:** 1 (Stabilization)
- **Module:** CI / `.github/workflows/ci.yml`
- **Root cause:** Both jobs declared `runs-on` and `steps` only. They ran `npm run migrate` and the test files while inheriting no PostgreSQL service container and no `PG_*` environment, so migration and tests had no database to connect to.
- **Impact:** Concurrency and security regression evidence in CI was not real; the gates could never prove race safety or RBAC/IDOR safety.
- **Fix:** Added a `postgres:15` service container with health checks and job-level `PG_HOST/PG_USER/PG_PASSWORD/PG_DB`, matching the other database jobs.
- **Acceptance:** YAML parses; every job that runs migrations declares a Postgres service.
- **Evidence:** `python -c "yaml.safe_load(...)"` -> 11 jobs, `race services: ['postgres']`, `sec services: ['postgres']`.
- **Local verification:** race suite 7/7, security regression 11/11, RBAC 7/7 against PostgreSQL.
- **Status:** VERIFIED (configuration); CI re-run requires push, which is not permitted without approval.

## FE-01 - Finance idempotency test failed by timeout under full-suite load

- **Priority:** P2
- **Phase:** 1
- **Module:** `frontend/vitest.config.js`
- **Root cause:** Vitest's default 5000 ms per-test timeout. The test types into several form fields with `userEvent` and re-renders a large table; in parallel with the rest of the suite it exceeded 5 s.
- **Impact:** Flaky red CI; risk of someone "fixing" it by deleting assertions.
- **Fix:** Raised `testTimeout` to 15000 ms. No test was skipped, deleted or weakened.
- **Acceptance:** Full suite green, and the test passes on its own merits.
- **Evidence:** `npm test` in `frontend` -> 5 files, 34/34 pass; `[U4]` test 529 ms.
- **Status:** VERIFIED

## DEP-01 - multer 1.x unpatched

- **Priority:** P2
- **Phase:** 1
- **Module:** `backend/package.json`, `backend/src/common/upload.js`
- **Root cause:** Pinned `multer@^1.4.5-lts.1`, which carries published DoS advisories.
- **Impact:** Upload endpoint `POST /transactions/import-csv` exposed to resource exhaustion.
- **Fix:** Upgraded to `multer@^2.5.0`; the `memoryStorage` / `limits` / `fileFilter` API used here is unchanged.
- **Acceptance:** Advisory no longer reported; upload path still works.
- **Evidence:** `npm install multer@^2.5.0` (13 packages removed); `npm audit` no longer lists multer.
- **Status:** VERIFIED (audit); backend suite regression in progress

## DEP-02 - csv-parse prototype replacement reachable via columns path

- **Priority:** P2
- **Phase:** 1
- **Module:** `backend/src/routes/finance.js`
- **Root cause:** `csv-parse@5.6.0` with `{ columns: true }` parsing user-supplied CSV headers.
- **Impact:** A crafted header row could influence object prototypes during bank-statement import.
- **Fix:** Upgraded to `csv-parse@^7.0.3`.
- **Acceptance:** Normal CSV parses identically; a `__proto__` header is stored as an inert own key and does not modify `Object.prototype`.
- **Evidence:** node smoke test -> normal row parsed; `proto own? false`, `keys [ '__proto__', 'amount' ]`.
- **Status:** VERIFIED

## SEC-2 - IDOR on debt reminder (no department scope check)

- **Priority:** P1
- **Phase:** 2 (Security)
- **Module:** `backend/src/routes/finance.js` -> `POST /debts/:id/remind`
- **Root cause:** Route only used `requirePerm('debts.write')`. That permission is held by department-scoped roles (`accountant`, `cfo`), so the object id was never checked against department scope.
- **Impact:** Cross-department write on another department's customer debt (reminder log + audit entry).
- **Fix:** `await assertBusinessScope(null, req.user, 'debts', req.params.id)` before the service call.
- **Test:** `backend/tests/sec-debt-remind-scope.test.js` (finance accountant -> sales debt = 403 and no log; owner = 200; unknown id = 403).
- **Evidence:** 3/3 pass; `l13-reminder-order-code` 4/4 pass.
- **Status:** VERIFIED

## CODE-1 - no linter configured anywhere

- **Priority:** P2
- **Phase:** 5 (Code quality)
- **Module:** repo-wide (new `backend/eslint.config.js`)
- **Root cause:** No ESLint config existed, so unused imports and dead locals accumulated unnoticed.
- **Impact:** Dead code and unused dependencies survive review; real bug rules (`no-undef`, `no-dupe-keys`, `no-unreachable`) were never enforced.
- **Fix:** ESLint 9 flat config for backend + `npm run lint` + CI step `npx eslint src`. Cleaned production source 43 -> 0 errors; removed unused `uuid` dependency.
- **Test:** `npx eslint src` = 0 errors; targeted suites for all touched files 69/69 pass.
- **Status:** VERIFIED (backend source). Test-file lint noise and frontend/agent lint remain OPEN.

## CODE-1 - no linter in the repository

- **Priority:** P2
- **Phase:** 5 (Code quality)
- **Module:** `backend/eslint.config.js`, `agent_svc/eslint.config.js` (new)
- **Root cause:** No ESLint config existed anywhere, so unused imports/dead code accumulated (43 findings in backend source alone) and `no-undef` mistakes could ship.
- **Impact:** Dead code and unused dependencies; a missing import would only fail at runtime.
- **Fix:** ESLint 9 flat config for backend and agent, `lint` scripts, and a CI step (`npx eslint src`). Cleaned backend source 43 -> 0 findings, removed unused `uuid`, converted a redeclared `var r` to one `let r`, removed dead agent functions.
- **Test:** backend suite 237/237, agent 41/41, frontend 34/34; retrieval eval 100%, leak eval 50/50; `npm run lint` exit 0 in both services.
- **Status:** VERIFIED (backend + agent). Frontend lint OPEN.

## AI-1 - public RAG used unweighted word overlap

- **Priority:** P2
- **Phase:** 4 (AI / RAG quality)
- **Module:** `agent_svc/src/brain/public.js` (`ragPublic`)
- **Root cause:** Score was the raw count of overlapping words: no IDF, no title signal, ties broken by file order. No retrieval test existed, only a leak test.
- **Impact:** Common words ("don", "gia") outranked distinctive ones ("vat", "teabreak"); wrong chunk could be cited for short questions.
- **Fix:** IDF weighting, title-token boost, exact-phrase bonus, Vietnamese stopwords after accent stripping. New eval `agent_svc/scripts/eval-retrieval.js` (22 labelled cases).
- **Test:** recall@3 86.4% -> 100%; recall@1 54.5% -> 77.3%; leak eval 50/50 (0 leaks); agent suite 41/41.
- **Status:** VERIFIED

## OPS-1 - no graceful shutdown handler

- **Priority:** P2
- **Phase:** 3 (Operations)
- **Module:** `backend/src/server.js`, `agent_svc/server.js`
- **Root cause:** `app.listen` was called without a `SIGTERM`/`SIGINT` handler, so Docker's stop signal killed the process immediately and `closePool()` was never called.
- **Impact:** In-flight requests/transactions cut on every redeploy or restart; connections left to be dropped by the server.
- **Fix:** Bounded graceful shutdown (stop accepting, drain up to `SHUTDOWN_GRACE_MS` = 15s, close pool, exit 0; forced exit 1 on timeout) in both services.
- **Test:** `node --check` both files; agent suite 41/41; manual start/stop on scratch port with no leftover listener (drain path not exercised on Windows - no POSIX signals).
- **Status:** IMPLEMENTED

## DEP-03 - node-cron transitive uuid advisory

- **Priority:** P3
- **Phase:** 1
- **Module:** `backend` (transitive via `node-cron@3.0.3`)
- **Root cause:** `node-cron` depends on `uuid@8.3.2`; the advisory concerns v3/v5/v6 with a caller-provided `buf`.
- **Impact:** Not reachable: `src/common/scheduler.js` only uses `cron.schedule`, which generates task names internally without `buf`.
- **Fix:** None applied. Upgrading to `node-cron@4` is a breaking change for no reachable gain.
- **Acceptance:** Documented rationale.
- **Status:** ACCEPTED_RISK
