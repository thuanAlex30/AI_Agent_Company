# FIX LOG — AI_Agent_Company

Repo `thuanAlex30/AI_Agent_Company` · `main` @ `0b02896` · v`11.1.0` · 2026-12-10
Baseline diff was clean except the changes listed below. Nothing was committed; all changes are in the working tree for review.

---

## Phase A — Baseline (no code change)

- `git status` clean at `0b02896` before the audit began.
- Recorded: `VERSION` = 11.1.0, 4 package.json = 11.1.0 (+ legacy archive 0.1.0), compose default 11.1.0.
- Ran backend (PG and SQLite), agent, storefront, frontend build; `verify.js` 899 asserts.
- Result: all executable baseline suites green; defects were found by review, not by red tests.

## Phase B/C/D — Changes

### 1. `.github/workflows/ci.yml` (BUG-02, P1)

Job `storefront-e2e`, step `Start backend`:
```yaml
env:
  NODE_ENV: test
  JWT_SECRET: ci-e2e-jwt-secret-32-chars-minimum-ok
  WEBHOOK_SECRET: ci-e2e-webhook-secret-32-chars-min
  AGENT_INTERNAL_KEY: ci-e2e-agent-internal-32-chars-min
  AGENT_PUBLIC_KEY: ci-e2e-agent-public-32-chars-min-xx
  DISABLE_CRON: 1
  PG_HOST/USER/PASSWORD/DB, PORT
```
Job `storefront-browser-e2e`, step `Start backend`: same, plus `PG_HOST/PG_USER/PG_PASSWORD/PG_DB` (previously only `PORT` and `DISABLE_CRON`).
Job `frontend`: added `- run: npm test` (ERP automated tests, BUG-08).
**No change to `backend/src/config.js`** — production secret validation is untouched.

Root cause reproduced locally:
```
NODE_ENV=production, no secrets -> CONFIG THROW: [config] AGENT_INTERNAL_KEY thieu hoac yeu ...
NODE_ENV=test + CI test secrets -> CONFIG OK, version= 11.1.0
```

### 2. `storefront/src/services/api.js` (BUG-01, P0)

```js
const missing = uniq.filter((s) => !map.has(s));
await Promise.all(missing.map(async (s) => {
  try { const p = await getProduct(s); map.set(p.sku || s, p); }
  catch (e) {
    if (e && (e.code === 'NOT_FOUND' || e.status === 404)) return; // chi 404 = khong co
    throw e;                                                      // mang/5xx/429 -> noi len
  }
}));
```

### 3. `storefront/src/pages/Checkout.jsx` (BUG-01, P0)

- Added `loadState` (`loading | ok | error`), `loadErr`, `reloadTick`.
- Catalog failure → `ErrorState` with retry, cart preserved, rows not fabricated.
- `submit()` returns early when `loadState !== 'ok'`.
- Effect depends on `reloadTick` so retry re-fetches.

### 4. `storefront/src/pages/Cart.jsx` (BUG-04, P1)

- Removed `catch { setRows(... fake out_of_stock, price 0) }`.
- Added `loadErr` → `ErrorState` with retry; cart untouched.

### 5. `storefront/src/pages/SearchPage.jsx` (BUG-05, P2)

- Added `err` state; `ABORTED` ignored; `ErrorState` with retry; skeleton only while loading; "not found" only for a real empty result.

### 6. `storefront/src/pages/Promos.jsx` (BUG-06, P2)

- Added `err` state; `ErrorState` with retry; empty state only when the server returned an empty list.

### 7. `storefront/src/styles/landing.css` (BUG-07, P2)

```css
@media (max-width: 900px) {
  .lz-hero .ui-badge { white-space: normal; max-width: 100%; }
}
```

### 8. `storefront/scripts/e2e-idempotency.cjs` (BUG-03, P1)

- Product selection filters `stock !== 'out_of_stock'` (prefers non-combo) and fails clearly if nothing is in stock.

### 9. `frontend/` test layer (BUG-08, P2)

- `package.json`: dev deps `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`; scripts `test: vitest run`, `test:watch: vitest`.
- New: `vitest.config.js`, `src/test/setup.js`, `src/test/mockFetch.js`, `src/components/Login.test.jsx`, `src/App.test.jsx`, `src/api.test.js`, `src/tabs/tabs.test.jsx` (23 tests).

### 10. Accepted, not changed (BUG-09, P3)

- `docker-compose.yml` `APP_VERSION=${APP_VERSION:-11.1.0}`: compose cannot read `VERSION` at parse time and the image does not ship the file, so removing the default would make `/api/health` report `0.0.0-dev`. Accepted with a release-checklist requirement; documented in `BUG_REPORT.md`.

## Re-verification after changes

| Check | Result |
|---|---|
| `frontend` `npm run build` | PASS |
| `frontend` `npm test` | PASS 23/23 |
| `storefront` `npm run build` + `check-bundle.cjs` | PASS (121.1 kB gzip entry) |
| `storefront` `ui-check.cjs` | PASS (was FAIL) |
| `storefront` `e2e-idempotency.cjs` | PASS (was FAIL) |
| `storefront` `e2e-browser.cjs` | PASS 19/19 |
| backend `npm test` (PG and SQLite) | PASS 177/178 (1 skip by design) — unchanged |
| `verify.js` | PASS 899 asserts |
| agent tests + 2 evals | PASS 32, 100, 50/0 leaks |

## Files changed

```
.github/workflows/ci.yml
frontend/package.json  frontend/package-lock.json  frontend/vitest.config.js
frontend/src/test/setup.js  frontend/src/test/mockFetch.js
frontend/src/App.test.jsx  frontend/src/api.test.js
frontend/src/components/Login.test.jsx  frontend/src/tabs/tabs.test.jsx
storefront/scripts/e2e-idempotency.cjs
storefront/src/pages/Checkout.jsx  storefront/src/pages/Cart.jsx
storefront/src/pages/SearchPage.jsx  storefront/src/pages/Promos.jsx
storefront/src/services/api.js  storefront/src/styles/landing.css
storefront/ui-check-report.json   (regenerated by ui-check)
docs/audit/*.md                   (new)
```

## Rollback

- Storefront/CI/frontend changes: `git stash` or `git checkout -- <file>` per file; no schema or data change was made.
- Frontend test layer: revert `frontend/package.json` + delete the new test files/config and run `npm install` to prune the new dev deps.
- No migration was added or modified, so no database rollback is required.
