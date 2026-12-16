-- 025_event_envelope_alerts.postgres.sql
-- F-05 + F-09 (V17.957): event envelope co version, va canh bao hang doi co dedupe.
--
-- F-09: ai_events khong co truong version => consumer khong phan biet duoc event
--       theo contract cu hay moi, khong co cach xu ly "version la".
-- F-05: khong co noi luu canh bao => moi nhip cron lai canh bao lai (spam), hoac
--       khong canh bao gi. Bang ai_alerts giu trang thai + chi 1 canh bao mo / khoa.

ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS event_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS correlation_id TEXT NULL;
ALTER TABLE ai_events ADD COLUMN IF NOT EXISTS aggregate_version INTEGER NULL;

CREATE INDEX IF NOT EXISTS idx_ai_events_pending_age
  ON ai_events(created_at) WHERE status IN ('pending', 'processing');

CREATE TABLE IF NOT EXISTS ai_alerts (
  id BIGSERIAL PRIMARY KEY,
  alert_key TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'event_backlog',
  severity TEXT NOT NULL DEFAULT 'high' CHECK (severity IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  event_type TEXT NULL,
  dept_code TEXT NULL,
  age_sec BIGINT NULL,
  retry_count INTEGER NULL,
  detail JSONB NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMPTZ NULL
);

-- Chong spam: moi alert_key chi co 1 canh bao dang mo.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_alerts_open
  ON ai_alerts(alert_key) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_ai_alerts_status ON ai_alerts(status, severity, id);
