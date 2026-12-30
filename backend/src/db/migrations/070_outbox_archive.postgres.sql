CREATE INDEX IF NOT EXISTS notification_outbox_retention
  ON notification_outbox(sent_at,id) WHERE status='sent';

CREATE TABLE notification_outbox_archive (
  outbox_id bigint PRIMARY KEY,
  notification_id bigint NOT NULL UNIQUE,
  original_row jsonb NOT NULL CHECK (original_row->>'status'='sent'),
  archived_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  archived_by text NOT NULL DEFAULT current_user,
  batch_id uuid NOT NULL
);
