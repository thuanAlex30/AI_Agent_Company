#!/bin/bash
# backup.sh — backup PostgreSQL, kem retention + verify (restore thu).
#
# Usage: backup.sh [OUT_DIR] [STAMP]
#   OUT_DIR  mac dinh: $BACKUP_DIR (neu set) hoac ./backups
#   STAMP    mac dinh: %F_%H%M%S
#
# OPS-04 yeu cau:
#   - backup chay duoc trong Docker image (dung image rieng co bash + pg_dump)
#   - file backup nam tren volume persistent, khong o writable layer
#   - retention (xoa file cu) + verify (restore thu vao DB rieng)
#   - canh bao that bai (exit code != 0 + ghi log loi)
#
# PostgreSQL la database DUY NHAT: khong con nhanh backup file SQLite.
set -u

OUT_DIR="${1:-${BACKUP_DIR:-./backups}}"
STAMP="${2:-$(date +%F_%H%M%S)}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"

mkdir -p "$OUT_DIR"

if [ -z "${PG_HOST:-}" ]; then
  echo "[backup] thieu PG_HOST (PostgreSQL la database duy nhat, khong co che do file)" >&2
  exit 2
fi

# pg_dump/psql/pg_restore doc mat khau qua PGPASSWORD.
# Compose chi cap PG_PASSWORD -> phai export, neu khong bao
# "fe_sendauth: no password supplied" va backup FAIL vinh vien.
export PGPASSWORD="${PG_PASSWORD:-}"
PSQL_OPTS=(-h "$PG_HOST" -p "${PG_PORT:-5432}" -U "$PG_USER")

OUT="${OUT_DIR}/bizops-${STAMP}.dump"
echo "[backup] pg_dump ${PG_HOST}/${PG_DB} -> ${OUT}"
# -F c = custom format (pg_restore), khong dump SQL text.
# --no-owner: restore vao DB role khac duoc.
if ! pg_dump "${PSQL_OPTS[@]}" -d "$PG_DB" -F c --no-owner --no-acl -f "${OUT}.tmp"; then
  echo "[backup] pg_dump FAIL" >&2
  rm -f "${OUT}.tmp"
  exit 1
fi
mv "${OUT}.tmp" "$OUT"

# VERIFY: restore thu vao database tam de chung minh file khong hong.
#
# LOI CU (da sua): khi khong drop/tao duoc DB verify, script chi in "bo qua
# verify" roi DI TIEP va exit 0 => CI bao backup THANH CONG du chua he kiem
# chung duoc file co restore duoc hay khong. Do la "xanh gia".
#
# CACH DUNG: phan biet ro 4 trang thai va exit code tuong ung.
#   OK                — dump + restore verify thanh cong  -> exit 0
#   VERIFY_SKIPPED    — thieu quyen tao DB (ghi ro, exit 3 de CI biet)
#   VERIFY_FAILED     — restore loi                        -> exit 1
#   BACKUP_FAILED     — pg_dump loi                        -> exit 1 (da co o tren)
VERIFY_DB="${PG_DB}_restorecheck"
VERIFY_MODE="${BACKUP_VERIFY:-required}"   # required | skip
if [ "$VERIFY_MODE" = "skip" ]; then
  echo "[backup] VERIFY_SKIPPED (BACKUP_VERIFY=skip) — file ${OUT} CHUA duoc kiem chung" >&2
  echo "[backup] xong (chua verify): ${OUT}"
  exit 3
fi

echo "[backup] verify: restore thu vao ${VERIFY_DB}"
if ! psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${VERIFY_DB}" >/dev/null 2>&1; then
  echo "[backup] VERIFY_FAILED: khong drop duoc ${VERIFY_DB} — khong the kiem chung ${OUT}" >&2
  exit 1
fi
if ! psql "${PSQL_OPTS[@]}" -d postgres -c "CREATE DATABASE ${VERIFY_DB}" >/dev/null 2>&1; then
  echo "[backup] VERIFY_FAILED: khong tao duoc ${VERIFY_DB} — thieu quyen tao DB?" >&2
  echo "[backup] Backup DA TAO (${OUT}) nhung CHUA duoc kiem chung. Dat BACKUP_VERIFY=skip de chap nhan ro rang." >&2
  exit 1
fi
if ! pg_restore "${PSQL_OPTS[@]}" -d "$VERIFY_DB" --no-owner --no-acl "${OUT}" >/dev/null 2>&1; then
  echo "[backup] VERIFY_FAILED: khong restore duoc ${OUT}" >&2
  psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${VERIFY_DB}" >/dev/null 2>&1
  exit 1
fi
# Kiem tra DU LIEU that su co sau restore (khong chi "pg_restore tra 0").
VERIFY_TABLES=$(psql "${PSQL_OPTS[@]}" -d "$VERIFY_DB" -t -c \
  "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null | tr -d ' ')
if [ -z "$VERIFY_TABLES" ] || [ "${VERIFY_TABLES}" -lt 10 ]; then
  echo "[backup] VERIFY_FAILED: sau restore chi co ${VERIFY_TABLES:-0} bang (mong doi >=10)" >&2
  psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${VERIFY_DB}" >/dev/null 2>&1
  exit 1
fi
echo "[backup] verify OK: ${OUT} restore duoc vao ${VERIFY_DB} (${VERIFY_TABLES} bang)"
psql "${PSQL_OPTS[@]}" -d postgres -c "DROP DATABASE IF EXISTS ${VERIFY_DB}" >/dev/null 2>&1

# --- Retention: xoa file backup cu hon RETENTION_DAYS ------------------------
if [ "$RETENTION_DAYS" -gt 0 ] 2>/dev/null; then
  find "$OUT_DIR" -maxdepth 1 -type f \
       -name 'bizops-*.dump' \
       -mtime "+${RETENTION_DAYS}" -print -delete 2>/dev/null || true
  echo "[backup] retention: giu ${RETENTION_DAYS} ngay"
fi

echo "[backup] xong: ${OUT}"
exit 0
