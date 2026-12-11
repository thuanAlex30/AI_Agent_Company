-- 013_iam_provisioning.postgres.sql
-- Nền tảng provisioning tài khoản nhân sự + vòng đời kích hoạt + phiên import.
-- THUẦN BỔ SUNG: không sửa/xoá cột hay dữ liệu hiện có (idempotent, chạy lại an toàn).

-- ---------- 1. Vòng đời tài khoản ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name TEXT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS provisioning_source TEXT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS provisioning_batch_id BIGINT NULL;

-- Trạng thái hợp lệ: active | pending | locked | disabled
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_account_status_check;
ALTER TABLE users ADD CONSTRAINT users_account_status_check
  CHECK (account_status IN ('active','pending','locked','disabled'));

-- Một email chỉ thuộc một tài khoản (cho phép NULL cho tài khoản cũ chưa có email).
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower
  ON users (lower(email)) WHERE email IS NOT NULL;

-- ---------- 2. Activation token (một lần, có hạn, chỉ lưu hash) ----------
CREATE TABLE IF NOT EXISTS user_activation_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  created_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_activation_user ON user_activation_tokens(user_id);

-- ---------- 3. Phiên import dữ liệu doanh nghiệp ----------
CREATE TABLE IF NOT EXISTS import_batches (
  id BIGSERIAL PRIMARY KEY,
  entity TEXT NOT NULL,
  source_filename TEXT NULL,
  source_format TEXT NULL,
  checksum TEXT NULL,
  status TEXT NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded','validated','dry_run','committed','failed','rolled_back')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  created_rows INTEGER NOT NULL DEFAULT 0,
  updated_rows INTEGER NOT NULL DEFAULT 0,
  skipped_rows INTEGER NOT NULL DEFAULT 0,
  failed_rows INTEGER NOT NULL DEFAULT 0,
  column_mapping TEXT NULL,
  error_report TEXT NULL,
  options TEXT NULL,
  created_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  confirmed_at TIMESTAMPTZ NULL,
  finished_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_import_batches_status ON import_batches(status, created_at DESC);

-- Từng dòng: giữ lại để đối soát + rollback theo batch.
CREATE TABLE IF NOT EXISTS import_rows (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  raw_json TEXT NULL,
  status TEXT NOT NULL CHECK (status IN ('created','updated','skipped','failed')),
  target_table TEXT NULL,
  target_id BIGINT NULL,
  error_code TEXT NULL,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_import_rows_batch ON import_rows(batch_id, status);

-- ---------- 4. Provisioning nhân sự -> tài khoản ----------
CREATE TABLE IF NOT EXISTS provisioning_batches (
  id BIGSERIAL PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  total_employees INTEGER NOT NULL DEFAULT 0,
  created_accounts INTEGER NOT NULL DEFAULT 0,
  existing_accounts INTEGER NOT NULL DEFAULT 0,
  updated_accounts INTEGER NOT NULL DEFAULT 0,
  pending_accounts INTEGER NOT NULL DEFAULT 0,
  failed_accounts INTEGER NOT NULL DEFAULT 0,
  skipped_accounts INTEGER NOT NULL DEFAULT 0,
  summary TEXT NULL,
  created_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMPTZ NULL
);

CREATE TABLE IF NOT EXISTS provisioning_results (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL REFERENCES provisioning_batches(id) ON DELETE CASCADE,
  employee_id BIGINT NULL,
  employee_code TEXT NULL,
  user_id BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  username TEXT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('created','existing','updated','pending','failed','skipped')),
  reason TEXT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_provisioning_results_batch ON provisioning_batches(id);
CREATE INDEX IF NOT EXISTS idx_provisioning_results_outcome ON provisioning_results(batch_id, outcome);
