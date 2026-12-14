# PostgreSQL-Only Migration — Audit (Phase 0)

Ngay: 2026-12-10 · Branch: `migration/postgresql-only` · Goc: `27a326c` · Repo: `D:\Du_An_2026`

Muc tieu: dua toan bo he thong ve **PostgreSQL-only** (runtime, migration, test, CI, Docker, backup/restore, docs).

## 0. Moi truong kiem chung

| Muc | Gia tri |
|---|---|
| PostgreSQL | 18.6 (Windows, `postgresql-x64-18` Running, port 5432) |
| Database co san | `bizops`, `bizops_test`, `postgres` |
| Ket noi test | `PG_HOST=localhost PG_USER=postgres PG_DB=bizops_test` |
| Node | 20.12.2 |

## 1. Baseline TRUOC khi sua (duong PostgreSQL)

| Suite | Lenh | Ket qua |
|---|---|---|
| Backend tren PG that | `npm test` (PG_HOST=localhost, PG_DB=bizops_test) | **236 test, 235 pass, 0 fail, 1 skip** |
| Backend tren SQLite | `npm test` | 236 test, 235 pass, 0 fail, 1 skip |
| Agent | `npm test` | 41/41 pass |
| Frontend | `npm test` (vitest, jsdom) | 34/34 pass |
| Storefront | `npm run build` + bundle budget | PASS (63.1 kB JS gzip) |
| Contract gate | `node scripts/verify.js` | ALL PASS (978 asserts) |

Duong PG dang hoat dong that (khong phai gia lap) => co the chuyen hoan toan ma khong mat chuc nang.

## 2. Diem ban SQLite trong code dang hoat dong

### 2.1 Backend adapter — `backend/src/common/db.js` (13 diem)
| Vi tri | Vai tro | Anh huong | Cach chuyen |
|---|---|---|---|
| d.1 `require('better-sqlite3')` | Adapter | Cao | Xoa import |
| d.17-19 `DIALECT` | Nhanh runtime | Cao | Bo, chi con PG |
| d.20 `SQLITE_PATH` | Duong file DB | Cao | Bo |
| `sqliteLock`/`sqliteQueue`/`withSqlite`/`getSqlite` | Mutex + connection | Cao | Xoa ca cum |
| `normParams` nhanh SQLite | Bind boolean | TB | Chi giu nhanh PG (bo han ham) |
| `query/run/tx` nhanh SQLite | Executor | Cao | Bo nhanh `else` |
| `withForUpdate` guard `DIALECT !== 'pg'` | Khoa dong | TB | Luon them FOR UPDATE |
| `getPool` | Pool PG | Giu | Chuyen sang `database.js` moi |

### 2.2 Backend migration
| File | Diem | Cach chuyen |
|---|---|---|
| `backend/src/db/migrate.js` | 14 | Bo `DIALECT`, `SQLITE_PATH`, nhanh sqlite cho migrate/seed/backfill; chi giu danh sach `*.postgres.sql` |
| `backend/src/db/migrations/001_init.sql` (33), `002_storefront.sql` (8), `009_order_status_split.sql` (2), `007_qa_ref_id_text.sql` (1) | Ban SQLite song song | Canh bao: GIU LAI file SQLite lich su hay xoa? Xem muc 5 |

### 2.3 Agent
| File | Diem | Cach chuyen |
|---|---|---|
| `agent_svc/src/db.js` | 8 (better-sqlite3, DIALECT, SQLITE_PATH, 4 nhanh) | Chi giu PG |
| `agent_svc/server.js` | DIALECT trong `/ready` | Bo |
| `agent_svc/package.json` | `better-sqlite3` | Xoa |
| `agent_svc/tests/setup.js`, `agent_svc/scripts/eval-public-chat.js` | `DATABASE_PATH` | Bo, dung PG |

### 2.4 Backend runtime khac
| File | Diem | Cach chuyen |
|---|---|---|
| `backend/src/common/scheduler.js` | `.cron.lock` dat canh file SQLite | Dung advisory lock PG (da co `getPool`) — khoa da o DB |
| `backend/src/server.js` | `/ready` tra `dialect` | Bo field `dialect` |

### 2.5 Test backend
| File | Diem | Cach chuyen |
|---|---|---|
| `backend/tests/setup.js` | 9 (DATABASE_PATH, guard file DB, bootstrap-lock theo file) | Bo guard file, chi dung PG; bo bootstrap-lock file |
| `backend/tests/bootstrap-lock.js` | File lock | Xoa |
| `backend/tests/test-bootstrap.test.js` | 5 | Chuyen sang PG |
| `backend/tests/dialect-regression.test.js` | 2 | Giu noi dung (canh parity) nhung doi sang chi-PG |
| `backend/tests/tx-concurrency.test.js`, `gate6-money.test.js`, `reconcile.test.js`, `gate8-ops.test.js`, `audit.test.js`, `approval-scope-order.test.js`, `gate4-order.test.js`, `l13-reminder-order-code.test.js` | Rải rác | Bo nhanh SQLite, giu assertion nghiệp vụ |

### 2.6 Scripts / ops
| File | Diem | Cach chuyen |
|---|---|---|
| `backend/scripts/backup.sh` | Nhanh `.backup`/`PRAGMA integrity_check` | Chi `pg_dump` |
| `backend/scripts/restore-drill.sh` | Nhanh `*.db` | Chi `pg_restore` |
| `backend/scripts/verify.js` | 10 (mo ta SQLite) | Cap nhat gate cho PG-only |
| `backend/scripts/run-tests.cjs` | Mo ta bootstrap SQLite | Chuyen sang PG |
| `scripts/patch-migrate-seed.cjs`, `scripts/seed-dates.cjs` | Xu ly file SQLite | Xem khi sua |

### 2.7 CI/CD
`.github/workflows/ci.yml`: job `backend-sqlite` (matrix Node 20/22 tren SQLite) — XOA. Cac job PG giu va chuan hoa.

### 2.8 Dependencies
- `backend/package.json` + lock: `better-sqlite3`
- `agent_svc/package.json` + lock: `better-sqlite3`
- `archive/legacy-root-app/*`: archive lich su — KHONG thuoc runtime, giu nguyen.
  > v15.3: `archive/` da duoc xoa khoi main. Khoi phuc bang tag `legacy-snapshot-v15.2`.

### 2.9 Docs / archive / prompts
`docs/05-database.md`, `docs/contract/manifest.json`, `docs/adr/0005`, `docs/audit/*`, `prompts/*`, `newpromt/*`, `archive/*`:
- `prompts/`, `newpromt/`, `docs/audit/` = tai lieu lich su => giu, danh dau legacy neu can.
  > v15.3: `prompts/` va `newpromt/` da duoc xoa khoi main (khoi phuc bang tag `legacy-snapshot-v15.2`);
  > `docs/audit/` van giu va da nhan them 2 bao cao audit v8 chuyen tu `newpromt/`.
- `docs/05-database.md`, `docs/contract/manifest.json`, ADR = tai lieu dang hieu luc => cap nhat.

## 3. Test can bo sung

1. `backend/tests/pg-only.test.js` — khong con `better-sqlite3` trong `require.cache`/package; `DIALECT` khong con export.
2. Adapter: `run()` luon co `RETURNING id`; `lock()` luon `FOR UPDATE`; `tx()` dung 1 client tu BEGIN den COMMIT (da co `tx-concurrency`).
3. Khong khoi dong khi thieu cau hinh PG (fail-fast) + khong log password.
4. Agent: khong con `DATABASE_PATH`, `/ready` khong tra `dialect`.
5. Backup/restore: chi chap nhan `.dump`, tu choi `.db`.
6. `verify.js`: gate cam `better-sqlite3` trong package.json cua workspace hoat dong.

## 4. Ke hoach theo phase (va commit)

1. `refactor(db): postgres-only adapter` (database.js moi + db.js API giu nguyen)
2. `chore(db): remove sqlite runtime and dependencies`
3. `refactor(db): consolidate postgres migrations`
4. `refactor(agent): migrate agent service to postgres only`
5. `test(db): migrate all tests to postgres`
6. `ci: remove sqlite matrix`
7. `ops: migrate backup and restore to postgres`
8. `docs: document postgres-only architecture`
9. `test: verify postgres-only migration`

## 5. Diem can nguoi dung quyet dinh

**Cac file migration SQLite cu** (`001_init.sql`, `002_storefront.sql`, `003..012 *.sql`):
- (A) **Xoa** hoan toan: repo chi con `*.postgres.sql` (dung tinh than "PostgreSQL-only"), nhung mat kha nang doi chieu lich su.
- (B) **Giu trong `archive/`** kem ghi chu legacy: khong con duong chay runtime, nhung con tham khao.
  > v15.3: da chon xoa khoi main; noi dung van lay lai duoc tu tag `legacy-snapshot-v15.2`.
- (C) Giu nguyen vi tri, chi bo duong chay.

Cung cau hoi tuong tu cho `archive/legacy-root-app/` (khong thuoc runtime hien hanh).

Mac dinh de xuat: **B** cho migration SQLite (chuyen vao `backend/src/db/migrations/legacy-sqlite/` va danh dau ro), giu `archive/legacy-root-app/` nguyen.

## 6. Rui ro

| Rui ro | Muc do | Giam thieu |
|---|---|---|
| Mat nhanh SQLite khi PG chua san sang o dev | TB | docker-compose PG + healthcheck; README huong dan |
| Khac biet kieu du lieu PG khi bo parser parity | TB | Giu parser Number/Boolean nhu hien tai |
| Khoa `.cron.lock` theo file -> advisory lock PG | TB | Test scheduler leader election (da co advisory lock) |
| Test fixture song song tren cung DB PG | Cao | Moi suite dung schema rieng hoac truncate co kiem soat |
| Mat ban SQLite migration lich su | Thap | Phuong an (B) |
| Thoi gian chay suite PG dai (~25 phut) | TB | `--test-concurrency=1` can thiet cho tinh dung dan |

## 7. Ket luan audit

Duong PostgreSQL da dat day du chuc nang (235/236 test pass tren PG that). SQLite con ton tai nhu **nhanh du phong + adapter + dependency + test fixture + CI job + backup nhanh**, khong phai noi duy nhat dang chay. Viec chuyen doi la **loai bo nhanh du phong**, khong phai viet lai nghiep vu.

Cho xac nhan muc 5 truoc khi bat dau Phase 1.
