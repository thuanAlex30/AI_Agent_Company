# PRODUCTION READINESS — AI_Agent_Company (BizOps AI)

Repo `thuanAlex30/AI_Agent_Company` · `main` @ `0b02896` · v`11.1.0` · 2026-12-10
Verdict: **READY WITH CONDITIONS** (code and tests are ready; two deployment checks could not be executed in this environment, and they must be run before go-live).

---

## 1. Acceptance checklist (prompt §XIV)

| Condition | Status | Evidence |
|---|---|---|
| No verified P0 left | **PASS** | 1 found, fixed (BUG-01) |
| No verified P1 left unhandled | **PASS** | 3 found, fixed (BUG-02/03/04) |
| Backend SQLite | **PASS** | 177/178, 1 skip by design |
| Backend PostgreSQL | **PASS** | 177/178, 1 skip by design |
| Agent tests | **PASS** | 32/32 |
| Agent evaluations | **PASS** | 100/100 + 50/50, 0 leaks |
| ERP frontend build + automated tests | **PASS** | build OK; 23/23 tests |
| Storefront build | **PASS** | build + bundle budget |
| Storefront E2E | **PASS** | 5 sends → 1 order |
| Browser E2E | **PASS** | 19/19 |
| Security regression | **PASS** | `security-regression`, `gate2-auth`, `rbac`, `scope-v2`, `public-write` |
| Race / concurrency | **PASS** | `tx02`, `tx03`, `race-concurrency` |
| Contract sync | **PASS** | `g8-7`, `p606`, `verify.js` |
| Docker smoke | **NOT VERIFIED** | Docker daemon not running on this machine |
| Migrations run correctly | **PASS** | idempotent on SQLite (48 tables, 9 migrations, integrity ok) and PG |
| Backup / restore verified | **PASS** | `pg_dump -Fc` → `pg_restore` into a separate DB: 51 tables, 457 users, 633 orders |
| Key business flows work end to end | **PASS** | O2C, P2P, CSKH, HR, security (see `TEST_REPORT.md`) |

Not verified items are never marked PASS.

## 2. What blocks "production ready" right now

1. **Docker image build + `docker compose up` smoke** were not executed (daemon down). Start Docker Desktop and run:
   ```
   cp .env.example .env                # fill PG_PASSWORD, JWT_SECRET (>=32), AGENT_*_KEY (>=32, different), WEBHOOK_SECRET
   docker compose build
   docker compose up -d
   docker compose ps                  # all services healthy
   curl -s http://127.0.0.1:3000/api/ready
   curl -s http://127.0.0.1:5174/      # storefront
   ```
2. **Live GitHub Actions run** for the two E2E jobs after the CI fix (validated locally with the exact same commands, but not executed on GitHub from this machine).

## 3. Go-live checklist

### Configuration
- [ ] `.env` on the server with strong, unique secrets: `PG_PASSWORD`, `JWT_SECRET` (>=32), `AGENT_INTERNAL_KEY` (>=32), `AGENT_PUBLIC_KEY` (>=32, **different** from internal), `WEBHOOK_SECRET`, `OPENROUTER_API_KEY` (only if AI is enabled; without it the agent runs in degraded rule-only mode).
- [ ] `NODE_ENV=production` (forces PostgreSQL; the backend fails fast if `PG_HOST` is missing).
- [ ] `CORS_ORIGIN`, `STOREFRONT_URL`, `AGENT_URL` set to the real domains.
- [ ] `TRUST_PROXY` matches the real proxy topology (default: docker private ranges + loopback).
- [ ] `APP_VERSION` matches `VERSION` (11.1.0) or is left to the compose default; bump both on release.

### Data
- [ ] `docker compose run --rm migrate` (release job applies migrations + seed once).
- [ ] Pre-release backup and a restore drill into a scratch DB (`backend/scripts/restore-drill.sh`).
- [ ] Verify the backup volume (`bizops-backups`) and the retention policy.

### Security
- [ ] Backend bound to localhost only; storefront is the sole public entry and nginx exposes only `/api/public`.
- [ ] TLS terminated in front of the storefront/ERP with HSTS + CSP (see `docs/deploy/nginx-tls.conf.example`).
- [ ] Rotate any secret that ever appeared in a plain file or chat.
- [ ] Review `ACCESS_TTL`, `REFRESH_DAYS`, `MAX_SESSIONS_PER_USER` for the target environment.

### Verification after deploy
- [ ] `GET /api/health` and `GET /api/ready` return version 11.1.0 and healthy checks (backend, DB, agent).
- [ ] Login in the ERP, open the tabs allowed by the role, verify a 403 on a forbidden one.
- [ ] Place one real (test-mode) storefront order end to end and look it up.
- [ ] Confirm log lines carry `request_id` and contain no PII/secrets.

## 4. Residual risks

| Risk | Severity | Mitigation |
|---|---|---|
| Docker build/smoke unverified here | Medium | Run the smoke commands in §2 before go-live |
| No browser E2E for the ERP UI (jsdom only) | Low–Medium | Add a Puppeteer ERP E2E; manual QA on the 11 tabs with each role |
| Version literal duplicated in `docker-compose.yml` | Low | Release checklist (BUG-09) |
| Backup retention 14 days by default | Low | Adjust `BACKUP_RETENTION_DAYS` to the business policy |
| Local dev `.env` contains real-looking credentials | Low | It is gitignored; use server-side secret management |

## 5. Deploy

```bash
git pull                     # main @ 0b02896 + audit fixes
cp .env.example .env         # fill secrets
docker compose build
docker compose run --rm migrate
docker compose up -d
docker compose ps
curl -s http://127.0.0.1:3000/api/ready
```

## 6. Rollback

1. `docker compose down` (data stays in the volumes `bizops-pgdata`, `bizops-backups`).
2. `git checkout <previous-tag>` and `docker compose build && docker compose up -d`.
3. No migration was added or changed by this audit, so no DB rollback is needed for these fixes.
4. If a future release migration must be reverted, restore the pre-release dump:
   ```
   docker compose exec -T postgres psql -U $PG_USER -d postgres -c "DROP DATABASE IF EXISTS $PG_DB;"
   docker compose exec -T postgres psql -U $PG_USER -d postgres -c "CREATE DATABASE $PG_DB;"
   docker compose exec -T postgres pg_restore -U $PG_USER -d $PG_DB --no-owner --no-acl /backups/<file>.dump
   ```

Client-side rollback for the storefront/frontend is a static asset revert (same git revert + rebuild).
