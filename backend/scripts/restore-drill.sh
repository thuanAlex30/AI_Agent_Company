#!/bin/bash
# restore-drill.sh — kiem chung backup thuc su restore duoc (OPS-04).
#
# Dung:
#   ./restore-drill.sh <file-backup.dump>   # PostgreSQL custom format
#
# Restore vao DB RIENG (khong phai production DB) roi chay kiem tra du lieu.
# Exit 0 = drill pass.
#
# PostgreSQL la database DUY NHAT: file .db (SQLite) khong con duoc ho tro.
set -euo pipefail
deadline="${PG_DRILL_TIMEOUT_SECONDS:-900}"
[[ $deadline =~ ^[1-9][0-9]{0,5}$ ]] || { echo 'Invalid PG_DRILL_TIMEOUT_SECONDS' >&2; exit 2; }
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-10}"

BACKUP_FILE="${1:-}"
if [ -z "$BACKUP_FILE" ]; then
  echo "Usage: $0 <backup-file.dump>" >&2
  exit 2
fi
if [ ! -f "$BACKUP_FILE" ]; then
  echo "[drill] KHONG tim thay file: ${BACKUP_FILE}" >&2
  exit 1
fi

# A checked archive and its digest must travel together. Never execute paths
# supplied in a checksum file. Older dumps still require full restore checks.
if [[ $BACKUP_FILE == *-checked.dump || -e $BACKUP_FILE.sha256 ]]; then
  [[ -f $BACKUP_FILE.sha256 && ! -L $BACKUP_FILE.sha256 && $(wc -c < "$BACKUP_FILE.sha256") -eq 65 ]] ||
    { echo '[drill] missing or malformed checksum' >&2; exit 1; }
  expected="$(< "$BACKUP_FILE.sha256")"
  actual="$(timeout -k 10 "$deadline" sha256sum < "$BACKUP_FILE")"
  [[ $expected =~ ^[0-9a-f]{64}$ && ${actual%% *} == "$expected" ]] ||
    { echo '[drill] checksum mismatch' >&2; exit 1; }
else
  echo '[drill] legacy archive without checksum' >&2
fi

DRILL_DB="${PG_DRILL_DB:-bizops_restore_drill_$(node -p "require('crypto').randomBytes(12).toString('hex')")}"

# ---------------------------------------------------------------------------
# AN TOAN: CHAN TUYET DOI drill tren database chinh.
#
# LOI CU (da sua) — NGHIEM TRONG: neu PG_DRILL_DB trung PG_DB (hoac trung ten
# he thong), script chay `DROP DATABASE IF EXISTS $DRILL_DB` => XOA SACH
# DATABASE PRODUCTION. Mot bien moi truong dat sai la mat toan bo du lieu.
#
# Cac lop bao ve duoi day phai vuot qua HET moi cho phep DROP.
# ---------------------------------------------------------------------------
PROD_DB="${PG_DB:-}"

die_unsafe() {
  echo "[drill] TU CHOI (khong an toan): $1" >&2
  echo "[drill] Khong thuc hien bat ky lenh DROP nao." >&2
  exit 2
}

# 1) Drill DB phai co gia tri.
[ -n "$DRILL_DB" ] || die_unsafe "PG_DRILL_DB rong"

# 2) KHONG duoc trung database chinh.
if [ -n "$PROD_DB" ] && [ "$DRILL_DB" = "$PROD_DB" ]; then
  die_unsafe "PG_DRILL_DB (${DRILL_DB}) TRUNG PG_DB (database chinh)"
fi

# 3) Khong duoc la database he thong cua PostgreSQL.
case "$DRILL_DB" in
  postgres|template0|template1)
    die_unsafe "PG_DRILL_DB (${DRILL_DB}) la database he thong" ;;
esac

# 4) Chi chap nhan dinh danh an toan (chong SQL injection qua ten DB).
case "$DRILL_DB" in
  *[!a-zA-Z0-9_]*)
    die_unsafe "PG_DRILL_DB (${DRILL_DB}) chua ky tu khong hop le (chi [a-zA-Z0-9_])" ;;
esac

# 5) Phai co hau to danh dau ro la DB drill (khong the "vo tinh" dat ten giong
#    DB that). Yeu cau nay ep ten DB phai tu mo ta muc dich.
case "$DRILL_DB" in
  *drill*|*restorecheck*) ;;
  *)
    die_unsafe "PG_DRILL_DB (${DRILL_DB}) phai chua 'drill' hoac 'restorecheck' de tranh nham voi DB that" ;;
esac

# 6) Duong dan ket noi phai tro dung host cua drill (khong cho phep ghi de
#    bang PG_SERVICE / connection string khac trong luc chay).
if [ -n "${PG_CONNSTRING:-}" ]; then
  die_unsafe "PG_CONNSTRING duoc dat — script nay chi dung PG_HOST/PG_PORT/PG_USER"
fi

echo "[drill] an toan: drill=${DRILL_DB} (prod=${PROD_DB:-<khong dat>})"

case "$BACKUP_FILE" in
  *.dump) ;;
  *)
    echo "[drill] file khong ho tro: ${BACKUP_FILE} (chi chap nhan .dump cua pg_dump)" >&2
    exit 2
    ;;
esac

if [ -z "${PG_HOST:-}" ]; then
  echo "[drill] can PG_HOST de restore file .dump" >&2
  exit 2
fi

[[ $DRILL_DB =~ ^[a-z][a-z0-9_]{0,62}$ && -n ${PG_USER:-} ]] || die_unsafe "invalid role or database name"
export PGPASSWORD="${PG_PASSWORD:-}"
connection=(-w -h "$PG_HOST" -p "${PG_PORT:-5432}" -U "$PG_USER")
source "$(dirname "$0")/backup-verify.sh"
source_sql() { timeout -k 10 "$deadline" psql "${connection[@]}" -X -qAt -v ON_ERROR_STOP=1 "$@"; }
owned_oid=''
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ $owned_oid =~ ^[1-9][0-9]*$ ]]; then
    current="$(sql -d postgres -c "SELECT oid FROM pg_database WHERE datname='$DRILL_DB' AND pg_get_userbyid(datdba)=current_user")" || exit 1
    [[ $current == "$owned_oid" ]] || exit 1
    PGPASSWORD="$verify_password" timeout -k 10 "$deadline" \
      psql "${verify_connection[@]}" -X -v ON_ERROR_STOP=1 -d postgres -c "DROP DATABASE $DRILL_DB" || exit 1
  fi
  if (( rc == 0 )); then echo "[drill] DRILL PASS"; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
timeout -k 10 "$deadline" pg_restore --list "$BACKUP_FILE" >/dev/null
prepare_verify_roles
sql -d postgres -c "CREATE DATABASE $DRILL_DB TEMPLATE template0 ALLOW_CONNECTIONS false"
owned_oid="$(sql -d postgres -c "SELECT oid FROM pg_database WHERE datname='$DRILL_DB' AND NOT datallowconn AND pg_get_userbyid(datdba)=current_user")"
[[ $owned_oid =~ ^[1-9][0-9]*$ ]] || exit 1
sql -d postgres -c "REVOKE ALL ON DATABASE $DRILL_DB FROM PUBLIC" -c "ALTER DATABASE $DRILL_DB ALLOW_CONNECTIONS true"
PGPASSWORD="$verify_password" timeout -k 10 "$deadline" pg_restore "${verify_connection[@]}" -d "$DRILL_DB" --exit-on-error --single-transaction --no-owner "$BACKUP_FILE"
tables="$(sql -d "$DRILL_DB" -c "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public'")"
[[ $tables -ge 10 ]]
sql -d "$DRILL_DB" -c "SELECT COUNT(*) FROM users"
ledger="$(sql -d "$DRILL_DB" -c "SELECT version,checksum FROM schema_migrations ORDER BY version")"
[[ -n $ledger ]]
# A legacy archive without ACLs restores SECURITY DEFINER functions with PUBLIC execute.
budget_acl="$(sql -d "$DRILL_DB" -c "SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('agent_budget_reserve','agent_budget_settle','agent_budget_release') AND has_function_privilege('public',oid,'EXECUTE')")"
[[ $budget_acl == 0 ]] || { echo 'Unsafe restored function privileges' >&2; exit 1; }
violations="$(sql -d "$DRILL_DB" -f "$(dirname "$0")/../docs/contract/invariants.sql")"
[[ -z $violations ]]
