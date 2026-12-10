# API INTEGRATION AUDIT — AI_Agent_Company

Repo `thuanAlex30/AI_Agent_Company` · `main` @ `0b02896` · v`11.1.0` · 2026-12-10.
Contract of record: `docs/contract/openapi.yaml` (mirrored byte-identical in `backend/docs/contract/` and `agent_svc/docs/contract/`).

---

## 1. Contract integrity

| Check | Result |
|---|---|
| 3 copies identical (root / backend / agent_svc) | PASS — runtime test `g8-7`, `p606`; `verify.js` |
| OpenAPI `info.version` equals `VERSION` (11.1.0) | PASS |
| Every backend route documented / every documented route mounted | PASS (`verify.js` route scan) |
| Response envelope `{ ok, data }` / `{ ok:false, error:{ code, message } }` | PASS across suites |

## 2. ERP frontend → backend

Client: `frontend/src/api.js` (cookie session + `credentials: 'include'`, `X-CSRF-Token` from the non-httpOnly `csrf_token` cookie, single-flight refresh on 401, one retry that keeps the same `Idempotency-Key`).

| Endpoint group | Used by | Contract match | Error handling | Evidence |
|---|---|---|---|---|
| `POST /api/auth/login` | Login | PASS | 401 → "Sai tài khoản hoặc mật khẩu"; other → message | `Login.test.jsx` |
| `POST /api/auth/refresh` | api.js | PASS | failure → `AUTH_EXPIRED` + `auth:expired` event | `api.test.js` |
| `GET /api/auth/me` | App boot | PASS | 401 → login screen | `App.test.jsx` |
| `POST /api/auth/logout` | App | PASS | FE clears state even if the call fails | `App.test.jsx` |
| `GET /api/health` | App version | PASS | version from server, not hardcoded | `App.test.jsx` |
| `GET /api/sales/kpi`, `/api/finance/kpis`, `/api/approvals`, `/api/ops/alerts` | CeoTab | PASS | any failure → ErrorState (no fake 0) | `tabs.test.jsx` |
| `GET/POST /api/product-features` | ProductTab | PASS | 403 → "Không có quyền"; empty → EmptyState | `tabs.test.jsx` |
| `GET /api/employees`, others | HrTab and the 11 tabs | PASS | `useQuery` keeps `error` separate from `data` | `tabs.test.jsx` |

Notes:
- `useQuery` (`frontend/src/hooks/useApi.js`) never converts an error into empty data; every tab renders `ErrorState` with retry.
- Tabs are shown only when the role holds **all** permissions the tab needs (`canSeeTab` uses `.every`), matching backend `requirePerm`.

## 3. Storefront → backend (public API)

Client: `storefront/src/services/http.js` (10 s timeout, GET retry ×2 with backoff, no POST retry, in-memory 60 s cache, request coalescing, `Retry-After` on 429).

| Endpoint | Used by | Notes / result |
|---|---|---|
| `GET /api/public/products` | Home, Catalog, Search, Cart, Checkout | PASS |
| `GET /api/public/products/:slug` | Detail, Checkout (missing SKU) | PASS — 404 = missing; other errors now propagate (BUG-01) |
| `GET /api/public/services`, `/banners`, `/promotions` | Home, Promos, Services | PASS |
| `POST /api/public/orders` (+ `Idempotency-Key`) | Checkout | PASS — 5 sends → 1 order |
| `GET /api/public/orders/:code?contact=` or `X-Lookup-Token` | Lookup | PASS — 404 on wrong factors, no data leak |
| `POST /api/public/service-requests` | Services | PASS (`p2e`) |
| `POST /api/public/chat` | ChatWidget | PASS (agent) |
| `POST /api/public/payments/webhook` | PSP | PASS (HMAC raw body, timestamp, idempotent) |

Client-trust rules verified:
- Price and stock are always re-computed by the server at checkout (`p2a`, `pub5`); the client price is display-only.
- Stock is never trusted from the client (`p2d`, `p405`).
- POST is never auto-retried by the HTTP layer; the idempotency key is stable per checkout attempt (`idemKey` ref, kept on failure).
- Cart and lookup token are never cleared on a failed request (after BUG-01/04 fix).
- No success screen before the backend confirms (`nav` only after `postOrder` resolves).

## 4. Agent service

| Endpoint | Auth | Contract |
|---|---|---|
| `/health`, `/ready` | none | version from `VERSION` (read at startup) |
| public chat | `AGENT_PUBLIC_KEY` | guardrails + no private data |
| internal chat / skills | `AGENT_INTERNAL_KEY` | permission-scoped |

Key rotation supports `*_KEY_OLD` lists (comma-separated) without downtime.

## 5. Integration defects found and fixed

| ID | Integration path | Defect | Fix |
|---|---|---|---|
| BUG-01 | Storefront → catalog → Checkout | error collapsed into empty map → 0-price/missing misclassification | propagate non-404; explicit error state; block submit |
| BUG-04 | Storefront → catalog → Cart | error rendered as out-of-stock/0 price | ErrorState + retry, cart preserved |
| BUG-05 | Storefront → search | error rendered as "no results" | separate error state, ignore ABORTED |
| BUG-06 | Storefront → promotions | error rendered as "no promotions" | separate error state |
| BUG-02 | CI → backend startup env | E2E backend could not start (config fail-fast) | test env + test secrets in CI only |

## 6. Not verified

- Real GitHub Actions execution (`gh` CLI not available here). The workflow file was validated by running the identical commands locally.
- Docker-based integration (`docker compose up`) because the Docker daemon is not running on this machine.
