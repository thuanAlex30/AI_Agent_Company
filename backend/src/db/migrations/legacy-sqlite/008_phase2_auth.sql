-- 008_phase2_auth.sql (SQLite)
-- PHASE 2 (B1/B2): cua so dem sai + risk_score cho refresh.
ALTER TABLE users ADD COLUMN failed_window_start TIMESTAMP NULL;
ALTER TABLE refresh_tokens ADD COLUMN risk_score INTEGER NOT NULL DEFAULT 0;
-- Backoff theo cap username+ip (chong khoa admin bang 5 request): bang dem rieng.
CREATE TABLE IF NOT EXISTS login_throttles (
  username TEXT NOT NULL,
  ip TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  window_start TIMESTAMP NULL,
  locked_until TIMESTAMP NULL,
  PRIMARY KEY (username, ip)
);
