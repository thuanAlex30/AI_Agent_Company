ALTER TABLE service_requests
  ADD COLUMN IF NOT EXISTS attempt_key TEXT,
  ADD COLUMN IF NOT EXISTS request_hash TEXT,
  ADD COLUMN IF NOT EXISTS receipt JSONB;

CREATE UNIQUE INDEX IF NOT EXISTS service_requests_attempt_key_uq
  ON service_requests(attempt_key) WHERE attempt_key IS NOT NULL;
