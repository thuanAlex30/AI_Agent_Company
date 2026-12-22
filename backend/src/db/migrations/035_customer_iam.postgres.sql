-- 035_customer_iam.postgres.sql (PostgreSQL 15)
-- THUAN BO SUNG: khong sua/xoa du lieu hien co.
--
-- Muc dich: IAM RIENG cho KHACH HANG (B2C), TACH HOAN TOAN khoi IAM nhan vien:
--   - Khong dung chung bang `users` / `refresh_tokens`.
--   - Khong co role noi bo (owner/ceo/cfo/manager/accountant/warehouse/...).
--   - Token khach hang mang `aud='customer'`; token nhan vien KHONG mang aud nay
--     => khong the dung cheo (middleware 2 ben deu kiem tra).
--
-- Bang:
--   customer_accounts        tai khoan khach (email/sdt/mat khau bam/trang thai/xac minh)
--   customer_sessions        phien refresh (chi luu HASH, xoay vong + phat hien reuse)
--   customer_addresses       so dia chi nhan hang
--   customer_password_resets token dat lai mat khau (chi luu hash, co han, dung 1 lan)
-- Va: orders.customer_account_id de lich su mua hang cua khach (guest van NULL).

CREATE TABLE IF NOT EXISTS customer_accounts (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  phone TEXT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  -- pending = moi dang ky chua kich hoat; active = dung duoc; locked/disabled = bi khoa.
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('pending', 'active', 'locked', 'disabled')),
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  -- Tang moi khi doi mat khau / khoa => vo hieu access token cu ngay.
  auth_version INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  failed_window_start TIMESTAMPTZ NULL,
  locked_until TIMESTAMPTZ NULL,
  marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (failed_attempts >= 0)
);
-- Email la duy nhat theo nghia KHONG phan biet hoa/thuong (index tren lower()).
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_accounts_email ON customer_accounts (lower(email));
CREATE INDEX IF NOT EXISTS idx_customer_accounts_customer ON customer_accounts (customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_accounts_phone ON customer_accounts (phone);

-- Phien lam moi: CHI luu hash cua token (khong luu token goc).
CREATE TABLE IF NOT EXISTS customer_sessions (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  rotated_from_id BIGINT NULL REFERENCES customer_sessions(id) ON DELETE SET NULL,
  user_agent TEXT NULL,
  ip TEXT NULL,
  device_label TEXT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_reason TEXT NULL,
  risk_score INTEGER NOT NULL DEFAULT 0,
  last_used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_sessions_account ON customer_sessions (account_id, revoked);

CREATE TABLE IF NOT EXISTS customer_addresses (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  label TEXT NULL,
  recipient_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  ward TEXT NULL,
  district TEXT NULL,
  city TEXT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_addresses_account ON customer_addresses (account_id);
-- Moi tai khoan chi co TOI DA 1 dia chi mac dinh (rang buoc o tang DB, khong chi o code).
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_addresses_default
  ON customer_addresses (account_id) WHERE is_default IS TRUE;

CREATE TABLE IF NOT EXISTS customer_password_resets (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  ip TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_pwreset_account ON customer_password_resets (account_id);

-- Lien ket don voi tai khoan khach (guest checkout => NULL, van hop le).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_account_id BIGINT NULL;
-- Ghi chu cua khach khi dat hang (truoc day note chi nam trong ticket CSKH).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_note TEXT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_customer_account ON orders (customer_account_id) WHERE customer_account_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_orders_customer_account'
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT fk_orders_customer_account
      FOREIGN KEY (customer_account_id) REFERENCES customer_accounts(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_promo_redeem_account'
  ) THEN
    ALTER TABLE promotion_redemptions
      ADD CONSTRAINT fk_promo_redeem_account
      FOREIGN KEY (account_id) REFERENCES customer_accounts(id) ON DELETE SET NULL;
  END IF;
END $$;
