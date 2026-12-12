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
