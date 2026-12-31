#!/bin/bash
# Shared target for automatic verification and manual recovery drills.
[[ -n ${PG_VERIFY_HOST:-} && $PG_VERIFY_HOST != "$PG_HOST" && -n ${PG_VERIFY_PASSWORD:-} && $PG_VERIFY_PASSWORD != "$PGPASSWORD" ]] ||
  { echo '[backup] invalid verification endpoint' >&2; exit 2; }
verify_connection=(-w -h "$PG_VERIFY_HOST" -p "${PG_VERIFY_PORT:-5432}" -U restore_admin)
verify_password=$PG_VERIFY_PASSWORD
sql() { PGPASSWORD="$verify_password" timeout -k 10 "$deadline" psql "${verify_connection[@]}" -X -qAt -v ON_ERROR_STOP=1 "$@"; }

prepare_verify_roles() {
  local identity='SELECT system_identifier::text FROM pg_catalog.pg_control_system()'
  local origin target
  origin="$(source_sql -d "${PG_DB:?}" -c "$identity")"
  target="$(sql -d postgres -c "$identity")"
  [[ $origin =~ ^[0-9]+$ && $target =~ ^[0-9]+$ && $origin != "$target" ]] ||
    { echo '[backup] unsafe verification cluster' >&2; exit 2; }
  sql -d postgres -v owner="${PG_SOURCE_OWNER:?}" -v reader="$PG_USER" \
      -v agent="${PG_AGENT_USER:?}" -v backend="${PG_BACKEND_USER:?}" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(827364521);
SELECT EXISTS (
  SELECT FROM pg_roles
  WHERE rolname IN (:'owner',:'reader',:'agent',:'backend') AND (rolcanlogin OR rolsuper)
) AS unsafe_role \gset
\if :unsafe_role
  DO $$ BEGIN RAISE EXCEPTION 'Unsafe verification role'; END $$;
\endif
SELECT format('CREATE ROLE %I NOLOGIN', name)
FROM (SELECT DISTINCT unnest(ARRAY[:'owner',:'reader',:'agent',:'backend']) AS name) roles
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname=name)
\gexec
COMMIT;
SQL
}
