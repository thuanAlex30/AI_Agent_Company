#!/bin/bash
# Only a restored and checked archive is published as *.dump.
set -euo pipefail
deadline="${PG_BACKUP_TIMEOUT_SECONDS:-900}"
[[ $deadline =~ ^[1-9][0-9]{0,5}$ ]] || { echo 'Invalid PG_BACKUP_TIMEOUT_SECONDS' >&2; exit 2; }
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-10}"
umask 077
export TZ=Asia/Ho_Chi_Minh
OUT_DIR="${1:-${BACKUP_DIR:-./backups}}"
STAMP="${2:-$(date +%F_%H%M%S)}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
VERIFY_MODE="${BACKUP_VERIFY:-required}"
INVARIANTS="$(dirname "$0")/../docs/contract/invariants.sql"
if [[ -z ${PG_HOST:-} || -z ${PG_USER:-} || -z ${PG_DB:-} ||
      ! $STAMP =~ ^[a-zA-Z0-9_-]{1,64}$ || ! $RETENTION_DAYS =~ ^[0-9]{1,5}$ ||
      ! $VERIFY_MODE =~ ^(required|skip)$ ]]; then
  echo '[backup] BACKUP_FAILED: invalid configuration' >&2
  exit 2
fi

mkdir -p "$OUT_DIR"
export PGPASSWORD="${PG_PASSWORD:-${PGPASSWORD:-}}"
connection=(-w -h "$PG_HOST" -p "${PG_PORT:-5432}" -U "$PG_USER")
source_sql() { timeout -k 10 "$deadline" psql "${connection[@]}" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
source "$(dirname "$0")/backup-verify.sh"

# No database name supplied by the operator is ever used as a DDL identifier.
run_id="$(node -p "require('node:crypto').randomBytes(16).toString('hex')")"
[[ $run_id =~ ^[0-9a-f]{32}$ ]] || exit 2
verify_db="bizops_verify_$run_id"
[[ $verify_db != "$PG_DB" ]] || exit 2
out="$OUT_DIR/bizops-$STAMP-$run_id-checked.dump"
pending="$out.unverified"
tmp="$(mktemp "$OUT_DIR/.backup.XXXXXXXX")"
owned_oid=''
stage=BACKUP_FAILED

# Match both the original object and the creating role. Never drop by name
# alone, including after a failed CREATE or an interrupted verification.
release_verify_db() {
  [[ $owned_oid =~ ^[1-9][0-9]*$ ]] || return 1
  local result
  result="$(sql -d postgres -v target="$verify_db" -v owned="$owned_oid" <<'SQL'
SELECT format('DROP DATABASE %I', datname)
FROM pg_database WHERE datname = :'target' AND oid = :'owned'::oid
  AND pg_get_userbyid(datdba) = current_user
\gexec
SELECT NOT EXISTS (SELECT FROM pg_database WHERE datname = :'target' OR oid = :'owned'::oid);
SQL
)" || return 1
  [[ $result == t ]] || return 1
  owned_oid=''
}

finish() {
  local rc=$?
  trap - EXIT
  if [[ -n $owned_oid ]] && ! release_verify_db; then
    echo "[backup] VERIFY_FAILED: could not safely remove $verify_db" >&2
    rc=1
  fi
  rm -f -- "$tmp" "$tmp.sha256"
  if (( rc != 0 )); then echo "[backup] $stage: $pending" >&2; fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

timeout -k 10 "$deadline" pg_dump "${connection[@]}" -d "$PG_DB" -Fc --no-owner -f "$tmp"
[[ -s $tmp ]]
timeout -k 10 "$deadline" pg_restore --list "$tmp" >/dev/null
digest="$(timeout -k 10 "$deadline" sha256sum < "$tmp")"
digest="${digest%% *}"
[[ $digest =~ ^[0-9a-f]{64}$ ]]
mv -- "$tmp" "$pending"
if [[ $VERIFY_MODE == skip ]]; then
  stage=VERIFY_SKIPPED
  exit 3
fi

stage=VERIFY_FAILED
[[ -s $INVARIANTS ]]
# Only NOLOGIN placeholders for object ACLs are created on the isolated verifier.
prepare_verify_roles
# Block all connections until the default PUBLIC privileges are removed.
sql -d postgres -c "CREATE DATABASE $verify_db TEMPLATE template0 ALLOW_CONNECTIONS false"
owned_oid="$(sql -d postgres -c "SELECT oid FROM pg_database WHERE datname='$verify_db' AND NOT datallowconn AND pg_get_userbyid(datdba)=current_user")"
[[ $owned_oid =~ ^[1-9][0-9]*$ ]]
sql -d postgres -c "REVOKE ALL ON DATABASE $verify_db FROM PUBLIC" \
  -c "ALTER DATABASE $verify_db ALLOW_CONNECTIONS true"
PGPASSWORD="$verify_password" timeout -k 10 "$deadline" pg_restore "${verify_connection[@]}" --exit-on-error --single-transaction --no-owner -d "$verify_db" "$pending"

# Validate the actual migration ledger and all contract queries. SQL errors
# and any rows returned by invariants.sql are failures, never empty success.
ledger="SELECT version,checksum FROM public.schema_migrations ORDER BY version"
expected="$(source_sql -d "$PG_DB" -c "$ledger")"
actual="$(sql -d "$verify_db" -c "$ledger")"
[[ -n $actual && $actual == "$expected" ]] || { echo '[backup] migration ledger mismatch' >&2; exit 1; }
# A legacy archive without ACLs restores SECURITY DEFINER functions with PUBLIC execute.
budget_acl="$(sql -d "$verify_db" -c "SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('agent_budget_reserve','agent_budget_settle','agent_budget_release') AND has_function_privilege('public',oid,'EXECUTE')")"
[[ $budget_acl == 0 ]] || { echo 'Unsafe restored function privileges' >&2; exit 1; }
violations="$(sql -d "$verify_db" -f "$INVARIANTS")"
[[ -z $violations ]] || { echo '[backup] restored data violates contract' >&2; exit 1; }
release_verify_db
verified="$(timeout -k 10 "$deadline" sha256sum < "$pending")"
[[ ${verified%% *} == "$digest" ]] || { echo '[backup] checksum mismatch' >&2; exit 1; }
printf '%s\n' "$digest" > "$tmp.sha256"
mv -- "$tmp.sha256" "$out.sha256"
mv -- "$pending" "$out"
echo "[backup] VERIFIED: $out"

# Retention runs only after this new verified file exists. Never prune it.
stage=RETENTION_FAILED
if (( 10#$RETENTION_DAYS > 0 )); then
  find "$OUT_DIR" -maxdepth 1 -type f -name 'bizops-*.dump' \
    ! -name "${out##*/}" -mtime "+$RETENTION_DAYS" -delete -exec rm -f -- '{}.sha256' \;
fi
