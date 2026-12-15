# SECURITY AUDIT — AI_Agent_Company

Repo `thuanAlex30/AI_Agent_Company` · `main` @ `0b02896` · v`11.1.0` · 2026-12-10.
Method: source review of the auth/scope/webhook/agent paths in `backend/src`, `storefront/src`, `frontend/src`, `agent_svc/`, plus execution of the security regression suite (`backend/tests/security-regression.test.js`, `gate2-auth`, `auth`, `public-write`, `scope-v2`, `rbac`) on PostgreSQL and SQLite, and the agent public-chat leak evaluation.

---

## 1. Authentication

| Control | Status | Evidence |
|---|---|---|
| Login with username + password (bcrypt), generic error on failure | PASS | `auth1`, `auth2` |
| Access token short-lived; refresh token rotated on every use | PASS | `auth3`, `g2-3` |
| Refresh token **reuse detection** revokes the whole session family | PASS | `auth3`, `g2-3`, `sec02` (10 parallel refreshes → max 1 success) |
| Refresh stored httpOnly cookie + CSRF double-submit on refresh | PASS | `g2-4`, `p502`, `p503` |
| Cookies `HttpOnly` + `Secure` + `SameSite` in production | PASS | `sec04` |
| Max sessions per user (`session_limit`), logout-all | PASS | `g2-2` |
| Account lockout after repeated failures (15 min) | PASS | `auth4`, `g2-1` |
| Password change bumps `auth_version` and revokes all sessions | PASS | `auth-pw2`, `p501` |
| Role change invalidates old access tokens (`auth_version`) | PASS | `g2-6` |
| JWT `alg:none` / default secret rejected | PASS | `g2-5` |
| Bearer authentication supported alongside cookie session | PASS | `auth` suite |
| Access token is never returned in the login body (refresh cookie only) | PASS | `g2-4` |

## 2. Authorization

| Control | Status | Evidence |
|---|---|---|
| Permission middleware on every business route (`requirePerm`) | PASS | `rbac1..rbac7`, `verify.js` route scan |
| Department scope enforced server-side, **fail-closed** | PASS | `sec01j/k/l`, `g8-8` |
| Resource ownership / IDOR via URL id | PASS | `sec01f`, `sec01g` |
| Manager cannot read other departments | PASS | `sec01d`, `sec01e` |
| Warehouse cannot read orders/payments of other depts | PASS | `sec01e`, `rbac2` |
| Accountant cannot mutate orders/stock | PASS | `rbac3`, `sec01g` |
| Frontend hides actions by permission only as UX; backend is the gate | PASS | ERP `canSeeTab` (now unit-tested) + backend 403 tests |
| Self-approval blocked (even CEO) | PASS | `appr1` |
| Approval level cannot be forced by client | PASS | `p401` |
| Privilege escalation via request body (role) | PASS — role is not accepted from client on user endpoints | `rbac`, `verify.js` |

Notes:
- The ERP UI hides tabs by permission (`frontend/src/App.jsx: canSeeTab`), which is UX only. The tests added in this audit pin the mapping so a UI change cannot silently expose a tab whose backend would 403 (or hide one that is allowed).

## 3. Injection / input handling

| Control | Status | Evidence |
|---|---|---|
| Parameterized SQL everywhere (adapter normalizes params per dialect) | PASS | `db.js`; `verify.js` scans for string-concatenated SQL |
| CSV import distinguishes duplicate vs invalid rows | PASS | `p408` |
| Public write validation (qty, sku, phone/email, note length) | PASS | `p2d`, `public-write` |
| No `dangerouslySetInnerHTML` in the storefront | PASS | `ui-check.cjs` security section |

## 4. Public surface & webhooks

| Control | Status | Evidence |
|---|---|---|
| Public catalog never leaks cost or stock quantity | PASS | `pub1` |
| Public order lookup requires 2 factors or a lookup token; no existence oracle | PASS | `p3a`, `p3b`, browser E2E "tra cuu don sai KHONG lo du lieu khach" (404) |
| Lookup token kept in `sessionStorage`, never in URL | PASS | `ui-check` (no token in URL), `Checkout.jsx` |
| Webhook HMAC verified on **raw body** before parsing | PASS | `p3b` |
| Webhook timestamp required, replay protected, idempotent, no double count | PASS | `p3b` |
| Dedicated rate limiter for webhooks (separate from public) | PASS | `p3c` |
| Rate limit not bypassable with a forged `X-Forwarded-For` | PASS | `sec03`, `g3-2` |
| Trusted proxy restricted to private ranges (not the internet) | PASS | `g3-1`, `sec03` |
| Storefront nginx exposes only `/api/public` | PASS | `g3-3` |

## 5. Agent (AI) security

| Control | Status | Evidence |
|---|---|---|
| Public chat never returns private financial data (debts, salary, cost) | PASS | `sec01` (>=20 phrasings), `sec01b`, `sec01c`, `eval-public-chat`: **50/50, leaks=0** |
| Public chat asks for phone/verification instead of revealing order data | PASS | `pub-chat8` |
| Internal agent requires user permission before business queries | PASS | agent tests + `AGENT_INTERNAL_KEY` |
| Two independent keys (internal vs public), no fallback in prod, must differ | PASS | `config.js`, `g3-4` |
| Prompt injection cannot cross the permission boundary | PASS by design: rule engine + guardrail + permission-scoped retrieval, covered by the leak eval suite | `eval-public-chat` |
| No stack trace / DB error in public responses | PASS | `eval-public-chat`, `public-read` |

## 6. Secrets, logging, PII

| Control | Status | Evidence |
|---|---|---|
| Secrets fail-fast outside `test` (no default fallback) | PASS | `config.js`; reproduced locally |
| No secrets/PII/tokens in logs or console | PASS | `p602`, `p603`, `p604` (request id on every line), storefront `http.js` never logs PII |
| PII not in localStorage / URL | PASS | `ui-check` security section |
| API keys redacted in reports/logs of this audit | PASS | this document shows no secret values |

## 7. Container / deployment security

| Control | Status |
|---|---|
| Backend/agent containers: `no-new-privileges`, `cap_drop: ALL`, `read_only` + tmpfs | PASS (compose config validated) |
| Backend bound to `127.0.0.1` only, not public | PASS (`docker-compose.yml`) |
| Storefront public on 5174 behind nginx with `/api/public` only | PASS |
| TLS sample with HSTS + CSP present | PASS (`g3-5`) |
| Postgres bound to localhost only | PASS |
| Image build / runtime smoke | **NOT VERIFIED** (Docker daemon not running here) |

## 8. Findings

No new P0/P1 security vulnerabilities were found in this audit. The four storefront error-handling defects (BUG-01/04/05/06) are client-integrity/UX issues, not confidentiality breaches; BUG-01 is severity P0 because it can present a 0-price order confirmation, though the backend re-prices and rejects invalid orders.

Residual risks:
1. `docker compose up` smoke and image build not verified here (daemon down) → see `PRODUCTION_READINESS.md`.
2. No browser E2E for the ERP frontend; jsdom tests cover behaviour but not real rendering.
3. `PG_PASSWORD` / `OPENROUTER_API_KEY` exist in the local `backend/.env` (development). They are gitignored; production must use real secret management. Not a code defect.
4. Rate limiting / lockout values are configuration, not hardened per deployment; review `ACCESS_TTL`, `REFRESH_DAYS`, `MAX_SESSIONS_PER_USER` for the target environment.
