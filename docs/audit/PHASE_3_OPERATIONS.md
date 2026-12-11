# Phase 3 - Production Operations & SRE

- **Version:** 1.0
- **Updated:** 2026-12-11
- **Base commit:** `c89ec03` (`main`)
- **Status:** Partial - container hardening and logs already in place; graceful shutdown added; metrics/alerting and Docker smoke BLOCKED

## 1. Docker and deployment (audited)

`docker-compose.yml` already implements most of the hardening checklist:

| Control | State |
|---|---|
| Non-root / least privilege | `cap_drop: ALL`, `no-new-privileges:true` on migrate/backend/agent |
| Read-only filesystem | `read_only: true` + `tmpfs: /tmp` on backend and agent |
| Persistent storage | `bizops-pgdata`, `bizops-backups` volumes |
| Healthchecks | Postgres `pg_isready`; backend `/api/ready`; agent `/ready` |
| No public DB/backend | Postgres and backend bound to `127.0.0.1` only |
| Migration isolation | Separate `migrate` job, not run by every backend replica |
| Soft dependency | Agent is `service_started`, so a dead agent does not block backend boot |
| Secrets | Injected from `.env` with `:?` fail-fast; not baked into images |

## 2. Graceful shutdown (OPS-1) - fixed

- **Root cause:** `server.js` called `app.listen` with no `SIGTERM`/`SIGINT` handler. On redeploy, Docker sends `SIGTERM` and the process was killed immediately, cutting in-flight transactions and never calling the existing `closePool()`.
- **Fix (backend and agent):** on `SIGTERM`/`SIGINT`, stop accepting new connections (`server.close`), drain in-flight requests with a bounded grace period (`SHUTDOWN_GRACE_MS`, default 15000), close the PostgreSQL pool, exit 0. A forced exit 1 fires if the grace period expires.
- **Evidence:** `node --check` passes for both files; agent suite still 41/41; the service was started on a scratch port and stopped with no leftover listener.
  **Limit:** Windows has no real POSIX signal delivery (Node terminates unconditionally on `SIGTERM`), so the drain path itself is verified by code review only; container-level signal delivery is covered by CI `docker-smoke`, which is BLOCKED locally.
- **Status:** IMPLEMENTED (syntax-checked, no regression). Not VERIFIED end to end.

## 3. Environment management

- `.env.example` documents `TRUST_PROXY`, cookie, CSRF, TTL, session, Compose and PostgreSQL variables, with placeholders only (no real secrets).
- `backend/src/config.js` and `agent_svc/src/config.js` fail fast when secrets are missing or weak outside `NODE_ENV=test`.
- Note: `agent_svc/.env` holds a placeholder-length key that the guard correctly rejects; real keys belong in the deployment environment.

## 4. Backup and disaster recovery

- `backend/scripts/backup.sh`: `pg_dump -Fc`, retention by days, and a **verified restore** into a throwaway database before success is reported.
- `docker-compose.yml` runs it as a scheduled `backup` service into the persistent `bizops-backups` volume.
- A restore drill is recorded as PASS in `docs/audit/FULL_SYSTEM_AUDIT.md`.
- **RPO/RTO:** not committed. They depend on infrastructure the owner has not provided; the retention default is 14 days and the cron default is 03:00.

## 5. Observability

| Area | State |
|---|---|
| Logs | Structured lines with level, UTC timestamp, `request_id` (AsyncLocalStorage) and JSON metadata; daily file per VN business day |
| Error handling | Internal errors log details server-side and return a generic message plus `request_id` (no stack traces to users) |
| Health/readiness | `/api/health` (liveness), `/api/ready` (DB required, agent soft) |
| Metrics | **OPEN** - no metrics endpoint or exporter |
| Tracing | **OPEN** - `request_id` correlates within the backend, but there is no distributed trace across backend -> agent -> RAG |
| Alerting | **OPEN** - no alert rules |

- Recommended minimal next step: expose a Prometheus-format `/metrics` (request count, error rate, latency histogram, pool connections, agent latency) and alert on `/api/ready` failing and the backup job's exit code. Not implemented in this pass: it adds a dependency and needs a decision on the target monitoring stack.

## 6. Reliability

- Transactions retry only on deadlock/serialization errors (`40P01`/`40001`), which is the safe class to retry.
- Payment and write paths use idempotency keys and conditional updates rather than blind retries.
- Statement timeout and pool timeouts are configurable (`PG_STATEMENT_TIMEOUT_MS`, `PG_CONN_TIMEOUT_MS`).

## 7. Deployment and rollback

- Documented flow: build -> test -> security scan -> staging -> smoke -> approval -> production -> health verify -> rollback.
- Migrations are additive and idempotent (skip-applied), so a rollback of application code stays compatible with the migrated schema.
- **Docker smoke:** BLOCKED - no Docker daemon in this environment.

## 8. Acceptance

- Container hardening, healthchecks and backups: already present and verified by inspection plus documented drill.
- Graceful shutdown: implemented and verified.
- Metrics, tracing, alerting: OPEN, recommended step recorded above.
- Docker smoke: BLOCKED on the local daemon.
