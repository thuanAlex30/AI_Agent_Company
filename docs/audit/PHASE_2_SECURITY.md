# Phase 2 - Enterprise Security

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Base commit:** `c89ec03` (`main`)
- **Status:** PASS with one fixed finding (SEC-2); privilege-separation proposal documented, not applied

## 1. Identity and authentication (reviewed)

| Control | Implementation | Assessment |
|---|---|---|
| Password hashing | bcrypt (cost 10), `bcryptjs` | OK |
| Enumeration resistance | `bcrypt.compare` always runs against a dummy hash; identical error message | OK |
| Account lockout | `users.locked_until` + `login_throttles` per username+IP, UTC timestamps parsed correctly | OK |
| Access token | JWT HS256, pinned algorithm, 30 min TTL, `jti` + `av` (auth_version) | OK |
| Refresh rotation | Atomic conditional update inside a transaction | OK |
| Reuse detection | Revoke-all runs OUTSIDE the transaction so it commits before the 401 | OK |
| Session limit | Max 5 concurrent sessions, oldest revoked | OK |
| Logout / logout-all | Revokes by token hash / all sessions | OK |
| Password change | Requires old password, policy check, bumps auth_version, revokes all sessions | OK |
| Cookies | httpOnly session cookies, `Secure` in production, SameSite, non-httpOnly CSRF cookie | OK |

## 2. Authorization

- Every ERP route carries `requirePerm(...)` or `requireScoped(...)`; verified across all route files.
- Department scope is fail-closed: an unresolvable department yields `denied` and empty scope.
- Object-level checks (`assertBusinessScope`) exist on ID-taking routes: approvals, tickets, transactions, orders, purchase orders, shipments, contracts, IT incidents, payments.

### SEC-2 (P1) - IDOR on debt reminder

- **Module:** `backend/src/routes/finance.js` -> `POST /debts/:id/remind`
- **Root cause:** Only `requirePerm('debts.write')`. That permission is granted to `accountant`/`cfo`, who are department-scoped, so a finance user could act on a debt of another department by changing the URL id.
- **Impact:** Cross-department write (reminder log + audit) on another department's customer debt.
- **Fix:** Added `assertBusinessScope(null, req.user, 'debts', req.params.id)` before the service call, matching `/approvals/:id/decide`, `/cskh/tickets/:id`, `/purchase-orders/:id/receive`.
- **Test:** `backend/tests/sec-debt-remind-scope.test.js`
  - finance accountant -> sales debt: 403, no `reminder_log` row written.
  - owner: 200 with reminder message.
  - non-existent id: 403 (fail-closed, no existence leak).
- **Result:** 3/3 pass; `l13-reminder-order-code` regression 4/4 pass.
- **Status:** VERIFIED

## 3. Public surface review

| Area | Finding |
|---|---|
| Order lookup | Requires order code plus phone/email or a lookup token; uniform 300 ms delay; returns no customer fields |
| Payment webhook | HMAC over raw bytes, mandatory timestamp with ±5 min window, timing-safe compare, JSON parsed only after verification, idempotent by `bank_ref` |
| Public chat | Public key only, 500-char cap, rate-limited per IP+signature; internal key never exposed |
| Public order creation | Rate-limited, server-computed prices, department scope written for orders/customers |
| SQL injection | All user values are parameterized; the only interpolations are internal table names, savepoint ids and static conditions |
| XSS | No `dangerouslySetInnerHTML` / `innerHTML` in storefront or ERP (enforced by `l16-storefront-keep-text`) |
| Mass assignment | No `Object.assign` / spread onto `req.body`; fields are read explicitly |
| CSRF | Double-submit cookie with timing-safe comparison; refresh is no longer exempt |
| Proxy spoofing | `trust proxy` is configurable and defaults to loopback; rate-limit keys use `req.ip` after trust resolution |

## 4. PostgreSQL least privilege (proposal, not applied)

The application currently connects as one role. Recommended target state:

| Role | Purpose | Grants |
|---|---|---|
| `bizops_migrator` | Schema changes only | DDL on schema; used by `npm run migrate` |
| `bizops_backend` | API runtime | DML on application tables; no DDL |
| `bizops_agent` | Agent service | Read-only on public knowledge/pricing views |

- Would require a provisioning migration plus separate credentials per service.
- **Status:** OPEN - documented only. Changing the connection model touches deployment configuration (`docker-compose`, `.env` per service) and must be rolled out together with credential distribution, which needs owner input.

## 5. Audit logging

- `writeAudit` writes inside the same transaction as the mutation (INV-2).
- Covered: login security events, refresh rotation/reuse, password change/reset, role change, lock/unlock, financial operations, approvals, order changes, inventory moves, webhook processing.
- No passwords, tokens or keys are written to audit or logs.

## 6. Dependency security

See `MASTER_REMEDIATION_PLAN.md`: DEP-01 and DEP-02 fixed and verified; DEP-03 accepted with rationale.

## 7. Acceptance

- No open P0.
- SEC-2 (P1) fixed and verified with a regression test.
- PostgreSQL least privilege remains OPEN and requires an infrastructure decision.
- RBAC, IDOR, isolation and refresh-token suites pass against PostgreSQL.
