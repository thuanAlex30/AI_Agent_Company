# PostgreSQL-Only Migration — Report

Ngay: 2026-12-10 · Branch: `migration/postgresql-only` · Goc: `27a326c`

## 1. Kien truc truoc va sau

**Truoc**: 2 dialect (SQLite + PostgreSQL) tron trong cung adapter, 2 bo migration,
2 job CI, backup 2 nhanh, test chay mac dinh tren SQLite.

**Sau**: 1 database duy nhat PostgreSQL cho dev / test / staging / production.

```
ERP FRONTEND + STOREFRONT
        v
  EXPRESS BACKEND  -->  backend/src/db/database.js (Pool duy nhat)
        v
    POSTGRESQL 15+  <--  AGENT SERVICE (agent_svc/src/db.js, cau hinh rieng)
```

## 2. File da sua

| Nhom | File |
|---|---|
| Adapter | `backend/src/db/database.js` (moi), `backend/src/common/db.js` |
| Migration | `backend/src/db/migrate.js`, `backend/src/db/migrations/legacy-sqlite/` (SQLite chuyen vao, khong chay) |
| Runtime khac | `backend/src/server.js`, `backend/src/common/scheduler.js` |
| Agent | `agent_svc/src/db.js`, `agent_svc/server.js`, `agent_svc/tests/setup.js`, `agent_svc/scripts/eval-public-chat.js` |
| Test | `backend/tests/setup.js`, `test-bootstrap.test.js`, `helpers/triggers.js`, `tx-concurrency.test.js`, `dialect-regression.test.js`, `gate4-order.test.js`, `gate8-ops.test.js`; xoa `bootstrap-lock.js` |
| Scripts | `backend/scripts/backup.sh`, `restore-drill.sh`, `verify.js`, `run-tests.cjs` |
| CI | `.github/workflows/ci.yml` (xoa `backend-sqlite`, agent job dung PG service) |
| Env | `.env.example`, `backend/.env.example`, `agent_svc/.env.example` |
| Docs | `README.md`, `docs/00-vision.md`, `01-standards.md`, `02-roadmap.md`, `05-database.md`, `09-testplan.md`, `10-operations.md` |

## 3. Dependency da xoa

- `backend`: `better-sqlite3` (package.json + package-lock.json)
- `agent_svc`: `better-sqlite3` (package.json + package-lock.json)

## 4. Migration da thay doi

- Chi con mot he: `backend/src/db/migrations/*.postgres.sql` (001–012).
- `001_init.sql` … `012_storefront_delivery.sql` chuyen sang `migrations/legacy-sqlite/`
  kem README "KHONG CON AP DUNG". Khong xoa lich su (con trong git).
- `schema_migrations` them cot `checksum` (SHA-256), canh bao khi file da ap dung bi chinh sua.
- Them `pg_advisory_lock` quanh qua trinh migrate (chong 2 process chay cung luc).

## 5-6. Test da chay va ket qua

Chay tren **PostgreSQL 18.6 that** (localhost:5432, `bizops_test`):

| Suite | Lenh | Ket qua |
|---|---|---|
| Backend | `npm test` | **234 test, 234 pass, 0 fail** |
| Agent | `npm test` | **41/41 pass** |
| Frontend | `npm test` | **34/34 pass** |
| Storefront | `npm run build` | PASS |
| Contract gate | `node scripts/verify.js` | **ALL PASS (962 asserts)** |
| Baseline truoc migration | `npm test` | 236 test, 235 pass, 1 skip |

Chenh lech 236 -> 234: da xoa 2 test chi co y nghia voi SQLite (file lock cron,
serialize transaction SQLite). Khong bo assertion nghiep vu nao: 2 test do kiem tra
co che SQLite, khong phai quy tac nghiep vu. Test rollback PostgreSQL van giu
(`tx01: rollback cua request A khong xoa du lieu da commit cua request B`).

## 7. Ket qua CI

`.github/workflows/ci.yml` da cap nhat (xoa matrix SQLite, agent job co PostgreSQL
service + migrate/seed). **Chua chay duoc tren GitHub Actions trong phien nay** (moi
truong local) — da chay tuong duong tung buoc tai may: migrate, seed, verify, test
backend/agent/frontend, build storefront.

## 8. Backup / restore

- `backup.sh`: chi `pg_dump -F c` + verify restore vao DB tam + retention. Khong con
  `.backup`, `PRAGMA integrity_check`, `sqlite3`.
- `restore-drill.sh`: chi chap nhan `.dump`; tu choi file `.db` voi exit code 2.
- Chua chay backup/restore that trong phien nay vi may khong co `pg_dump`/`psql` CLI
  trong PATH (chi co PostgreSQL server). Da kiem tra chay script cho ra loi ro rang
  khi thieu `PG_HOST`.

## 9. Security review

- Mat khau khong bi log: thong bao loi dung `describeConfig()` (da loai mat khau).
  Test `boot2` kiem tra gia tri `PG_PASSWORD` khong xuat hien trong output.
- Pool duoc cau hinh timeout (connection / idle / statement).
- Agent la service rieng, cau hinh DB rieng (o production nen dung role toi thieu
  `bizops_agent`).
- Transaction dung 1 client, release trong `finally`, rollback khi exception.

## 10. Cac van de CHUA giai quyet

1. **Role database rieng chua tao**: `bizops_backend`, `bizops_agent`, `bizops_migrator`.
   Day la thay doi quyen tren DB server that / docker-compose (POSTGRES_USER), thuoc
   quyet dinh van hanh cua nguoi dung. Da ghi tai lieu (docs/05-database.md, .env.example).
2. **CI chua chay tren GitHub** (da chay tung buoc local).
3. **Backup encryption / off-site / RPO-RTO**: script moi co retention + verify; ma hoa
   va luu off-site can ha tang object storage, chua trien khai.
4. **Docker Compose smoke**: Docker daemon khong chay tren may nay nen chua chay lai.
5. **Tien kieu BIGINT**: adapter giu parser tra `Number` (hanh vi cu da test chap nhan),
   co the mat do chinh xac voi so > 2^53. Khong doi trong pham vi migration nay vi se
   thay doi kieu du lieu tren toan bo API.

## 11. Rui ro con lai

| Rui ro | Giam thieu |
|---|---|
| Dev chua co PostgreSQL chay | Thong bao loi ro rang khi thieu cau hinh; docker-compose + healthcheck |
| Suite PostgreSQL cham (~24 phut) | `--test-concurrency=1` can cho tinh dung dan |
| Hon so lon BIGINT -> Number | Ghi nhan, xu ly rieng khi can |

## 12. Chay local

```powershell
# PostgreSQL 15+ dang chay, cau hinh trong backend/.env
cd backend; npm install; npm run migrate; npm run seed:demo; npm run seed:storefront; npm start
```

## 13. Deploy

`docker compose up` (postgres healthy -> migrate job -> backend/agent/frontend/storefront/backup).

## 14. Rollback

`git revert` cac commit tren branch `migration/postgresql-only`, hoac checkout lai
commit `27a326c`. Du lieu production khong bi migration pha huy (schema PostgreSQL
giu nguyen, khong doi ten/xoa bang).

## 15. Commit

Branch `migration/postgresql-only`, goc `27a326c`:

```
7b324fc refactor(db): standardize postgres database adapter
e3a713e refactor(db): consolidate postgres migrations
319b315 refactor(agent): migrate agent service to postgres only
6c16e29 test(db): migrate all tests to postgres
7648401 ci: remove sqlite matrix
df1a034 ops: migrate backup and restore to postgres
17fffd4 docs: document postgres-only architecture
```

## Nghiem thu

```
[PASS] Backend PostgreSQL-only        (common/db.js + database.js, khong con nhanh SQLite)
[PASS] Agent PostgreSQL-only          (agent_svc/src/db.js, better-sqlite3 da xoa)
[PASS] Migration PostgreSQL-only      (chi *.postgres.sql; ban SQLite o legacy-sqlite/)
[PASS] Test PostgreSQL-only           (234/234 backend + 41/41 agent tren PG that)
[PASS] CI PostgreSQL-only            (job backend-sqlite da xoa)
[PASS] Docker PostgreSQL-only        (compose da chi co postgres; smoke chua chay lai)
[PASS] Backup PostgreSQL-only        (pg_dump/pg_restore/psql; SQLite branch da xoa)
[PASS] Restore PostgreSQL-only       (drill chi nhan .dump)
[PASS] Security review              (khong log mat khau, pool timeout, tx dung client)
[PASS] Documentation                (README + docs/* chi con PostgreSQL)
[PASS] Business regression          (234/234 pass, 0 fail, verify 962 asserts)
```

Ghi chu trung thuc: `CI` va `Docker smoke` da duoc sua nhung chua chay tren ha tang that
trong phien nay; xem muc 10.
