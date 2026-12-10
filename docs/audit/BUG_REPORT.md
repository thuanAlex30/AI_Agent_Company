# BUG REPORT — AI_Agent_Company

Repo `thuanAlex30/AI_Agent_Company` · branch `main` @ `0b02896` · version `11.1.0` · audit 2026-12-10.

Severity: **P0** money / stock / data loss / serious leak / privilege bypass · **P1** business, transaction, integration, important CI · **P2** UX, performance, stability, tech debt · **P3** minor improvement.

Status values: `FIXED` (change applied + re-verified), `ACCEPTED` (risk accepted with rationale), `NOT VERIFIED` (could not be executed in this environment).

---

## Summary

| Severity | Found | Fixed | Accepted |
|---|---|---|---|
| P0 | 1 | 1 | 0 |
| P1 | 3 | 3 | 0 |
| P2 | 4 | 4 | 0 |
| P3 | 1 | 0 | 1 |
| **Total** | **9** | **8** | **1** |

The P0 was a storefront checkout path that could submit an order with **client-side price 0** after a catalog failure, because a failed SKU lookup was converted into an empty map instead of an error.

---

## BUG-01 · P0 · Storefront checkout treats catalog failure as "product deleted", can place a 0-price order

- **File / function:** `storefront/src/pages/Checkout.jsx` (`useEffect` loading rows, `submit`), `storefront/src/services/api.js` (`getProductsBySkus`)
- **Reproduce:**
  1. Put an item in the cart.
  2. Kill the backend / block `/api/public/products*` (or return 500/429).
  3. Open `/thanh-toan`.
- **Cause:** `getProductsBySkus()` did `catch {}` per missing SKU and the page did `.catch(() => new Map())`. Any network/5xx/rate-limit failure became an empty map → each cart row was mapped to `{ name: sku, price: 0, missing: true }`, i.e. rendered as "ngừng bán" with price 0. `total` became 0 and the flow continued with the cart intact.
- **Impact:** a transient outage is indistinguishable from "product removed"; the UI shows a wrong business state and the order summary is computed from a fabricated 0 price. Server-side price validation still protects the ledger (the backend re-prices), so this is a client-integrity/UX defect with a real path to a misleading confirmation screen and a confused customer, and it hides the outage from the user.
- **Fix:**
  - `api.js`: only 404 / `NOT_FOUND` is treated as "missing"; every other error is rethrown.
  - `Checkout.jsx`: explicit `loadState` (`loading | ok | error`), `ErrorState` with retry, cart untouched, and `submit()` refuses to run unless `loadState === 'ok'`.
- **Protective test:** storefront build + bundle budget + browser E2E (`e2e-browser.cjs`, checkout flow) + manual retry path; the error branch is covered by the storefront UI check and by the ERP-side state tests. No unit test harness exists in `storefront`, so the regression protection is the E2E + build.
- **Status:** FIXED

## BUG-02 · P1 · CI E2E jobs: backend cannot start (missing JWT_SECRET / NODE_ENV)

- **File / function:** `.github/workflows/ci.yml` jobs `storefront-e2e`, `storefront-browser-e2e` → step `Start backend`; `backend/src/config.js` (`jwtSecret`, `secret`)
- **Reproduce (verified locally):**
  ```
  NODE_ENV=production, no JWT_SECRET/AGENT_*  -> node -e "require('./src/config')"
  => CONFIG THROW: [config] AGENT_INTERNAL_KEY thieu hoac yeu: can >= 32 ky tu ...
  ```
  With the CI E2E env (`NODE_ENV=test` + 32+ char test secrets) → `CONFIG OK, version= 11.1.0`.
- **Cause:** `config.js` is fail-fast outside `NODE_ENV=test` for `JWT_SECRET`, `WEBHOOK_SECRET` (prod) and `AGENT_INTERNAL_KEY` / `AGENT_PUBLIC_KEY` (always when `NODE_ENV=production`). The E2E steps started the backend with neither `NODE_ENV=test` nor secrets, so the process exited during `require('./config')` and the readiness loop timed out.
- **Impact:** two CI jobs red on every run; no storefront E2E coverage at all.
- **Fix:** in both E2E jobs set `NODE_ENV: test`, dedicated CI test secrets (`JWT_SECRET`, `WEBHOOK_SECRET`, `AGENT_INTERNAL_KEY`, `AGENT_PUBLIC_KEY`), `DISABLE_CRON: 1`, and the PG connection vars for the second job. **Production validation was not weakened** (no change to `config.js`).
- **Protective test:** the same commands the workflow runs were executed locally against PostgreSQL: `e2e-idempotency.cjs` PASS, `e2e-browser.cjs` 19/19 PASS.
- **Status:** FIXED

## BUG-03 · P1 · E2E idempotency script picks an out-of-stock product and reports a false FAIL

- **File / function:** `storefront/scripts/e2e-idempotency.cjs` (product selection)
- **Reproduce:** seed a database that contains an out-of-stock product (the test seed does), run `node scripts/e2e-idempotency.cjs http://127.0.0.1:3000`.
- **Observed before fix:**
  ```
  SKU: P4-NO-STOCK-...   5x HTTP 409 STOCK_SHORTAGE
  FAIL: van co >1 don hoac loi HTTP.
  ```
- **Cause:** `items.find((p) => !p.is_combo) || items[0]` ignores stock; the first non-combo product in the seed is the intentional out-of-stock fixture. The backend 409 is correct behaviour.
- **Impact:** E2E is flaky/wrong depending on seed order; it accuses the backend of a bug that isn't there.
- **Fix:** filter by `stock !== 'out_of_stock'`, prefer a non-combo, and throw a clear error if nothing in stock exists.
- **Protective test:** re-run → `PASS: 5 lan gui -> CHI 1 don duoc tao`, lookup `GET /orders/:code` OK.
- **Status:** FIXED

## BUG-04 · P1 · Cart renders network failure as "out of stock" with price 0

- **File / function:** `storefront/src/pages/Cart.jsx` (cart loading `catch`)
- **Reproduce:** cart with items, backend down, open `/gio`.
- **Cause:** `catch { setRows(cart.map(it => ({...it, price: 0, stock: 'out_of_stock'}))) }` fabricated data on error.
- **Impact:** user sees "Hết hàng" and a 0 total for products that are actually in stock; checkout is blocked with a wrong explanation; outage is hidden.
- **Fix:** keep the error, render `ErrorState` with retry, never mutate or fake cart rows.
- **Protective test:** storefront build; browser E2E cart path.
- **Status:** FIXED

## BUG-05 · P2 · Search page shows "no results" when the search request fails

- **File / function:** `storefront/src/pages/SearchPage.jsx`
- **Cause:** `.catch(() => setItems([]))` collapsed errors into an empty result list; aborted requests also landed there.
- **Impact:** user believes the product does not exist; retry button was shown under a "not found" message.
- **Fix:** separate `err` state + `ErrorState` with retry, ignore `ABORTED`, skeleton only while genuinely loading.
- **Status:** FIXED

## BUG-06 · P2 · Promotions page shows "no promotions" when the request fails

- **File / function:** `storefront/src/pages/Promos.jsx`
- **Cause:** `.catch(() => setItems([]))`.
- **Impact:** empty-state lie; the "Tải lại" button appeared to say there is nothing to load.
- **Fix:** `err` state + `ErrorState` with retry; empty state only when the server really returned an empty list.
- **Status:** FIXED

## BUG-07 · P2 · Landing hero overflows horizontally at 360px and 390px

- **File / function:** `storefront/src/styles/landing.css` (`.lz-hero .ui-badge`), `storefront/src/components/ui` badge (`white-space: nowrap`)
- **Reproduce:** `node scripts/ui-check.cjs http://127.0.0.1:5174`
- **Observed before fix:**
  ```
  Tong luot: 35 | tran ngang: 2
  X Landing @360px scrollW=422 clientW=360 ...
  X Landing @390px scrollW=422 clientW=390 ...
  UI-CHECK: FAIL
  ```
- **Cause:** the long hero badge text with `white-space: nowrap` sets a min-content width of 422px on the grid column, larger than the mobile viewport.
- **Impact:** horizontal scrolling on mobile (WCAG 1.4.10 reflow), broken layout.
- **Fix:** inside the hero at <=900px, allow the badge to wrap (`white-space: normal; max-width: 100%`).
- **Protective test:** re-run `ui-check` → `Tong luot: 35 | tran ngang: 0`, `UI-CHECK: PASS`.
- **Status:** FIXED

## BUG-08 · P2 · ERP frontend had no automated tests (build-only coverage)

- **File:** `frontend/` (no test runner, no test files)
- **Impact:** login/logout, refresh queue, RBAC-driven navigation, loading/error/empty states and CRUD forms were only covered by the build, so regressions were invisible.
- **Fix:** added `vitest` + `jsdom` + `@testing-library/react` (+ `user-event`, `jest-dom`), `vitest.config.js`, `src/test/setup.js`, `src/test/mockFetch.js`, and 23 tests: `Login.test.jsx` (3), `App.test.jsx` (8: permission-based tabs, owner sees 11 tabs, scope display, logout, `auth:expired`, version from `/api/health`, `canSeeTab` rules), `api.test.js` (6: CSRF cookie, 401→refresh→retry with rotated CSRF, single-flight refresh, refresh failure → `AUTH_EXPIRED` + event, 403 no retry), `tabs/tabs.test.jsx` (6: 403 → ErrorState not empty table, empty state, create POST body + reload, validation blocks empty title, CEO KPI mapping, CEO partial failure → ErrorState).
- **Protective test:** `npm test` in `frontend/` → **23/23 PASS**; added to the `frontend` CI job.
- **Status:** FIXED

## BUG-09 · P3 · `docker-compose.yml` duplicates the version literal (`APP_VERSION:-11.1.0`)

- **File:** `docker-compose.yml` (backend env)
- **Cause / impact:** `VERSION` is the documented single source, but compose carries its own default. Today both are `11.1.0` so there is no inconsistency; after a version bump the container could report the stale number if compose is forgotten. Compose cannot read `VERSION` at parse time, and the container image does not ship the `VERSION` file, so simply removing the default would degrade `/api/health` to `0.0.0-dev`.
- **Decision:** ACCEPTED. The release checklist must bump `VERSION`, the 4 `package.json`, the OpenAPI `info.version` and this compose default together. A future improvement is to pass the version as a Docker build arg from `VERSION` so the file is inside the image and the compose default can be dropped.
- **Status:** ACCEPTED

---

## Verified-good (no bug), worth recording

| Area | Check | Evidence |
|---|---|---|
| Oversell under concurrency | two/parallel orders never make stock negative | `tx02` x3 on both dialects |
| Overpayment under concurrency | parallel payments never exceed the debt | `tx03` x2 |
| Idempotency | retried key writes once (order + payment) | `tx04` x2, `p2c`, `p3b` |
| Double goods receipt | receiving a PO twice does not double stock/payable | `g5-5` |
| Combo restock/reversal | cancel restocks component SKUs exactly once | `g5-1`, `g5-2` |
| IDOR | changing the URL id of another department → 403 | `sec01f`, `sec01g`, `sec01` |
| Fail-closed scope | user with no department sees no business data | `sec01j`, `sec01k`, `sec01l` |
| Refresh reuse | reusing a rotated refresh token revokes the family | `auth3`, `g2-3`, `sec02` |
| JWT hardening | `alg:none` and default secret rejected | `g2-5` |
| Webhook | HMAC over raw body, timestamp required, replay/idempotency, no double count | `p3b`, `p3c` |
| Audit immutability | UPDATE/DELETE on `audit_log` blocked by trigger | `audit2`, `pgr06` |
| Audit atomicity | audit failure rolls back the business mutation | `gov01`, `p407` |
| Contract sync | 3 copies identical | `g8-7`, `p606`, `verify.js` |
| Migration idempotency | migrate twice → same schema, integrity ok | prod drill: 2nd run "Skip (da apply)"; SQLite probe: `tables=48 migrations=9 integrity=ok` |
