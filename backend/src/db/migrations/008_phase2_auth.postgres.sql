-- 008_phase2_auth.postgres.sql (PostgreSQL)
-- PHASE 2 (B1/B2): cua so dem sai + risk_score cho refresh.
-- LUU Y: dung TIMESTAMPTZ (nhu users.locked_until). Neu dung TIMESTAMP khong tz,
-- driver `pg` parse theo gio LOCAL cua server => lech 7h voi gio VN => cua so
-- dem bi coi la het han ngay => dem sai khong bao gio dat nguong khoa.
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_window_start TIMESTAMPTZ NULL;
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS risk_score INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS login_throttles (
  username TEXT NOT NULL,
  ip TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  window_start TIMESTAMPTZ NULL,
  locked_until TIMESTAMPTZ NULL,
  PRIMARY KEY (username, ip)
);
