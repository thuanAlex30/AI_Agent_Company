-- Old sessions get a family on their next successful rotation.
SET LOCAL lock_timeout = '5s';
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS session_family UUID;
ALTER TABLE customer_sessions ADD COLUMN IF NOT EXISTS session_family UUID;
