-- 036_customer_link_otp.postgres.sql
-- (1) OTP xac minh QUYEN SO HUU don hang guest truoc khi lien ket vao tai khoan khach.
-- (2) Token xac minh email/phone cua tai khoan khach.
-- (3) Cot phuc vu cua so an han khi refresh token xoay vong (2 request hop le gan nhu dong thoi).
--
-- Chi luu HASH (khong luu OTP/token goc). Khong co cot nao chua du lieu ca nhan moi.

CREATE TABLE IF NOT EXISTS order_link_otps (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  -- Kenh da gui OTP (email/SMS) — KHONG luu dia chi lien he o day.
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  requested_ip TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (attempts >= 0),
  CHECK (max_attempts > 0)
);
CREATE INDEX IF NOT EXISTS idx_order_link_otps_order_account ON order_link_otps (order_id, account_id, used_at);
CREATE INDEX IF NOT EXISTS idx_order_link_otps_account_time ON order_link_otps (account_id, created_at);

CREATE TABLE IF NOT EXISTS customer_verifications (
  id BIGSERIAL PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('email', 'phone')),
  -- Gia tri dang duoc xac minh. Khop lai voi tai khoan tai thoi diem confirm
  -- (doi email trong luc cho xac minh => token cu vo hieu).
  target_value TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  ip TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_customer_verifications_account ON customer_verifications (account_id, used_at);

-- Refresh rotation: cua so an han giup 2 request hop le gan nhu dong thoi khong
-- bi hieu nham la token bi danh cap. Chi la cot them vao bang da co.
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ NULL;
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS replaced_by_id BIGINT NULL;
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS grace_used BOOLEAN NOT NULL DEFAULT FALSE;
