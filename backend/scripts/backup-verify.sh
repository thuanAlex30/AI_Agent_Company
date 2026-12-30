#!/bin/bash
# Shared target for automatic verification and manual recovery drills.
verify_connection=("${connection[@]}")
verify_password=$PGPASSWORD
if [[ -n ${PG_VERIFY_HOST:-} ]]; then
  [[ $PG_VERIFY_HOST != "$PG_HOST" && -n ${PG_VERIFY_PASSWORD:-} && $PG_VERIFY_PASSWORD != "$PGPASSWORD" ]] ||
    { echo '[backup] invalid verification endpoint' >&2; exit 2; }
  verify_connection=(-w -h "$PG_VERIFY_HOST" -p "${PG_VERIFY_PORT:-5432}" -U restore_admin)
  verify_password=$PG_VERIFY_PASSWORD
fi
sql() { PGPASSWORD="$verify_password" timeout -k 10 "$deadline" psql "${verify_connection[@]}" -X -qAt -v ON_ERROR_STOP=1 "$@"; }

prepare_verify_roles() {
if [[ -n ${PG_VERIFY_HOST:-} ]]; then
  sql -d postgres -v owner="${PG_SOURCE_OWNER:?}" -v reader="$PG_USER" \
      -v agent="${PG_AGENT_USER:?}" -v backend="${PG_BACKEND_USER:?}" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(827364521);
SELECT format('CREATE ROLE %I NOLOGIN', name)
FROM (SELECT DISTINCT unnest(ARRAY[:'owner',:'reader',:'agent',:'backend']) AS name) roles
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname=name)
\gexec
COMMIT;
SQL
fi
}
