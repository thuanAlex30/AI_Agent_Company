ALTER TABLE vnpay_sandbox
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS owner_key text,
  ADD COLUMN IF NOT EXISTS merchant text,
  ADD COLUMN IF NOT EXISTS bank_code text,
  ADD COLUMN IF NOT EXISTS pay_date varchar(14),
  ADD COLUMN IF NOT EXISTS confirmed_by text,
  ADD COLUMN IF NOT EXISTS plan_id text,
  ADD COLUMN IF NOT EXISTS last_query_at timestamptz;

CREATE TABLE IF NOT EXISTS vnpay_trial_profiles (
  owner_key text PRIMARY KEY,
  saved_token text,
  link_ref text,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS vnpay_trial_profile_expiry ON vnpay_trial_profiles(expires_at);
