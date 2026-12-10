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
set -u

BACKUP_FILE="${1:-}"
if [ -z "$BACKUP_FILE" ]; then
  echo "Usage: $0 <backup-file.dump>" >&2
  exit 2
fi
if [ ! -f "$BACKUP_FILE" ]; then
  echo "[drill] KHONG tim thay file: ${BACKUP_FILE}" >&2
  exit 1
fi

DRILL_DB="${PG_DRILL_DB:-bizops_restore_drill}"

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

export PGPASSWORD="${PG_PASSWORD:-}"
PSQL_OPTS=(-h "$PG_HOST" -p "${PG_PORT:-5432}" -U "$PG_USER")

echo "[drill] tao DB rieng ${DRILL_DB}"
psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${DRILL_DB}" >/dev/null 2>&1
psql "${PSQL_OPTS[@]}" -d postgres -c "CREATE DATABASE ${DRILL_DB}" >/dev/null

echo "[drill] restore ${BACKUP_FILE} -> ${DRILL_DB}"
if ! pg_restore "${PSQL_OPTS[@]}" -d "$DRILL_DB" --no-owner --no-acl "${BACKUP_FILE}"; then
  echo "[drill] RESTORE FAIL" >&2
  psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${DRILL_DB}" >/dev/null 2>&1
  exit 1
fi

# Kiem tra du lieu that su co trong DB vua restore.
TABLES=$(psql "${PSQL_OPTS[@]}" -d "$DRILL_DB" \
  -t -c "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public'" | tr -d ' ')
USERS=$(psql "${PSQL_OPTS[@]}" -d "$DRILL_DB" -t -c "SELECT COUNT(*) FROM users" 2>/dev/null | tr -d ' ' || echo 0)
echo "[drill] tables=${TABLES} users=${USERS}"
if [ "${TABLES}" -lt 10 ]; then
  echo "[drill] FAIL: sau restore chi co ${TABLES} bang (mong doi >=10)" >&2
  psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${DRILL_DB}" >/dev/null 2>&1
  exit 1
fi

psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${DRILL_DB}" >/dev/null 2>&1
echo "[drill] DRILL PASS"
exit 0
